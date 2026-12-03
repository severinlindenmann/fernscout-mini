// Pictures of the main screens compared with the approved ones in specs/__screens__/. A change on purpose:
// ./verify.sh --update-snapshots, look at the new pictures, and say why in the ticket.
const { test } = require('@playwright/test');
const { open, blankTiles, expect } = require('../helpers');
const mask = page => [page.locator('#ourtime'), page.locator('.tmw'), page.locator('.leaflet-control-attribution'), page.locator('.tm-lab')];
test('pictures of the main screens (look E)', async ({ page }) => {
  await blankTiles(page); await open(page, { look: 'E' }); await page.waitForTimeout(1500);
  await expect(page).toHaveScreenshot('home.png', { mask: mask(page) });
  await page.locator('#title').first().click(); await page.waitForTimeout(1500);
  await expect(page).toHaveScreenshot('trips.png', { mask: mask(page) });
  await page.locator('#allGo').click(); await page.waitForTimeout(2500);
  await expect(page).toHaveScreenshot('alle-reisen.png', { mask: mask(page) });
});
