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

/* PER-71: Alle Reisen, the plan and the trips are the same card (background, corners, tile, text width); a badge ('Zuletzt', 'Geplant') is never cut */
test('PER-71: trip list rows line up and badges are not cut', async ({ page }) => {
  await blankTiles(page); await open(page);
  await page.locator('#title').first().click(); await page.waitForTimeout(900);
  const r = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#tsb .allbtn, #tsb .trip')];
    const box = e => e.getBoundingClientRect();
    return {
      lefts: [...new Set(rows.map(e => Math.round(box(e).left)))], widths: [...new Set(rows.map(e => Math.round(box(e).width)))],
      tiles: [...new Set(rows.map(e => { const t = e.querySelector('img, .ph'); return t ? Math.round(box(t).left) : -1; }))],
      bgs: [...new Set(rows.map(e => getComputedStyle(e).backgroundColor))], radii: [...new Set(rows.map(e => getComputedStyle(e).borderRadius))],
      tileW: [...new Set(rows.map(e => Math.round(box(e.querySelector('img, .ph')).width)))],
      textW: [...new Set(rows.map(e => Math.round(box(e.querySelector('.m, .allbtn > span')).width)))],
      titles: [...document.querySelectorAll('#tsb .trip b, #tsb .allbtn b')].filter(b => b.scrollHeight > b.clientHeight + 1 || b.scrollWidth > b.clientWidth + 1).map(b => b.textContent),
      cut: [...document.querySelectorAll('#tsb .atag, #tsb .ptag')].filter(b => b.scrollWidth > b.clientWidth + 1 || box(b).right > box(b.closest('.trip')).right).map(b => b.textContent),
    };
  });
  expect(r.lefts, 'every row starts at the same x').toHaveLength(1);
  expect(r.widths, 'every row has the same width').toHaveLength(1);
  expect(r.tiles, 'every picture tile starts at the same x').toHaveLength(1);
  expect(r.bgs, 'every row has the same card background').toHaveLength(1);
  expect(r.radii, 'every row has the same corners').toHaveLength(1);
  expect(r.tileW, 'every picture tile has the same size').toHaveLength(1);
  expect(r.textW, 'every text column is equally wide').toHaveLength(1);
  expect(r.titles, 'no title is cut').toEqual([]);
  expect(r.cut, 'no badge is cut').toEqual([]);
});

/* PER-72: on the iPhone the keyboard hid the e-mail field. Chromium has no on-screen keyboard, so the test stands in a
   visual viewport the size of the screen above an iPhone keyboard and checks the field and the send button are inside
   it. iOS also scrolls the page under the keyboard (offsetTop > 0, what the owner saw): that case is checked too, and on
   a small phone (iPhone SE). */
test('PER-72: the e-mail field and the send button stay visible above the keyboard', async ({ page }) => {
  test.skip(page.viewportSize().width >= 900, 'phones only');
  await page.addInitScript(() => {
    const vv = new EventTarget(); let h = innerHeight, top = 0; Object.defineProperties(vv, { height: { get: () => h }, width: { get: () => innerWidth }, offsetTop: { get: () => top }, offsetLeft: { value: 0 }, scale: { value: 1 } });
    vv.setKb = (px, off = 0) => { h = innerHeight - px; top = off; vv.dispatchEvent(new Event('resize')); vv.dispatchEvent(new Event('scroll')); };
    Object.defineProperty(window, 'visualViewport', { value: vv });
  });
  await blankTiles(page); await page.goto('/'); await page.waitForTimeout(2500);
  await page.locator('#aIn').click(); await page.waitForTimeout(500);
  const seen = () => page.evaluate(() => { const vv = visualViewport, inside = el => { const b = el.getBoundingClientRect(); return b.top >= vv.offsetTop - 0.5 && b.bottom <= vv.offsetTop + vv.height + 0.5; };
    return { kb: document.documentElement.classList.contains('kbopen'), field: inside(document.querySelector('#amail')), send: inside(document.querySelector('#af4 button[type=submit]')) }; });
  /* [screen width, height, keyboard with its bar, how far iOS scrolled the page] */
  for (const [w, hgt, kb, off] of [[390, 844, 336, 0], [390, 844, 336, 260], [375, 667, 300, 200]]) {
    await page.setViewportSize({ width: w, height: hgt }); await page.waitForTimeout(300);
    await page.locator('#amail').focus(); await page.evaluate(([k, o]) => visualViewport.setKb(k, o), [kb, off]); await page.waitForTimeout(400);
    expect(await seen(), `${w}x${hgt}, keyboard ${kb}px, page scrolled ${off}px: field and send button visible`).toEqual({ kb: true, field: true, send: true });
    if (off === 260) await page.screenshot({ path: test.info().outputPath('per72-keyboard.png') });
    await page.evaluate(() => { document.activeElement.blur(); visualViewport.setKb(0); }); await page.waitForTimeout(300);
  }
  await page.locator('#amail').focus(); await page.evaluate(() => visualViewport.setKb(336, 260)); await page.waitForTimeout(400);
  await page.locator('#amail').fill('test@example.ch'); /* typing keeps working */
  expect(await page.locator('#amail').inputValue()).toBe('test@example.ch');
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

/* PER-74: signed out on an iPhone with the browser bars (about 654 px tall, Brave) the live dot sat half under the sign-in
   panel; the dot and its place line ('Zuletzt bei Luzern · vor 4 Tagen') both stay fully on the free map above it */
for (const [w, h] of [[390, 844], [393, 654], [375, 667], [360, 600], [375, 560], [375, 500]]) test(`PER-74: the live dot and its line are fully above the sign-in panel (${w}x${h})`, async ({ page }) => {
  test.skip(page.viewportSize().width >= 900, 'phones only');
  await page.setViewportSize({ width: w, height: h });
  await blankTiles(page); await page.goto('/'); await page.waitForTimeout(3000);
  const r = await page.evaluate(() => { const b = s => document.querySelector(s).getBoundingClientRect(), d = b('.livepub .tm-dot'), t = b('.tlab.lplab'), l = b('#landing .ln');
    return { top: Math.min(d.top, t.top), bottom: Math.max(d.bottom + 12, t.bottom), left: Math.min(d.left, t.left), right: Math.max(d.right, t.right), panel: l.top, w: innerWidth }; });
  expect(r.top, 'dot and line below the top of the screen').toBeGreaterThanOrEqual(0);
  expect(r.bottom, 'dot (with its pulse) and line above the panel').toBeLessThanOrEqual(r.panel);
  expect(r.left, 'line not cut on the left').toBeGreaterThanOrEqual(0);
  expect(r.right, 'line not cut on the right').toBeLessThanOrEqual(r.w);
});

/* PER-75 (walkthrough, owner approved): a trip's place names leave with the trip; an open day names its place once;
   the plan's names do not overlap */
test('PER-75: place names leave with the trip and are never doubled or overlapping', async ({ page }) => {
  await blankTiles(page); await open(page);
  await page.locator('.stopn.tap:not(.dc)').first().click(); await page.waitForTimeout(1500);
  const twin = await page.evaluate(() => { const d = document.querySelector('.dlab'); return d ? [...document.querySelectorAll('.nlab span.cur')].filter(e => !e.classList.contains('dc') && getComputedStyle(e).opacity !== '0' && e.textContent === d.textContent).length : -1; });
  expect(twin, 'the open day\'s place shows once').toBe(0);
  await page.locator('#dBack').click(); await page.waitForTimeout(500);
  await page.locator('#title').first().click(); await page.waitForTimeout(800);
  await page.locator('#tsb .trip[data-plan]').click(); await page.waitForTimeout(2000);
  expect(await page.locator('.nlab').count(), 'no trip place names on the plan').toBe(0);
  const hits = await page.evaluate(() => { const r = [...document.querySelectorAll('.plab span:not(.dc)')].map(e => e.getBoundingClientRect()).filter(b => b.width);
    let n = 0; for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) { const a = r[i], b = r[j]; if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2) n++; } return n; });
  expect(hits, 'no two plan names overlap').toBe(0);
});
