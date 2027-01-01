#!/usr/bin/env node

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultConfigPath = path.join(__dirname, '..', 'arena-telemetry-server.json');
const defaultStorePath = path.join(__dirname, '..', 'arena-telemetry-events.jsonl');

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function loadConfig(configPath) {
  if (!fs.existsSync(configPath)) return { clientTokenHashes: [] };
  try {
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (!config || typeof config !== 'object' || !Array.isArray(config.clientTokenHashes)) {
      return { clientTokenHashes: [], configError: 'invalid-config' };
    }
    if (!Array.isArray(config.clientTokens)) {
      config.clientTokens = (config.clientTokenHashes || []).map(hash => ({
        hash,
        role: 'DEMO',
        label: 'legacy',
        revoked: false
      }));
    }
    return config;
  } catch (_) {
    return { clientTokenHashes: [], configError: 'invalid-json' };
  }
}

export function saveConfig(configPath, config) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const tempPath = configPath + '.tmp-' + process.pid;
  fs.writeFileSync(tempPath, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tempPath, configPath);
}

export function validateTelemetryPayload(payload) {
  if (!payload || typeof payload !== 'object') return 'payload-not-object';
  if (payload.schema !== 'battle-telemetry/v1') return 'unsupported-schema';
  if (typeof payload.eventId !== 'string' || !/^bt-[a-zA-Z0-9_-]{8,128}$/.test(payload.eventId)) return 'invalid-event-id';
  if (typeof payload.fightId !== 'string' || payload.fightId.length > 64) return 'invalid-fight-id';
  if (!Number.isInteger(payload.turnCount) || payload.turnCount < 0 || payload.turnCount > 10000) return 'invalid-turn-count';
  if (!Array.isArray(payload.events) || payload.events.length > 500) return 'invalid-events';
  if (payload.events.some(e => !e || typeof e !== 'object' || typeof e.type !== 'string' || e.type.length > 64)) return 'invalid-event';
  if (typeof payload.client !== 'object' || typeof payload.client.role !== 'string') return 'invalid-client';
  if (!['ROOT', 'DEMO'].includes(payload.client.role)) return 'invalid-client-role';
  if (typeof payload.capturedAt !== 'string' || payload.capturedAt.length > 64) return 'invalid-captured-at';
  if (Object.prototype.hasOwnProperty.call(payload, 'decisionId')) return 'decision-id-must-not-be-in-battle-telemetry';
  if (Object.prototype.hasOwnProperty.call(payload, 'formulaWeights')) return 'formula-weights-must-not-be-in-battle-telemetry';
  return null;
}

export function createTelemetryServer({ configPath, storePath, now = () => Date.now(), rateLimit = 60 } = {}) {
  configPath = configPath || defaultConfigPath;
  storePath = storePath || defaultStorePath;
  const config = loadConfig(configPath);
  const seen = new Set();
  const rate = new Map();
  const accepted = [];
  const auditPath = (config.auditPath || storePath + '.audit.jsonl');
  fs.mkdirSync(path.dirname(auditPath), { recursive: true });

  if (fs.existsSync(storePath)) {
    for (const line of fs.readFileSync(storePath, 'utf8').split('\n')) {
      if (!line) continue;
      try {
        const record = JSON.parse(line);
        if (record && record.eventId) seen.add(record.eventId);
      } catch (_) {}
    }
  }

  fs.mkdirSync(path.dirname(storePath), { recursive: true });

  function allowRate(remoteAddress) {
    const key = String(remoteAddress || 'unknown');
    const entry = rate.get(key) || { count: 0, resetAt: now() + 60000 };
    if (now() >= entry.resetAt) {
      entry.count = 0;
      entry.resetAt = now() + 60000;
    }
    entry.count++;
    rate.set(key, entry);
    return entry.count <= rateLimit;
  }

  function send(res, status, body) {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(body));
  }

  function authorized(req) {
    const header = req.headers.authorization || '';
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) return false;
    const hash = hashToken(match[1].trim());
    const legacy = (config.clientTokenHashes || []).includes(hash);
    if (legacy) {
      const record = (config.clientTokens || []).find(item => item && item.hash === hash);
      if (record) return record.revoked ? false : { role: record.role === 'ROOT' ? 'ROOT' : 'DEMO' };
      return { role: 'DEMO' };
    }
    const record = (config.clientTokens || []).find(item => item && item.hash === hash);
    if (!record || record.revoked) return false;
    return { role: record.role === 'ROOT' ? 'ROOT' : 'DEMO' };
  }

  function audit(status, eventId, role, detail) {
    const record = {
      at: new Date(now()).toISOString(),
      status,
      eventId: eventId || null,
      role: role || null,
      detail: detail || null
    };
    fs.appendFileSync(auditPath, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 });
  }

  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', 'null');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');

    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (req.url !== '/v1/telemetry/events' || req.method !== 'POST') {
      send(res, 404, { ok: false, error: 'not-found' });
      return;
    }
    const auth = authorized(req);
    if (!auth) {
      send(res, 401, { ok: false, error: 'unauthorized' });
      audit('unauthorized', null, null, req.socket && req.socket.remoteAddress);
      return;
    }
    if (!allowRate(req.socket && req.socket.remoteAddress)) {
      send(res, 429, { ok: false, error: 'rate-limited' });
      return;
    }

    let body = '';
    let rejectedForSize = false;
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 256 * 1024) {
        rejectedForSize = true;
        send(res, 413, { ok: false, error: 'payload-too-large' });
        req.destroy();
      }
    });
    req.on('end', () => {
      if (rejectedForSize) return;
      let payload;
      try { payload = JSON.parse(body); } catch (_) {
        send(res, 400, { ok: false, error: 'invalid-json' });
        return;
      }
      const error = validateTelemetryPayload(payload);
      if (error) {
        send(res, 400, { ok: false, error });
        audit('invalid-schema', payload && payload.eventId ? payload.eventId : null, auth.role, error);
        return;
      }
      if (payload.client.role !== auth.role) {
        send(res, 403, { ok: false, error: 'client-role-mismatch' });
        audit('role-mismatch', payload.eventId, auth.role, payload.client.role);
        return;
      }
      if (seen.has(payload.eventId)) {
        send(res, 200, { ok: true, status: 'duplicate', eventId: payload.eventId });
        audit('duplicate', payload.eventId, auth.role, null);
        return;
      }

      const record = {
        eventId: payload.eventId,
        receivedAt: new Date(now()).toISOString(),
        payload
      };
      fs.appendFileSync(storePath, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 });
      seen.add(payload.eventId);
      accepted.push(payload.eventId);
      audit('received', payload.eventId, auth.role, null);
      send(res, 201, { ok: true, status: 'received', eventId: payload.eventId });
    });
  });

  return { server, configPath, storePath, seen, accepted, configError: config.configError || null };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const args = process.argv.slice(2);
  const getArg = name => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : null;
  };
  const configPath = getArg('--config') || defaultConfigPath;
  const storePath = getArg('--store') || defaultStorePath;

  if (args.includes('--list-tokens')) {
    const config = loadConfig(configPath);
    const records = Array.isArray(config.clientTokens) ? config.clientTokens : [];
    records.forEach((record, index) => {
      process.stdout.write(JSON.stringify({
        index,
        role: record.role,
        label: record.label,
        hashPrefix: String(record.hash || '').slice(0, 12),
        revoked: record.revoked === true
      }) + '\n');
    });
    process.exit(0);
  }

  if (args.includes('--revoke-token')) {
    const token = fs.readFileSync(0, 'utf8').trim();
    if (!token) {
      process.stderr.write('Token is required on stdin\n');
      process.exit(1);
    }
    const config = loadConfig(configPath);
    const hash = hashToken(token);
    let changed = false;
    config.clientTokens = Array.isArray(config.clientTokens) ? config.clientTokens : [];
    config.clientTokens.forEach(record => {
      if (record && record.hash === hash) {
        record.revoked = true;
        record.revokedAt = new Date().toISOString();
        changed = true;
      }
    });
    saveConfig(configPath, config);
    process.stdout.write(changed ? 'revoked\n' : 'token-not-found\n');
    process.exit(changed ? 0 : 2);
  }

  if (args.includes('--issue-token')) {
    const token = randomToken();
    const config = loadConfig(configPath);
    const roleArg = (getArg('--role') || 'DEMO').toUpperCase();
    const role = roleArg === 'ROOT' ? 'ROOT' : 'DEMO';
    const hash = hashToken(token);
    config.clientTokenHashes = Array.from(new Set([...(config.clientTokenHashes || []), hash]));
    config.clientTokens = Array.isArray(config.clientTokens) ? config.clientTokens : [];
    config.clientTokens.push({
      hash,
      role,
      label: getArg('--label') || role.toLowerCase(),
      revoked: false,
      issuedAt: new Date().toISOString()
    });
    config.updatedAt = new Date().toISOString();
    saveConfig(configPath, config);
    process.stdout.write(token + '\n');
    process.exit(0);
  }

  const port = Number(getArg('--port')) || 37123;
  const host = '127.0.0.1';
  const runtime = createTelemetryServer({ configPath, storePath });
  if (runtime.configError) {
    process.stderr.write('Refusing to start with invalid telemetry config: ' + runtime.configError + '\n');
    process.exit(1);
  }
  runtime.server.listen(port, host, () => {
    process.stdout.write(`Arena telemetry server listening on http://${host}:${port}\n`);
  });
}
