// PER-64 (draft 5D): the photo viewer shows one photo, a strip with the day's photos, arrows beside the photo
// (desktop) or swipe (phone), and nothing of the next photo at the edge.
const { test } = require('@playwright/test');
const { open, blankTiles, isPhone, expect } = require('../helpers');

/* open the viewer on the first day with at least two photos (from its day number on the map) */
async function openGallery(page) {
  const nums = page.locator('.stopn.tap:not(.dc)');
  for (let i = 0; i < await nums.count(); i++) {
    await nums.nth(i).click(); await page.waitForTimeout(1000);
    const b = page.locator('.row.open button[data-k="0"]').first(); if (!await b.count()) continue;
    await b.click(); await page.waitForTimeout(900);
    if (await page.locator('#lb .slide').count() >= 2) return page.locator('#lb .slide').count();
    await page.keyboard.press('Escape'); await page.waitForTimeout(600);
  }
  throw new Error('no day with two photos');
}
const count = page => page.locator('#lbCount').textContent();
/* every photo but the open one lies fully outside the screen */
const peeking = page => page.evaluate(() => [...document.querySelectorAll('#lb .slide .ph')].filter((p, i) => { const r = p.getBoundingClientRect(); return r.right > 1 && r.left < innerWidth - 1; }).length);

test.use({ serviceWorkers: 'block' });
test('PER-64: one photo, no neighbour at the edge, a strip of the day, arrows only beside the photo', async ({ page }) => {
  await blankTiles(page); await open(page);
  const n = await openGallery(page);
  await expect(page.locator('#lbStrip button')).toHaveCount(n);
  await expect(page.locator('#lbStrip button').first()).toHaveAttribute('aria-current', 'true');
  expect(await peeking(page), 'only the open photo is on screen').toBe(1);
  if (isPhone(page)) {
    await expect(page.locator('#lbPrev')).toBeHidden(); await expect(page.locator('#lbNext')).toBeHidden();
  } else {
    await expect(page.locator('#lbPrev')).toBeHidden(); await expect(page.locator('#lbNext')).toBeVisible();
    const [a, p] = await Promise.all([page.locator('#lbNext').boundingBox(), page.locator('#lb .slide .ph').first().boundingBox()]);
    expect(a.x, 'the arrow sits right of the photo, not on it').toBeGreaterThanOrEqual(p.x + p.width);
  }
  /* a tap on the second thumbnail opens that photo and marks it */
  await page.locator('#lbStrip button').nth(1).click(); await page.waitForTimeout(900);
  expect(await count(page)).toBe(`2 / ${n}`);
  await expect(page.locator('#lbStrip button').nth(1)).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('#lbStrip button[aria-current]')).toHaveCount(1);
  expect(await peeking(page), 'only the open photo is on screen').toBe(1);
});
test('PER-64: on a phone a swipe goes to the next photo', async ({ page }) => {
  test.skip(!isPhone(page), 'phones swipe; desktop has arrows');
  await blankTiles(page); await open(page);
  const n = await openGallery(page);
  const box = await page.locator('#lbTrack').boundingBox(), y = box.y + box.height / 3;
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await touch('touchStart', box.width * 0.8);
  for (let k = 1; k <= 8; k++) { await touch('touchMove', box.width * (0.8 - k * 0.075)); await page.waitForTimeout(16); }
  await touch('touchEnd'); await page.waitForTimeout(1200);
  expect(await count(page)).toBe(`2 / ${n}`);
  await expect(page.locator('#lbStrip button').nth(1)).toHaveAttribute('aria-current', 'true');
  expect(await peeking(page), 'only the open photo is on screen').toBe(1);
});
