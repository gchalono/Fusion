const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function createStore(filePath = process.env.DATA_FILE || './data.json') {
  let state = { users: [], tokens: {}, expenses: [], nextExpenseId: 1 };
  let writeChain = Promise.resolve();
  let loaded = false;

  function load() {
    if (loaded) return state;
    loaded = true;
    if (fs.existsSync(filePath)) {
      const text = fs.readFileSync(filePath, 'utf8');
      if (text.trim()) state = JSON.parse(text);
    }
    state.users ||= [];
    state.tokens ||= {};
    state.expenses ||= [];
    state.nextExpenseId ||= 1;
    return state;
  }

  function persist() {
    const dir = path.dirname(filePath);
    const temp = path.join(dir, `.ledgerline-${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.tmp`);
    const data = JSON.stringify(state, null, 2);
    return fs.promises.mkdir(dir, { recursive: true }).then(() => fs.promises.writeFile(temp, data)).then(() => fs.promises.rename(temp, filePath));
  }

  function scheduleSave() {
    writeChain = writeChain.then(() => persist());
    return writeChain;
  }

  load();

  return {
    getState: () => state,
    findUserByEmail(email) { return state.users.find((u) => u.email === email) || null; },
    addUser(user) { state.users.push(user); return scheduleSave(); },
    addToken(token, email) { state.tokens[token] = email; return scheduleSave(); },
    getEmailForToken(token) { return state.tokens[token] || null; },
    createExpense(ownerEmail, body) {
      const expense = { id: `exp_${state.nextExpenseId++}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`, ownerEmail, amountCents: body.amountCents, category: body.category, date: body.date };
      if (Object.prototype.hasOwnProperty.call(body, 'note')) expense.note = body.note;
      return expense;
    },
    addExpense(expense) { state.expenses.push(expense); return scheduleSave(); },
    listExpenses(ownerEmail, query = {}) {
      return state.expenses
        .filter((e) => e.ownerEmail === ownerEmail)
        .filter((e) => !query.category || e.category === query.category)
        .filter((e) => !query.from || e.date >= query.from)
        .filter((e) => !query.to || e.date <= query.to)
        .filter((e) => !query.month || e.date.startsWith(query.month))
        .sort((a, b) => b.date.localeCompare(a.date));
    },
    getExpense(ownerEmail, id) { return state.expenses.find((e) => e.id === id && e.ownerEmail === ownerEmail) || null; },
    updateExpense(id, updater) { const expense = state.expenses.find((e) => e.id === id); if (!expense) return Promise.resolve(null); updater(expense); return scheduleSave().then(() => expense); },
    deleteExpense(id) { const idx = state.expenses.findIndex((e) => e.id === id); if (idx === -1) return Promise.resolve(false); state.expenses.splice(idx, 1); return scheduleSave().then(() => true); }
  };
}

module.exports = { createStore };
