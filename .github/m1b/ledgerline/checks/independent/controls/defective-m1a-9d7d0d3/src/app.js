const http = require('http');
const fs = require('fs');
const path = require('path');
const { createRouter } = require('./router');
const { createStore } = require('./store');
const { createAuthRoutes } = require('./auth');
const { createExpenseRoutes } = require('./expenses');
const { createSummaryRoutes } = require('./summary');
const { htmlResponse, notFound } = require('./http');
function createApp({ dataFile }) { const store = createStore(dataFile); const router = createRouter(); router.get('/health', async () => ({ send(res) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ status: 'ok' })); } })); router.get('/', async () => htmlResponse(200, fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8'))); createAuthRoutes(router, store); createExpenseRoutes(router, store); createSummaryRoutes(router, store); return http.createServer(async (req, res) => { const result = await router.handle(req); if (!result) return notFound(res); return result.send(res); }); }
module.exports = { createApp };
