import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  validateCandidate,
  candidateIsBetter,
  activateCandidate,
  rollbackActive
} from '../scripts/arena-model-manager.mjs';

function candidate(overrides = {}) {
  return {
    schema: 'arena-learning-report/v1',
    status: 'candidate-ready',
    shadowOnly: true,
    activated: false,
    activation: 'manual-root-only',
    modelId: 'arena-candidate-1234567890abcdef',
    modelHash: 'hash',
    winner: 'markov',
    winnerMetrics: { top1: 0.42, top2: 0.70, brier: 0.20, logLoss: 0.90, top1Variance: 0.01 },
    candidateModel: { winner: 'markov', marginal: {1:0.25,2:0.25,3:0.25,4:0.25}, markov: {1:{1:0.25,2:0.25,3:0.25,4:0.25}} },
    ...overrides
  };
}

test('model manager rejects invalid and automatically activated candidates', () => {
  assert.equal(validateCandidate(candidate()), null);
  assert.equal(validateCandidate(candidate({ status: 'insufficient-data' })), 'candidate-not-ready');
  assert.equal(validateCandidate(candidate({ activated: true })), 'candidate-must-remain-shadow');
  assert.equal(validateCandidate(candidate({ activation: 'automatic' })), 'activation-must-be-manual');
});

test('candidate must be better than active model', () => {
  const active = candidate({
    modelId: 'arena-candidate-abcdefabcdefabcd',
    winnerMetrics: { top1: 0.40, top2: 0.68, brier: 0.22, logLoss: 1.00 }
  });
  assert.equal(candidateIsBetter(candidate(), active), true);
  assert.equal(candidateIsBetter(candidate({ winnerMetrics: { top1: 0.39, top2: 0.68, brier: 0.23, logLoss: 1.01 } }), active), false);
});

test('activation creates snapshot and rollback restores previous model', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-model-'));
  const candidatePath = path.join(dir, 'candidate.json');
  const activePath = path.join(dir, 'active.json');
  const previousPath = path.join(dir, 'previous.json');
  fs.writeFileSync(candidatePath, JSON.stringify(candidate()));

  const activated = activateCandidate(candidatePath, activePath, previousPath);
  assert.equal(activated.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(activePath, 'utf8')).schema, 'arena-active-model/v1');
  assert.equal(JSON.parse(fs.readFileSync(activePath, 'utf8')).activated, true);

  const rolledBack = rollbackActive(activePath, previousPath);
  assert.equal(rolledBack.ok, false, 'after first activation there is no previous snapshot');

  const replacement = candidate({
    modelId: 'arena-candidate-abcdef1234567890',
    winnerMetrics: { top1: 0.45, top2: 0.72, brier: 0.18, logLoss: 0.85 }
  });
  fs.writeFileSync(candidatePath, JSON.stringify(replacement));
  const second = activateCandidate(candidatePath, activePath, previousPath);
  assert.equal(second.ok, true);

  const rollback = rollbackActive(activePath, previousPath);
  assert.equal(rollback.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(activePath, 'utf8')).modelId, 'arena-candidate-1234567890abcdef');
});
