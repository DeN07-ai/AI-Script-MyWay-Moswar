import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

import {
  createTelemetryServer,
  hashToken,
  saveConfig,
  validateTelemetryPayload
} from '../scripts/arena-telemetry-server.mjs';

function payload(overrides = {}) {
  return {
    schema: 'battle-telemetry/v1',
    eventId: 'bt-12345678-abcdefghijkl',
    fightId: '123',
    turnCount: 3,
    capturedAt: '2027-01-02T00:00:00.000Z',
    client: { role: 'DEMO' },
    events: [{ type: 'battle-result', result: 'Победа' }],
    ...overrides
  };
}

async function listen(runtime) {
  await new Promise((resolve, reject) => {
    runtime.server.once('error', reject);
    runtime.server.listen(0, '127.0.0.1', resolve);
  });
  return runtime.server.address().port;
}

async function post(port, token, body) {
  return await new Promise((resolve, reject) => {
    const request = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/v1/telemetry/events',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': token ? 'Bearer ' + token : ''
      }
    }, response => {
      let text = '';
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(text) }));
    });
    request.on('error', reject);
    request.end(JSON.stringify(body));
  });
}

test('BattleTelemetry schema rejects invalid and DEN-only fields', () => {
  assert.equal(validateTelemetryPayload(payload()), null);
  assert.equal(validateTelemetryPayload(payload({ schema: 'v0' })), 'unsupported-schema');
  assert.equal(validateTelemetryPayload(payload({ decisionId: 'den-1' })), 'decision-id-must-not-be-in-battle-telemetry');
  assert.equal(validateTelemetryPayload(payload({ formulaWeights: {} })), 'formula-weights-must-not-be-in-battle-telemetry');
});

test('server requires token, rejects bad schema and deduplicates events', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-telemetry-'));
  const configPath = path.join(dir, 'config.json');
  const storePath = path.join(dir, 'events.jsonl');
  saveConfig(configPath, { clientTokenHashes: [hashToken('test-token')] });
  const runtime = createTelemetryServer({ configPath, storePath, rateLimit: 100 });
  const port = await listen(runtime);

  try {
    const unauthorized = await post(port, '', payload());
    assert.equal(unauthorized.status, 401);

    const invalid = await post(port, 'test-token', payload({ schema: 'v0' }));
    assert.equal(invalid.status, 400);

    const first = await post(port, 'test-token', payload());
    assert.equal(first.status, 201);
    assert.equal(first.body.status, 'received');

    const duplicate = await post(port, 'test-token', payload());
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.body.status, 'duplicate');

    const lines = fs.readFileSync(storePath, 'utf8').trim().split('\n');
    assert.equal(lines.length, 1, 'один eventId сохраняется один раз');
  } finally {
    runtime.server.close();
  }
});

test('server dedupe and store survive restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-telemetry-restart-'));
  const configPath = path.join(dir, 'config.json');
  const storePath = path.join(dir, 'events.jsonl');
  saveConfig(configPath, { clientTokenHashes: [hashToken('restart-token')] });

  const firstRuntime = createTelemetryServer({ configPath, storePath, rateLimit: 100 });
  const firstPort = await listen(firstRuntime);
  await post(firstPort, 'restart-token', payload());
  await new Promise(resolve => firstRuntime.server.close(resolve));

  const secondRuntime = createTelemetryServer({ configPath, storePath, rateLimit: 100 });
  const secondPort = await listen(secondRuntime);
  try {
    const duplicate = await post(secondPort, 'restart-token', payload());
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.body.status, 'duplicate');
  } finally {
    secondRuntime.server.close();
  }
});

test('server rejects wrong token and applies rate limit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-telemetry-limit-'));
  const configPath = path.join(dir, 'config.json');
  const storePath = path.join(dir, 'events.jsonl');
  saveConfig(configPath, { clientTokenHashes: [hashToken('right-token')] });
  const runtime = createTelemetryServer({ configPath, storePath, rateLimit: 1 });
  const port = await listen(runtime);
  try {
    assert.equal((await post(port, 'wrong-token', payload())).status, 401);
    assert.equal((await post(port, 'right-token', payload())).status, 201);
    const limitedPayload = payload({ eventId: 'bt-second-abcdefghijkl' });
    assert.equal((await post(port, 'right-token', limitedPayload)).status, 429);
  } finally {
    runtime.server.close();
  }
});

test('server rejects oversized packets', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-telemetry-size-'));
  const configPath = path.join(dir, 'config.json');
  const storePath = path.join(dir, 'events.jsonl');
  saveConfig(configPath, { clientTokenHashes: [hashToken('size-token')] });
  const runtime = createTelemetryServer({ configPath, storePath, rateLimit: 100 });
  const port = await listen(runtime);
  try {
    const oversized = await new Promise((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/v1/telemetry/events',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer size-token',
          'Content-Length': 300 * 1024
        }
      }, response => {
        let text = '';
        response.on('data', chunk => { text += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, body: text }));
      });
      request.on('error', error => {
        if (error.code === 'ECONNRESET') resolve({ status: 413, body: 'reset' });
        else reject(error);
      });
      request.end(JSON.stringify(payload({ events: [{ type: 'large', text: 'x'.repeat(300 * 1024) }] })));
    });
    assert.equal(oversized.status, 413);
  } finally {
    runtime.server.close();
  }
});

test('server exposes malformed config as startup error', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-telemetry-config-'));
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, '{broken');
  const runtime = createTelemetryServer({ configPath, storePath: path.join(dir, 'events.jsonl') });
  assert.equal(runtime.configError, 'invalid-json');
  runtime.server.close();
});

test('server enforces token roles and revoked tokens', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-telemetry-roles-'));
  const configPath = path.join(dir, 'config.json');
  const storePath = path.join(dir, 'events.jsonl');
  saveConfig(configPath, {
    clientTokenHashes: [hashToken('demo-token'), hashToken('root-token')],
    clientTokens: [
      { hash: hashToken('demo-token'), role: 'DEMO', revoked: false },
      { hash: hashToken('root-token'), role: 'ROOT', revoked: true }
    ]
  });
  const runtime = createTelemetryServer({ configPath, storePath, rateLimit: 100 });
  const port = await listen(runtime);
  try {
    const mismatch = await post(port, 'demo-token', payload({ client: { role: 'ROOT' } }));
    assert.equal(mismatch.status, 403);

    const validDemo = await post(port, 'demo-token', payload({ eventId: 'bt-demo-valid-abcdefghijkl' }));
    assert.equal(validDemo.status, 201);

    const revoked = await post(port, 'root-token', payload({
      eventId: 'bt-root-valid-abcdefghijkl',
      client: { role: 'ROOT' }
    }));
    assert.equal(revoked.status, 401);
  } finally {
    runtime.server.close();
  }
});
