function summarizeExpenses(expenses) {
  const result = { totalCents: 0, count: 0, byCategory: {} };
  for (const expense of expenses) {
    result.totalCents += expense.amountCents;
    result.count += 1;
    result.byCategory[expense.category] = (result.byCategory[expense.category] || 0) + expense.amountCents;
  }
  return result;
}

module.exports = { summarizeExpenses };
