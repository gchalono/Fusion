const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable, Writable } = require('node:stream');
const { createApp } = require('../src/app');

function makeReq({ method, url, headers = {}, body = '' }) {
  const req = new Readable({ read() {} });
  req.method = method;
  req.url = url;
  req.headers = headers;
  process.nextTick(() => {
    if (body) req.push(body);
    req.push(null);
  });
  return req;
}

function makeRes() {
  const chunks = [];
  const res = new Writable({ write(chunk, enc, cb) { chunks.push(Buffer.from(chunk)); cb(); } });
  res.headers = {};
  res.writeHead = (statusCode, headers) => { res.statusCode = statusCode; res.headers = headers || {}; };
  res.end = (chunk) => { if (chunk) chunks.push(Buffer.from(chunk)); res.body = Buffer.concat(chunks).toString(); res.emit('finish'); };
  return res;
}

async function call(server, method, url, body, token) {
  const req = makeReq({ method, url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? '' : JSON.stringify(body) });
  const res = makeRes();
  await server.emit('request', req, res);
  await new Promise((r) => res.once('finish', r));
  return { status: res.statusCode, body: res.body, headers: res.headers };
}

function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerline-'));
  const server = createApp({ dataFile: path.join(dir, 'data.json') });
  return server;
}

test('health and basic flows', async () => {
  const server = start();
  const health = await call(server, 'GET', '/health');
  assert.equal(health.status, 200);
  assert.deepEqual(JSON.parse(health.body), { status: 'ok' });
  const reg = await call(server, 'POST', '/api/register', { email: 'u@example.com', password: 'password1' });
  assert.equal(reg.status, 201);
  const login = await call(server, 'POST', '/api/login', { email: 'u@example.com', password: 'password1' });
  const token = JSON.parse(login.body).token;
  const created = await call(server, 'POST', '/api/expenses', { amountCents: 1234, category: 'food', date: '2026-12-03', note: '<b>x</b>' }, token);
  assert.equal(created.status, 201);
  assert.equal(JSON.parse(created.body).note, '<b>x</b>');
  const list = await call(server, 'GET', '/api/expenses', undefined, token);
  assert.equal(JSON.parse(list.body).expenses.length, 1);
});
