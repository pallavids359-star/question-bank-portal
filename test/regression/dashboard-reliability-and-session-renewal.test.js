'use strict';

// Behaviour tests for: dashboard retries / partial results, readable errors,
// sliding JWT renewal and clear expiry errors. Supabase is replaced by fakes.

process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');

const root = path.resolve(__dirname, '../..');
const { getJwtSecret } = require(path.join(root, 'lib/config'));

// ── Fake Supabase client ──────────────────────────────────────────
// handler(table, ops) -> { data, error, count, status }
function fakeClient(name, handler) {
  return {
    name,
    from(table) {
      const ops = [];
      const builder = new Proxy({}, {
        get(_, prop) {
          if (prop === 'then') {
            return (resolve, reject) => Promise.resolve()
              .then(() => handler(table, ops.slice()))
              .then(resolve, reject);
          }
          return (...args) => { ops.push([prop, ...args]); return builder; };
        },
      });
      return builder;
    },
  };
}

const SHARDS = ['physics-11', 'physics-12', 'chemistry-11', 'chemistry-12',
  'biology-11', 'biology-12', 'mathematics-11', 'mathematics-12'];
let scenario = { failCountsOnce: false, failCountsAlways: false, calls: 0, maxParallel: 0, active: 0 };
const failedOnce = new Set();

function handlerFor(name) {
  return async (table, ops) => {
    const isCount = ops.some(([op, , opts]) => op === 'select' && opts && opts.head);
    if (isCount) {
      scenario.calls++;
      scenario.active++;
      scenario.maxParallel = Math.max(scenario.maxParallel, scenario.active);
      await new Promise(r => setTimeout(r, 2));
      scenario.active--;
      const key = name + JSON.stringify(ops);
      if (scenario.failCountsAlways && name === 'control') {
        return { data: null, count: null, status: 503, error: { message: '', code: '', details: '', hint: '' } };
      }
      if (scenario.failCountsOnce && !failedOnce.has(key)) {
        failedOnce.add(key);
        return { data: null, count: null, status: 503, error: { message: '', code: '', details: '', hint: '' } };
      }
      return { data: null, count: name === 'control' ? 5 : 2, error: null, status: 200 };
    }
    if (table === 'users') return { data: [{ id: 'u1', name: 'Admin', email: 'a@x', role: 'admin', subject: 'All', status: 'active' }], error: null };
    return { data: [], error: null, status: 200 };
  };
}

function installFakes() {
  const control = fakeClient('control', handlerFor('control'));
  require.cache[require.resolve(path.join(root, 'lib/supabase-control'))] = { exports: control, loaded: true };
  require.cache[require.resolve(path.join(root, 'lib/supabase'))] = { exports: control, loaded: true };
  for (const shard of SHARDS) {
    const file = require.resolve(path.join(root, `lib/supabase-${shard}`));
    require.cache[file] = { exports: fakeClient(shard, handlerFor(shard)), loaded: true };
  }
}
installFakes();

const dashboardRouter = require(path.join(root, 'routes/dashboard'));
const { requireAuth } = require(path.join(root, 'middleware/auth'));

function startApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/dashboard', dashboardRouter);
  app.get('/api/ping', requireAuth, (req, res) => res.json({ ok: true }));
  return new Promise(resolve => {
    const server = http.createServer(app).listen(0, () => resolve(server));
  });
}

function get(server, url, token) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    http.get({ host: '127.0.0.1', port, path: url, headers: token ? { Authorization: `Bearer ${token}` } : {} }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: body ? JSON.parse(body) : null }));
    }).on('error', reject);
  });
}

const adminToken = (opts = {}) => jwt.sign(
  { userId: 'u1', email: 'a@x', name: 'Admin', role: 'admin', subject: 'All', loginHistoryId: null },
  getJwtSecret(), { expiresIn: '8h', ...opts });

test('dashboard: an empty-message database failure is retried and the dashboard loads', async () => {
  scenario = { failCountsOnce: true, failCountsAlways: false, calls: 0, maxParallel: 0, active: 0 };
  failedOnce.clear();
  const server = await startApp();
  try {
    const res = await get(server, '/api/dashboard', adminToken());
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.warnings, []);
    // 5 control rows - 8*5 subject rows (clamped to 0) + 8 shards * 2
    assert.equal(typeof res.json.totalQuestions, 'number');
    assert.ok(scenario.maxParallel <= 6, `ran ${scenario.maxParallel} count queries at once`);
  } finally {
    server.close();
  }
});

test('dashboard: a part that keeps failing shows a readable warning instead of failing everything', async () => {
  scenario = { failCountsOnce: false, failCountsAlways: true, calls: 0, maxParallel: 0, active: 0 };
  const server = await startApp();
  try {
    const res = await get(server, '/api/dashboard', adminToken());
    assert.equal(res.status, 200);
    assert.equal(res.json.totalQuestions, null);
    assert.equal(res.json.totalUsers, 1);
    assert.ok(res.json.warnings.length >= 1);
    assert.match(res.json.warnings[0], /^Total questions: questions: HTTP 503$/);
  } finally {
    server.close();
  }
});

test('session: a token past half its lifetime is renewed; a fresh one is not', async () => {
  const server = await startApp();
  try {
    const fresh = await get(server, '/api/ping', adminToken());
    assert.equal(fresh.status, 200);
    assert.equal(fresh.headers['x-refresh-token'], undefined);

    const now = Math.floor(Date.now() / 1000);
    const old = jwt.sign({ userId: 'u1', role: 'admin', iat: now - 5 * 3600, exp: now + 3 * 3600 }, getJwtSecret());
    const aged = await get(server, '/api/ping', old);
    assert.equal(aged.status, 200);
    const renewed = aged.headers['x-refresh-token'];
    assert.ok(renewed, 'expected a renewed token');
    const decoded = jwt.verify(renewed, getJwtSecret());
    assert.equal(decoded.userId, 'u1');
    assert.equal(decoded.role, 'admin');
    assert.ok(decoded.exp - now >= 8 * 3600 - 5);
  } finally {
    server.close();
  }
});

test('session: an expired token gets a clear "Session expired" error', async () => {
  const server = await startApp();
  try {
    const now = Math.floor(Date.now() / 1000);
    const expired = jwt.sign({ userId: 'u1', role: 'admin', iat: now - 9 * 3600, exp: now - 3600 }, getJwtSecret());
    const res = await get(server, '/api/ping', expired);
    assert.equal(res.status, 401);
    assert.equal(res.json.code, 'TOKEN_EXPIRED');
    assert.match(res.json.error, /Session expired/);
    const bad = await get(server, '/api/ping', 'not-a-token');
    assert.equal(bad.json.code, 'TOKEN_INVALID');
  } finally {
    server.close();
  }
});
