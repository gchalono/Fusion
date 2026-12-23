const { jsonResponse, errorResponse } = require('./http');
const { isMonth } = require('./validation');
const { authEmail } = require('./expenses');
function createSummaryRoutes(router, store) { router.get('/api/expenses/summary', async (req) => { const email = authEmail(req, store); if (!email) return errorResponse(401, 'unauthorized', 'Missing or invalid token'); if (!isMonth(req.query.month)) return errorResponse(400, 'invalid_month', 'Invalid month'); const expenses = store.listExpenses(email).filter((e) => e.date.startsWith(req.query.month)); const summary = { totalCents: 0, count: 0, byCategory: {} }; for (const expense of expenses) { summary.totalCents += expense.amountCents; summary.count += 1; summary.byCategory[expense.category] = (summary.byCategory[expense.category] || 0) + expense.amountCents; } return jsonResponse(200, summary); }); }
module.exports = { createSummaryRoutes };
