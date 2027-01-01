#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

function readJson(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch (_) { return null; }
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = filePath + '.tmp-' + process.pid;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temp, filePath);
}

export function validateCandidate(report) {
  if (!report || typeof report !== 'object') return 'missing-report';
  if (report.schema !== 'arena-learning-report/v1') return 'invalid-schema';
  if (report.status !== 'candidate-ready') return 'candidate-not-ready';
  if (report.shadowOnly !== true || report.activated !== false) return 'candidate-must-remain-shadow';
  if (report.activation !== 'manual-root-only') return 'activation-must-be-manual';
  if (typeof report.modelId !== 'string' || !/^arena-candidate-[a-f0-9]{16}$/.test(report.modelId)) return 'invalid-model-id';
  if (!report.candidateModel || typeof report.candidateModel !== 'object') return 'missing-candidate-model';
  if (!report.winnerMetrics || typeof report.winnerMetrics !== 'object') return 'missing-winner-metrics';
  return null;
}

export function candidateIsBetter(candidate, active) {
  if (!active) return true;
  const current = active.winnerMetrics || null;
  const next = candidate.winnerMetrics || null;
  if (!current || !next) return false;
  if (Number.isFinite(next.logLoss) && Number.isFinite(current.logLoss)) {
    if (next.logLoss >= current.logLoss) return false;
  }
  if (Number.isFinite(next.brier) && Number.isFinite(current.brier)) {
    if (next.brier >= current.brier) return false;
  }
  return next.top1 >= current.top1;
}

export function activateCandidate(candidatePath, activePath, previousPath, options = {}) {
  const candidate = readJson(candidatePath);
  const validationError = validateCandidate(candidate);
  if (validationError) return { ok: false, reason: validationError };
  const active = readJson(activePath);
  if (!options.force && !candidateIsBetter(candidate, active)) {
    return { ok: false, reason: 'candidate-not-better-than-active' };
  }
  if (active) writeJson(previousPath, active);
  const activatedAt = new Date().toISOString();
  const modelHashInput = JSON.stringify(candidate.candidateModel) + ':' + candidate.modelHash;
  const snapshot = {
    schema: 'arena-active-model/v1',
    modelId: candidate.modelId,
    candidateHash: candidate.modelHash,
    snapshotHash: crypto.createHash('sha256').update(modelHashInput).digest('hex'),
    activatedAt,
    winner: candidate.winner,
    winnerMetrics: candidate.winnerMetrics,
    candidateModel: candidate.candidateModel,
    shadowOnly: false,
    activated: true
  };
  writeJson(activePath, snapshot);
  return { ok: true, modelId: snapshot.modelId, snapshotHash: snapshot.snapshotHash, previous: !!active };
}

export function rollbackActive(activePath, previousPath) {
  const previous = readJson(previousPath);
  if (!previous || previous.schema !== 'arena-active-model/v1') {
    return { ok: false, reason: 'no-previous-model' };
  }
  writeJson(activePath, previous);
  return { ok: true, modelId: previous.modelId };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  const getArg = name => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : null;
  };
  const candidatePath = getArg('--candidate') || path.resolve(process.cwd(), 'arena-learning-candidate.json');
  const activePath = getArg('--active') || path.resolve(process.cwd(), 'arena-active-model.json');
  const previousPath = getArg('--previous') || path.resolve(process.cwd(), 'arena-previous-model.json');
  if (args.includes('--rollback')) {
    process.stdout.write(JSON.stringify(rollbackActive(activePath, previousPath)) + '\n');
  } else if (args.includes('--activate')) {
    const result = activateCandidate(candidatePath, activePath, previousPath, { force: args.includes('--force') });
    process.stdout.write(JSON.stringify(result) + '\n');
    if (!result.ok) process.exit(2);
  } else {
    const active = readJson(activePath);
    process.stdout.write(JSON.stringify({ active: active ? true : false, modelId: active ? active.modelId : null, snapshotHash: active ? active.snapshotHash : null }) + '\n');
  }
}
