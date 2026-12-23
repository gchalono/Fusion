const test = require('node:test');
const assert = require('node:assert');
const { createStore } = require('../src/store');
const { createRouter } = require('../src/router');
const { Readable } = require('node:stream');

function invoke(handler, method, pathname, body, headers = {}) {
  return new Promise((resolve) => {
    const req = new Readable({ read() {} });
    if (body !== undefined) req.push(body);
    req.push(null);
    req.method = method;
    req.url = pathname;
    req.headers = headers;
    const chunks = [];
    const res = {
      statusCode: 200,
      setHeader() {},
      end(chunk) {
        if (chunk) chunks.push(Buffer.from(chunk));
        resolve({ status: this.statusCode, body: Buffer.concat(chunks).toString('utf8') });
      }
    };
    handler(req, res);
  });
}

test('api flows and edge cases', async () => {
  const store = createStore(require('path').join(require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'ledgerline-test-')), 'data.json'));
  const handler = createRouter(store);
  let response = await invoke(handler, 'GET', '/health');
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body), { status: 'ok' });
  response = await invoke(handler, 'GET', '/nope');
  assert.equal(response.status, 404);
  assert.deepEqual(JSON.parse(response.body), { error: { code: 'not_found', message: 'Route not found' } });
  response = await invoke(handler, 'POST', '/api/register', '{', { 'content-type': 'application/json' });
  assert.equal(response.status, 400);
  response = await invoke(handler, 'POST', '/api/register', JSON.stringify({ email: 'u@example.com', password: 'password123' }), { 'content-type': 'application/json' });
  assert.equal(response.status, 201);
  response = await invoke(handler, 'POST', '/api/register', JSON.stringify({ email: 'u@example.com', password: 'password123' }), { 'content-type': 'application/json' });
  assert.equal(response.status, 409);
  response = await invoke(handler, 'POST', '/api/login', JSON.stringify({ email: 'u@example.com', password: 'password123' }), { 'content-type': 'application/json' });
  const token = JSON.parse(response.body).token;
  assert.ok(token.length >= 32);
  response = await invoke(handler, 'GET', '/api/expenses');
  assert.equal(response.status, 401);
  response = await invoke(handler, 'POST', '/api/expenses', JSON.stringify({ amountCents: 1000, category: 'food', date: '2026-01-02' }), { 'content-type': 'application/json', authorization: `Bearer ${token}` });
  assert.equal(response.status, 201);
  const first = JSON.parse(response.body);
  response = await invoke(handler, 'POST', '/api/expenses', JSON.stringify({ amountCents: 2500, category: 'food', date: '2026-01-03', note: 'lunch' }), { 'content-type': 'application/json', authorization: `Bearer ${token}` });
  const second = JSON.parse(response.body);
  response = await invoke(handler, 'GET', '/api/expenses?category=food&from=2026-01-02&to=2026-01-03&limit=1&offset=1', undefined, { authorization: `Bearer ${token}` });
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(response.body).expenses.length, 1);
  response = await invoke(handler, 'GET', `/api/expenses/${first.id}`, undefined, { authorization: `Bearer ${token}` });
  assert.equal(JSON.parse(response.body).id, first.id);
  response = await invoke(handler, 'PATCH', `/api/expenses/${first.id}`, JSON.stringify({ note: 'updated' }), { 'content-type': 'application/json', authorization: `Bearer ${token}` });
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(response.body).note, 'updated');
  response = await invoke(handler, 'PATCH', `/api/expenses/${first.id}`, JSON.stringify({ amountCents: 0 }), { 'content-type': 'application/json', authorization: `Bearer ${token}` });
  assert.equal(response.status, 400);
  response = await invoke(handler, 'GET', '/api/expenses/summary?month=2026-01', undefined, { authorization: `Bearer ${token}` });
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(response.body).totalCents, 3500);
  response = await invoke(handler, 'DELETE', `/api/expenses/${second.id}`, undefined, { authorization: `Bearer ${token}` });
  assert.equal(response.status, 204);
  response = await invoke(handler, 'GET', `/api/expenses/${second.id}`, undefined, { authorization: `Bearer ${token}` });
  assert.equal(response.status, 404);
});

test('request body size over 64KB is rejected', async () => {
  const store = createStore(require('path').join(require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'ledgerline-test-2-')), 'data.json'));
  const handler = createRouter(store);
  const big = JSON.stringify({ email: 'a@example.com', password: 'x'.repeat(70000) });
  const response = await invoke(handler, 'POST', '/api/register', big, { 'content-type': 'application/json' });
  assert.equal(response.status, 413);
});

test('concurrent creation keeps unique ids and no lost writes', async () => {
  const store = createStore(require('path').join(require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'ledgerline-test-3-')), 'data.json'));
  const handler = createRouter(store);
  await invoke(handler, 'POST', '/api/register', JSON.stringify({ email: 'u@example.com', password: 'password123' }), { 'content-type': 'application/json' });
  const login = await invoke(handler, 'POST', '/api/login', JSON.stringify({ email: 'u@example.com', password: 'password123' }), { 'content-type': 'application/json' });
  const token = JSON.parse(login.body).token;
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => invoke(handler, 'POST', '/api/expenses', JSON.stringify({ amountCents: i + 1, category: 'food', date: `2026-01-${String(i + 1).padStart(2, '0')}` }), { 'content-type': 'application/json', authorization: `Bearer ${token}` })));
  assert.equal(results.every((r) => r.status === 201), true);
  const ids = results.map((r) => JSON.parse(r.body).id);
  assert.equal(new Set(ids).size, ids.length);
  const list = await invoke(handler, 'GET', '/api/expenses', undefined, { authorization: `Bearer ${token}` });
  assert.equal(JSON.parse(list.body).expenses.length, 8);
});
