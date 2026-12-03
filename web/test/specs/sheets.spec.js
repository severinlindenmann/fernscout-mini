// The sheets fit the screen at every text size (FERN-43): the text size grows the sheet with CSS zoom, which also
// scaled its full-screen height, so on the phone the trips sheet sat ~100 px above the top with its close button.
const { test } = require('@playwright/test');
const { open, blankTiles, expect } = require('../helpers');

for (const look of [''] /* look E is the only look (FERN-36); '' = the plain address */) {
  test(`trips sheet fits the screen at every text size, look E`, async ({ page }) => {
    await blankTiles(page); await open(page, { look });
    const vh = page.viewportSize().height;
    for (const fs of ['n', 'l', 'xl']) {
      await page.evaluate(v => { document.documentElement.dataset.fs = v; }, fs);
      await page.locator('#title').first().click(); await page.waitForTimeout(700);
      const r = await page.evaluate(() => { const b = e => e && e.getBoundingClientRect(); const s = b(document.querySelector('#sheet')), x = b(document.querySelector('#tsx')), h = b(document.querySelector('.tsh h2'));
        return { sheet: [Math.round(s.top), Math.round(s.bottom)], close: x && [Math.round(x.top), Math.round(x.bottom)], title: h && Math.round(h.top) }; });
      expect(r.sheet[0], `trips sheet top inside the screen (text size ${fs})`).toBeGreaterThanOrEqual(0);
      expect(r.sheet[1], `trips sheet bottom inside the screen (text size ${fs})`).toBeLessThanOrEqual(vh + 1);
      expect(r.close[0], `close button inside the screen (text size ${fs})`).toBeGreaterThanOrEqual(0);
      expect(r.title, `title inside the screen (text size ${fs})`).toBeGreaterThanOrEqual(0);
      await page.locator('#tsx').click(); await page.waitForTimeout(500);
    }
  });
}
