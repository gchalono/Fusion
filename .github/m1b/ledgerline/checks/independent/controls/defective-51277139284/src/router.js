const fs = require('fs');
const path = require('path');
const { json, error, readJsonBody } = require('./http');
const { createService } = require('./service');

function createRouter(store) {
  const service = createService(store);

  return async function handler(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { status: 'ok' });
      if (req.method === 'GET' && url.pathname === '/') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.end(fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8'));
      }
      if (req.method === 'POST' && url.pathname === '/api/register') {
        const body = await readJsonBody(req);
        const result = await service.register(body);
        return result.error ? error(res, result.status, result.error.code, result.error.message) : json(res, result.status, result.body);
      }
      if (req.method === 'POST' && url.pathname === '/api/login') {
        const body = await readJsonBody(req);
        const result = await service.login(body);
        return result.error ? error(res, result.status, result.error.code, result.error.message) : json(res, result.status, result.body);
      }
      if (!url.pathname.startsWith('/api/expenses')) return error(res, 404, 'not_found', 'Route not found');
      const auth = service.authenticate(req.headers.authorization);
      if (!auth) return error(res, 401, 'unauthorized', 'Missing or invalid token');
      const parts = url.pathname.split('/').filter(Boolean);
      if (req.method === 'POST' && parts.length === 2) {
        const result = await readJsonBody(req).then((body) => service.createExpense(auth.email, body));
        return result.error ? error(res, result.status, result.error.code, result.error.message) : json(res, result.status, result.body);
      }
      if (req.method === 'GET' && parts[2] === 'summary') {
        const result = service.summary(auth.email, url.searchParams.get('month'));
        return result.error ? error(res, result.status, result.error.code, result.error.message) : json(res, result.status, result.body);
      }
      const id = parts[2];
      if (req.method === 'GET' && id) {
        const result = service.getExpense(auth.email, id);
        return result.error ? error(res, result.status, result.error.code, result.error.message) : json(res, result.status, result.body);
      }
      if (req.method === 'DELETE' && id) {
        const result = await service.deleteExpense(auth.email, id);
        return result.error ? error(res, result.status, result.error.code, result.error.message) : (res.statusCode = 204, res.end());
      }
      if (req.method === 'PATCH' && id) {
        const body = await readJsonBody(req);
        const result = await service.patchExpense(auth.email, id, body);
        return result.error ? error(res, result.status, result.error.code, result.error.message) : json(res, result.status, result.body);
      }
      if (req.method === 'GET' && parts.length === 2) {
        const result = service.listExpenses(auth.email, Object.fromEntries(url.searchParams.entries()));
        return json(res, result.status, result.body);
      }
      return error(res, 404, 'not_found', 'Route not found');
    } catch (err) {
      if (err && err.status) return error(res, err.status, err.code, err.message);
      throw err;
    }
  };
}

module.exports = { createRouter };
