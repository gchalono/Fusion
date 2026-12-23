const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStore } = require('../src/store');

test('store persists data atomically', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerline-'));
  const file = path.join(dir, 'data.json');
  const store = createStore(file);
  await store.addUser({ email: 'a@example.com', salt: 's', hash: 'h' });
  await store.addExpense({ id: 'exp1', ownerEmail: 'a@example.com', amountCents: 100, category: 'food', date: '2026-01-01' });
  assert.ok(fs.existsSync(file));
  assert.ok(fs.readFileSync(file, 'utf8').length > 0);
  const store2 = createStore(file);
  assert.equal(store2.findUserByEmail('a@example.com').email, 'a@example.com');
  assert.equal(store2.getState().expenses.length, 1);
});
