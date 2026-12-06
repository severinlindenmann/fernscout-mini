// Fixes from the owner's phone walkthrough (PER-68): each test is one thing he hit on his iPhone.
const { test } = require('@playwright/test');
const { open, blankTiles, expect } = require('../helpers');

test('PER-69: a tap on a day number on the map opens that day', async ({ page }, info) => {
  await blankTiles(page); await open(page);
  const num = page.locator('.stopn.tap:not(.dc)').first();
  await expect(num).toBeVisible();
  const n = await num.evaluate(el => [...document.querySelectorAll('.stopn')].indexOf(el));
  /* on the phone a real finger tap (touch events), on the desktop a click */
  if (info.project.use.hasTouch) await num.tap(); else await num.click();
  await page.waitForTimeout(1200);
  const open1 = await page.evaluate(() => { const r = document.querySelector('.row.open'); return r ? Number(r.dataset.i) : -1; });
  expect(open1, 'the day of the number is open in the sheet').toBe(n);
});
