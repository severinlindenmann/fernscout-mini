// Fixes from the owner's phone walkthrough (PER-68): each test is one thing he hit on his iPhone.
const { test } = require('@playwright/test');
const { open, blankTiles, expect } = require('../helpers');

test('PER-69: a tap on a day number on the map opens that day', async ({ page }) => {
  await blankTiles(page); await open(page);
  const num = page.locator('.stopn.tap:not(.dc)').first();
  await expect(num).toBeVisible();
  const n = await num.evaluate(el => [...document.querySelectorAll('.stopn')].indexOf(el));
  await num.click(); await page.waitForTimeout(1200);
  const open1 = await page.evaluate(() => { const r = document.querySelector('.row.open'); return r ? Number(r.dataset.i) : -1; });
  expect(open1, 'the day of the number is open in the sheet').toBe(n);
});

/* PER-70: the owner saw the browser's broken-image icon in the gallery. A failed photo now asks for a smaller copy,
   and when nothing comes a placeholder with words stands there instead. */
test.describe('PER-70 photos', () => {
test.use({ serviceWorkers: 'block' }); /* the page's service worker would fetch the photos past the test's routes */
async function openGallery(page) {
  await page.locator('.stopn.tap:not(.dc)').first().click(); await page.waitForTimeout(1200);
  await page.locator('.row.open button[data-k="0"]').first().click(); await page.waitForTimeout(900);
}
test('PER-70: a photo that fails once loads a smaller copy', async ({ page }) => {
  await blankTiles(page);
  let failed = 0;
  await page.route(/\/media\/.+\?.*w=(1280|2000)/, r => { failed++; return r.fulfill({ status: 503, body: 'busy' }); });
  await open(page); await openGallery(page);
  const im = page.locator('#lb .slide img').first();
  await expect.poll(() => im.evaluate(e => e.complete && e.naturalWidth > 0)).toBe(true);
  expect(failed, 'the big copy was asked for and failed').toBeGreaterThan(0);
  expect(await im.getAttribute('src')).toMatch(/w=640/);
});
test('PER-70: a photo that never loads shows a placeholder, not a broken image', async ({ page }) => {
  await blankTiles(page);
  await page.route(/\/media\/.+\.jpg\?/, r => r.fulfill({ status: 503, body: 'busy' }));
  await open(page); await openGallery(page);
  await expect(page.locator('#lb .slide .fi-gone').first()).toBeVisible();
  await expect(page.locator('#lb .slide .fi-gone').first()).toHaveAttribute('aria-label', 'Foto nicht verfügbar');
});
/* PER-77: on 6 Dec the app was offline for 90 s during a restart (502s). A photo that fails then comes back by itself. */
test('PER-77: a photo that fails during a short outage loads once the app is back', async ({ page }) => {
  await blankTiles(page);
  let down = true, failed = 0;
  await page.route(/\/media\/.+\.jpg\?/, r => down ? (failed++, r.fulfill({ status: 502, body: 'Bad Gateway' })) : r.continue());
  await open(page); await openGallery(page);
  await expect(page.locator('#lb .slide .fi-gone').first()).toBeVisible();
  expect(failed, 'photos were asked for and failed').toBeGreaterThan(0);
  down = false;
  const im = page.locator('#lb .slide img').first();
  await expect.poll(() => im.evaluate(e => e.complete && e.naturalWidth > 0 && !e.hidden), { timeout: 15000 }).toBe(true);
  await expect(page.locator('#lb .slide').first().locator('.fi-gone')).toHaveCount(0);
});
});

/* PER-71: Alle Reisen, the plan and the trips are one kind of row; a badge ('Zuletzt', 'Geplant') is never cut */
test('PER-71: trip list rows line up and badges are not cut', async ({ page }) => {
  await blankTiles(page); await open(page);
  await page.locator('#title').first().click(); await page.waitForTimeout(900);
  const r = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#tsb .allbtn, #tsb .trip')];
    const box = e => e.getBoundingClientRect();
    return {
      lefts: [...new Set(rows.map(e => Math.round(box(e).left)))], widths: [...new Set(rows.map(e => Math.round(box(e).width)))],
      tiles: [...new Set(rows.map(e => { const t = e.querySelector('img, .ph'); return t ? Math.round(box(t).left) : -1; }))],
      cut: [...document.querySelectorAll('#tsb .atag, #tsb .ptag')].filter(b => b.scrollWidth > b.clientWidth + 1 || box(b).right > box(b.closest('.trip')).right).map(b => b.textContent),
    };
  });
  expect(r.lefts, 'every row starts at the same x').toHaveLength(1);
  expect(r.widths, 'every row has the same width').toHaveLength(1);
  expect(r.tiles, 'every picture tile starts at the same x').toHaveLength(1);
  expect(r.cut, 'no badge is cut').toEqual([]);
});

/* PER-72: on the iPhone the keyboard hid the e-mail field. Chromium has no on-screen keyboard, so the test stands in a
   visual viewport the size of the screen above an iPhone keyboard (336 px) and checks the field is inside it. */
test('PER-72: the e-mail field stays visible above the keyboard', async ({ page }) => {
  test.skip(page.viewportSize().width >= 900, 'phones only');
  await page.addInitScript(() => {
    const vv = new EventTarget(); let h = innerHeight; Object.defineProperties(vv, { height: { get: () => h }, width: { get: () => innerWidth }, offsetTop: { value: 0 }, offsetLeft: { value: 0 }, scale: { value: 1 } });
    vv.setKb = px => { h = innerHeight - px; vv.dispatchEvent(new Event('resize')); };
    Object.defineProperty(window, 'visualViewport', { value: vv });
  });
  await blankTiles(page); await page.goto('/'); await page.waitForTimeout(2500);
  await page.locator('#aIn').click(); await page.waitForTimeout(500);
  await page.locator('#amail').focus(); await page.evaluate(() => visualViewport.setKb(336)); await page.waitForTimeout(400);
  const r = await page.evaluate(() => { const b = document.querySelector('#amail').getBoundingClientRect(); return { top: b.top, bottom: b.bottom, vh: visualViewport.height, kb: document.documentElement.classList.contains('kbopen') }; });
  expect(r.kb, 'the page knows the keyboard is open').toBe(true);
  expect(r.top, 'field top inside the visible part').toBeGreaterThanOrEqual(0);
  expect(r.bottom, 'field bottom above the keyboard').toBeLessThanOrEqual(r.vh);
  await page.locator('#amail').fill('test@example.ch'); /* typing keeps working */
  await page.evaluate(() => { document.activeElement.blur(); visualViewport.setKb(0); }); await page.waitForTimeout(300);
  expect(await page.evaluate(() => document.documentElement.classList.contains('kbopen')), 'back to normal after the keyboard').toBe(false);
});

/* PER-73: the 2027 plan says when we expect to be where, and marks where we are. The clock is set into the trip. */
test('PER-73: plan stops show their dates and the stop of today is marked', async ({ page }) => {
  await blankTiles(page); await open(page);
  await page.clock.setSystemTime(new Date('2027-03-05T10:00:00Z')); await page.reload(); await page.waitForTimeout(2500);
  await page.locator('#title').first().click(); await page.waitForTimeout(800);
  await page.locator('#tsb .trip[data-plan]').click(); await page.waitForTimeout(1500);
  await expect(page.locator('.planv .cd2 span')).toContainText('2027');
  const rows = await page.$$eval('.stops li', ls => ls.map(l => ({ c: l.className, t: l.innerText })));
  expect(rows[0].c, 'the first stop (1.–3. March) is over').toContain('past');
  expect(rows[0].t, 'a stop shows its dates').toMatch(/1\.\s*[–-]\s*3\./);
  expect(rows[1].c, 'the second stop (4.–6. March) is today').toContain('now');
  await expect(page.locator('.stops li.now .nowtag')).toHaveText('Jetzt hier');
});

/* PER-74: signed out on an iPhone with the browser bars (about 660 px tall) the live dot sat half under the sign-in panel */
for (const h of [844, 660, 560]) test(`PER-74: the live dot is fully above the sign-in panel (${h} px tall)`, async ({ page }) => {
  test.skip(page.viewportSize().width >= 900, 'phones only');
  await page.setViewportSize({ width: 390, height: h });
  await blankTiles(page); await page.goto('/'); await page.waitForTimeout(3000);
  const r = await page.evaluate(() => { const d = document.querySelector('.tmw .tm-dot').getBoundingClientRect(), l = document.querySelector('#landing .ln').getBoundingClientRect(); return { dot: d.bottom, top: d.top, panel: l.top }; });
  expect(r.top, 'dot below the top of the screen').toBeGreaterThanOrEqual(0);
  expect(r.dot + 24, 'dot with room for its pulse above the panel').toBeLessThanOrEqual(r.panel);
});
