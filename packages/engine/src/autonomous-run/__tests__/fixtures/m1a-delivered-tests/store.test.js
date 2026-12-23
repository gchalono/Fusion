const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../src/store');

test('store persists across reloads', async () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerline-')); const file = path.join(dir, 'data.json'); const store1 = createStore(file); await store1.register('a@example.com', 'hash', 'salt'); await store1.addExpense('a@example.com', { amountCents: 100, category: 'food', date: '2026-01-02' }); assert.ok(fs.existsSync(file)); assert.ok(fs.statSync(file).size > 0); const store2 = createStore(file); assert.equal(store2.getUser('a@example.com').email, 'a@example.com'); assert.equal(store2.listExpenses('a@example.com').length, 1); });
