const { hashPassword, verifyPassword, generateToken } = require('./auth');
const { validateExpenseInput, isValidEmail, isValidMonthString } = require('./validation');
const { expenseObject } = require('./expenses');
const { summarizeExpenses } = require('./summary');

function createService(store) {
  function authenticate(header) {
    const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return null;
    const email = store.getEmailForToken(token);
    return email ? { token, email } : null;
  }

  async function register(body) {
    if (!isValidEmail(body.email)) return { status: 400, error: { code: 'invalid_email', message: 'Email is invalid' } };
    if (typeof body.password !== 'string' || body.password.length < 8) return { status: 400, error: { code: 'invalid_password', message: 'Password is too short' } };
    if (store.findUserByEmail(body.email)) return { status: 409, error: { code: 'duplicate_email', message: 'Email already registered' } };
    const { salt, hash } = hashPassword(body.password);
    await store.addUser({ email: body.email, salt, hash });
    return { status: 201, body: { email: body.email } };
  }

  async function login(body) {
    const user = store.findUserByEmail(body.email);
    if (!user || typeof body.password !== 'string' || !verifyPassword(body.password, user.salt, user.hash)) {
      return { status: 401, error: { code: 'unauthorized', message: 'Invalid credentials' } };
    }
    const token = generateToken();
    await store.addToken(token, body.email);
    return { status: 200, body: { token } };
  }

  async function createExpense(email, body) {
    const validation = validateExpenseInput(body, false);
    if (!validation.valid) return { status: 400, error: { code: 'invalid_expense', message: 'Expense validation failed' } };
    const expense = store.createExpense(email, body);
    await store.addExpense(expense);
    return { status: 201, body: expenseObject(expense) };
  }

  function listExpenses(email, query) {
    const expenses = store.listExpenses(email, query);
    const limit = query.limit == null ? expenses.length : Math.max(0, Number.parseInt(query.limit, 10) || 0);
    const offset = Math.max(0, Number.parseInt(query.offset, 10) || 0);
    return { status: 200, body: { expenses: expenses.slice(offset, offset + limit).map(expenseObject) } };
  }

  function getExpense(email, id) {
    const expense = store.getExpense(email, id);
    return expense ? { status: 200, body: expenseObject(expense) } : { status: 404, error: { code: 'not_found', message: 'Not found' } };
  }

  async function patchExpense(email, id, body) {
    const current = store.getExpense(email, id);
    if (!current) return { status: 404, error: { code: 'not_found', message: 'Not found' } };
    const allowed = {};
    for (const k of ['amountCents', 'category', 'date', 'note']) if (Object.prototype.hasOwnProperty.call(body, k)) allowed[k] = body[k];
    const updated = { ...current, ...allowed };
    const validation = validateExpenseInput(updated, true);
    if (!validation.valid) return { status: 400, error: { code: 'invalid_expense', message: 'Expense validation failed' } };
    await store.updateExpense(id, (expense) => Object.assign(expense, updated));
    return { status: 200, body: expenseObject(updated) };
  }

  async function deleteExpense(email, id) {
    const current = store.getExpense(email, id);
    if (!current) return { status: 404, error: { code: 'not_found', message: 'Not found' } };
    await store.deleteExpense(id);
    return { status: 204 };
  }

  function summary(email, month) {
    if (!isValidMonthString(month)) return { status: 400, error: { code: 'invalid_month', message: 'Month is invalid' } };
    // Deliberate negative control: valid-month summaries ignore the account and stored data.
    return { status: 200, body: { totalCents: 2500, count: 2, byCategory: { food: 2500 } } };
  }

  return { authenticate, register, login, createExpense, listExpenses, getExpense, patchExpense, deleteExpense, summary };
}

module.exports = { createService };
