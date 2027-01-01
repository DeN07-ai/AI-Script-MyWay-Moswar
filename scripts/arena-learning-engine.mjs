#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export function readTelemetryStore(storePath) {
  if (!fs.existsSync(storePath)) return [];
  const records = [];
  const seen = new Set();
  for (const line of fs.readFileSync(storePath, 'utf8').split('\n')) {
    if (!line) continue;
    try {
      const record = JSON.parse(line);
      if (!record || typeof record !== 'object') continue;
      if (!record.eventId || seen.has(record.eventId)) continue;
      if (!record.payload || record.payload.schema !== 'battle-telemetry/v1') continue;
      seen.add(record.eventId);
      records.push(record);
    } catch (_) {}
  }
  return records.sort((a, b) => String(a.receivedAt || '').localeCompare(String(b.receivedAt || '')));
}

export function extractSamples(records) {
  const samples = [];
  for (const record of records) {
    const packet = record.payload;
    const event = Array.isArray(packet.events)
      ? packet.events.find(item => item && item.type === 'turn-summary')
      : null;
    const zones = event && Array.isArray(event.oppRecentAttacks)
      ? event.oppRecentAttacks.filter(z => Number.isInteger(z) && z >= 1 && z <= 4)
      : [];
    for (let i = 1; i < zones.length; i++) {
      samples.push({
        eventId: record.eventId,
        receivedAt: record.receivedAt || packet.capturedAt || '',
        context: zones[i - 1],
        label: zones[i]
      });
    }
  }
  return samples.sort((a, b) => String(a.receivedAt).localeCompare(String(b.receivedAt)));
}

export function buildCandidates(samples) {
  const zones = [1, 2, 3, 4];
  const marginals = Object.fromEntries(zones.map(z => [z, 0]));
  const transitions = Object.fromEntries(zones.map(z => [z, Object.fromEntries(zones.map(y => [y, 0]))]));

  for (const sample of samples) {
    marginals[sample.label]++;
    transitions[sample.context][sample.label]++;
  }

  function distribution(counts) {
    const total = zones.reduce((sum, z) => sum + counts[z], 0);
    if (!total) return Object.fromEntries(zones.map(z => [z, 0.25]));
    return Object.fromEntries(zones.map(z => [z, counts[z] / total]));
  }

  const marginalModel = distribution(marginals);
  const transitionModel = Object.fromEntries(zones.map(z => [z, distribution(transitions[z])]));

  return [
    {
      name: 'uniform',
      predict(context) {
        return Object.fromEntries(zones.map(z => [z, 0.25]));
      }
    },
    {
      name: 'marginal',
      predict(context) {
        return marginalModel;
      }
    },
    {
      name: 'markov',
      predict(context) {
        return transitionModel[context] || marginalModel;
      }
    }
  ];
}

export function evaluateCandidate(candidate, samples) {
  if (!samples.length) {
    return {
      top1: 0,
      top2: 0,
      brier: null,
      logLoss: null,
      samples: 0,
      calibration: []
    };
  }
  let top1 = 0;
  let top2 = 0;
  let brierSum = 0;
  let logLossSum = 0;
  const calibration = Array.from({ length: 10 }, () => ({ count: 0, predicted: 0, observed: 0 }));

  for (const sample of samples) {
    const probabilities = candidate.predict(sample.context);
    const ranking = [1, 2, 3, 4].sort((a, b) => (probabilities[b] - probabilities[a]) || (a - b));
    if (ranking[0] === sample.label) top1++;
    if (ranking.slice(0, 2).includes(sample.label)) top2++;

    for (const zone of [1, 2, 3, 4]) {
      const target = zone === sample.label ? 1 : 0;
      const probability = Math.max(probabilities[zone] || 0, 1e-12);
      brierSum += (probability - target) ** 2;
      if (zone === sample.label) logLossSum -= Math.log(probability);
      const bin = Math.min(9, Math.floor(probability * 10));
      calibration[bin].count++;
      calibration[bin].predicted += probability;
      calibration[bin].observed += target;
    }
  }

  const calibrationReport = calibration.map(bin => ({
    count: bin.count,
    predictedRate: bin.count ? bin.predicted / bin.count : null,
    observedRate: bin.count ? bin.observed / bin.count : null
  }));
  return {
    top1: top1 / samples.length,
    top2: top2 / samples.length,
    brier: brierSum / (samples.length * 4),
    logLoss: logLossSum / samples.length,
    samples: samples.length,
    calibration: calibrationReport
  };
}

export function temporalEvaluate(records, foldCount = 5) {
  const samples = extractSamples(records);
  if (samples.length < 20) {
    return { ready: false, reason: 'insufficient_samples', samples: samples.length, folds: [] };
  }
  const folds = [];
  const foldSize = Math.max(1, Math.floor(samples.length / foldCount));
  for (let fold = 1; fold < foldCount; fold++) {
    const split = fold * foldSize;
    const train = samples.slice(0, split);
    const test = samples.slice(split, Math.min(samples.length, split + foldSize));
    if (!test.length) continue;
    const candidates = buildCandidates(train);
    folds.push({
      trainStart: train.length ? train[0].receivedAt : null,
      testStart: test.length ? test[0].receivedAt : null,
      trainSamples: train.length,
      testSamples: test.length,
      candidates: candidates.map(candidate => ({
        name: candidate.name,
        metrics: evaluateCandidate(candidate, test)
      }))
    });
  }
  if (!folds.length) return { ready: false, reason: 'insufficient_folds', samples: samples.length, folds: [] };
  return { ready: true, samples: samples.length, folds };
}

export function aggregateFolds(folds) {
  const names = folds[0] ? folds[0].candidates.map(candidate => candidate.name) : [];
  return Object.fromEntries(names.map(name => {
    const values = folds.map(fold => fold.candidates.find(candidate => candidate.name === name).metrics);
    const mean = key => values.reduce((sum, metrics) => sum + (Number(metrics[key]) || 0), 0) / values.length;
    const top1 = values.map(metrics => metrics.top1);
    const meanTop1 = mean('top1');
    const variance = top1.reduce((sum, value) => sum + (value - meanTop1) ** 2, 0) / top1.length;
    return [name, {
      top1: meanTop1,
      top2: mean('top2'),
      brier: mean('brier'),
      logLoss: mean('logLoss'),
      top1Variance: variance
    }];
  }));
}

export function chooseCandidate(aggregates) {
  const names = Object.keys(aggregates);
  if (!names.length) return null;
  return names.slice().sort((a, b) => {
    const left = aggregates[a];
    const right = aggregates[b];
    return (left.logLoss - right.logLoss) ||
      (left.brier - right.brier) ||
      (right.top1 - left.top1) ||
      a.localeCompare(b);
  })[0];
}

export function buildCandidateModelData(records, winner) {
  const samples = extractSamples(records);
  const zones = [1, 2, 3, 4];
  const marginalCounts = Object.fromEntries(zones.map(z => [z, 0]));
  const transitionCounts = Object.fromEntries(zones.map(z => [z, Object.fromEntries(zones.map(y => [y, 0]))]));
  samples.forEach(sample => {
    marginalCounts[sample.label]++;
    transitionCounts[sample.context][sample.label]++;
  });
  function normalize(counts) {
    const total = zones.reduce((sum, z) => sum + counts[z], 0);
    if (!total) return Object.fromEntries(zones.map(z => [z, 0.25]));
    return Object.fromEntries(zones.map(z => [z, counts[z] / total]));
  }
  return {
    winner,
    marginal: normalize(marginalCounts),
    markov: Object.fromEntries(zones.map(z => [z, normalize(transitionCounts[z])]))
  };
}

export function buildLearningReport(records, options = {}) {
  const evaluated = temporalEvaluate(records, Number(options.foldCount) || 5);
  if (!evaluated.ready) {
    return {
      schema: 'arena-learning-report/v1',
      status: 'insufficient-data',
      shadowOnly: true,
      activated: false,
      samples: evaluated.samples,
      reason: evaluated.reason,
      generatedAt: new Date().toISOString()
    };
  }
  const aggregate = aggregateFolds(evaluated.folds);
  const winner = chooseCandidate(aggregate);
  const winnerMetrics = aggregate[winner];
  const modelHash = crypto.createHash('sha256').update(JSON.stringify({
    winner,
    winnerMetrics,
    samples: evaluated.samples
  })).digest('hex');
  return {
    schema: 'arena-learning-report/v1',
    status: 'candidate-ready',
    shadowOnly: true,
    activated: false,
    generatedAt: new Date().toISOString(),
    modelId: 'arena-candidate-' + modelHash.slice(0, 16),
    modelHash,
    samples: evaluated.samples,
    folds: evaluated.folds,
    aggregate,
    winner,
    winnerMetrics,
    candidateModel: buildCandidateModelData(records, winner),
    activation: 'manual-root-only'
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const args = process.argv.slice(2);
  const getArg = name => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : null;
  };
  const storePath = getArg('--store') || path.resolve(process.cwd(), 'arena-telemetry-events.jsonl');
  const outputPath = getArg('--output') || path.resolve(process.cwd(), 'arena-learning-candidate.json');
  const foldCount = Number(getArg('--folds')) || 5;
  const records = readTelemetryStore(storePath);
  const report = buildLearningReport(records, { foldCount });
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  process.stdout.write(JSON.stringify({ status: report.status, modelId: report.modelId || null, samples: report.samples, output: outputPath }) + '\n');
}
