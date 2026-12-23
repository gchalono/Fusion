const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch();
  for (const [name, viewport] of [['desktop', { width: 1280, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    const page = await browser.newPage({ viewport });
    const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push(m.text()));
    await page.goto('http://localhost:8765/'); await page.waitForTimeout(500);
    const rows0 = await page.locator('#expenses article').count();
    await page.fill('#amount', '7.25'); await page.fill('#category', 'books'); await page.fill('#description', `ui-${name}`); await page.fill('#date', '2026-12-15');
    await page.click('#expense-form button:not([type])'); await page.waitForTimeout(400);
    const rows1 = await page.locator('#expenses article').count();
    // edit the new row
    const row = page.locator('#expenses article', { hasText: `ui-${name}` });
    await row.locator('button', { hasText: 'Edit' }).click(); await page.fill('#amount', '8.00'); await page.click('#expense-form button:not([type])'); await page.waitForTimeout(400);
    const edited = await page.locator('#expenses article', { hasText: `ui-${name}` }).innerText();
    const rowsAfterEdit = await page.locator('#expenses article').count();
    // filter
    await page.fill('#search', `ui-${name}`); await page.click('#filter-button'); await page.waitForTimeout(300);
    const filtered = await page.locator('#expenses article').count();
    await page.fill('#search', ''); await page.click('#filter-button'); await page.waitForTimeout(300);
    // budget
    await page.fill('#budget-category', 'Books'); await page.fill('#budget-amount', '20'); await page.click('#budget-form button'); await page.waitForTimeout(300);
    const budgets = await page.locator('#budgets').innerText();
    // charts
    await page.fill('#chart-month', '2026-12'); await page.click('#chart-button');
    await page.fill('#series-from', '2026-10'); await page.fill('#series-to', '2026-12'); await page.click('#series-button'); await page.waitForTimeout(300);
    const painted = await page.evaluate(() => ['category-chart', 'series-chart'].map(id => { const c = document.getElementById(id); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; }));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await page.screenshot({ path: `ui-${name}.png`, fullPage: true });
    // delete
    await page.locator('#expenses article', { hasText: `ui-${name}` }).locator('button', { hasText: 'Delete' }).click(); await page.waitForTimeout(400);
    const rowsEnd = await page.locator('#expenses article').count();
    console.log(JSON.stringify({ name, rows0, rows1, edited, rowsAfterEdit, filtered, budgets: budgets.replace(/\n/g, ' | '), paintedPixels: painted, horizontalOverflowPx: overflow, rowsEnd, errors }));
    await page.close();
  }
  await browser.close();
})();
