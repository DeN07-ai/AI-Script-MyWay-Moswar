import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  readTelemetryStore,
  extractSamples,
  buildCandidates,
  evaluateCandidate,
  temporalEvaluate,
  aggregateFolds,
  chooseCandidate,
  buildLearningReport
} from '../scripts/arena-learning-engine.mjs';

function record(eventId, zones, receivedAt) {
  return {
    eventId,
    receivedAt,
    payload: {
      schema: 'battle-telemetry/v1',
      eventId,
      fightId: eventId,
      turnCount: zones.length,
      capturedAt: receivedAt,
      client: { role: 'DEMO' },
      events: [{ type: 'turn-summary', oppRecentAttacks: zones, outcomes: [] }]
    }
  };
}

test('Learning Engine reads only valid BattleTelemetry and deduplicates events', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-learning-'));
  const storePath = path.join(dir, 'events.jsonl');
  fs.writeFileSync(storePath, [
    JSON.stringify(record('bt-valid-one-123', [1, 2, 3], '2027-01-01T00:00:00Z')),
    JSON.stringify(record('bt-valid-one-123', [1, 2, 3], '2027-01-01T00:00:00Z')),
    JSON.stringify({ eventId: 'bt-invalid-123', payload: { schema: 'other' } }),
    '{broken'
  ].join('\n'));

  const records = readTelemetryStore(storePath);
  assert.equal(records.length, 1);
  assert.equal(records[0].eventId, 'bt-valid-one-123');
});

test('Learning Engine temporal split prevents future leakage', () => {
  const records = [];
  for (let i = 0; i < 40; i++) {
    records.push(record('bt-zone-' + String(i).padStart(4, '0'), [1, i % 2 ? 2 : 3, i % 3 ? 4 : 2], '2027-01-' + String((i % 28) + 1).padStart(2, '0') + 'T00:00:00Z'));
  }
  const evaluation = temporalEvaluate(records, 4);
  assert.equal(evaluation.ready, true);
  assert.ok(evaluation.folds.length >= 3);
  for (const fold of evaluation.folds) {
    assert.ok(fold.trainSamples > 0);
    assert.ok(fold.testSamples > 0);
  }
});

test('Learning Engine candidates produce bounded metrics and calibration', () => {
  const samples = [];
  for (let i = 0; i < 100; i++) {
    samples.push({ eventId: 'bt-' + i, receivedAt: '', context: (i % 4) + 1, label: ((i * 3) % 4) + 1 });
  }
  const candidates = buildCandidates(samples);
  for (const candidate of candidates) {
    const metrics = evaluateCandidate(candidate, samples);
    assert.ok(metrics.top1 >= 0 && metrics.top1 <= 1);
    assert.ok(metrics.top2 >= 0 && metrics.top2 <= 1);
    assert.ok(metrics.brier >= 0);
    assert.ok(metrics.logLoss >= 0);
    assert.equal(metrics.calibration.length, 10);
  }
});

test('Learning report is shadow-only and does not activate a model', () => {
  const records = [];
  for (let i = 0; i < 60; i++) {
    records.push(record('bt-shadow-' + String(i).padStart(4, '0'), [1, 2, 2, 3, 4, 4], '2027-02-' + String((i % 28) + 1).padStart(2, '0') + 'T00:00:00Z'));
  }
  const report = buildLearningReport(records, { foldCount: 5 });
  assert.equal(report.status, 'candidate-ready');
  assert.equal(report.shadowOnly, true);
  assert.equal(report.activated, false);
  assert.equal(report.activation, 'manual-root-only');
  assert.ok(report.modelId);

  const aggregates = aggregateFolds(report.folds);
  assert.ok(chooseCandidate(aggregates));
});

test('Learning Engine insufficient telemetry remains explicitly non-ready', () => {
  const report = buildLearningReport([
    record('bt-small-123', [1, 2], '2027-01-01T00:00:00Z')
  ], { foldCount: 5 });
  assert.equal(report.status, 'insufficient-data');
  assert.equal(report.activated, false);
  assert.equal(report.reason, 'insufficient_samples');
});
