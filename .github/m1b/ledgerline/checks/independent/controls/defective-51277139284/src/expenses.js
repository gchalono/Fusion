const { validateExpenseInput } = require('./validation');

function expenseObject(expense) {
  const result = { id: expense.id, amountCents: expense.amountCents, category: expense.category, date: expense.date };
  if (Object.prototype.hasOwnProperty.call(expense, 'note')) result.note = expense.note;
  return result;
}

function createExpense(store, email, body) {
  const validation = validateExpenseInput(body, false);
  if (!validation.valid) return { error: 'invalid expense' };
  const expense = { id: `exp_${store.getState().nextExpenseId}_${Date.now()}_${Math.random().toString(16).slice(2)}`, ownerEmail: email, amountCents: body.amountCents, category: body.category, date: body.date };
  if (Object.prototype.hasOwnProperty.call(body, 'note')) expense.note = body.note;
  return store.addExpense(expense).then(() => expenseObject(expense));
}

module.exports = { expenseObject, createExpense };
