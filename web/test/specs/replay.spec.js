// The replay (look E): real clicks keep the right state, the camera moves smoothly, it starts where the line
// starts, both day counts agree, the phone sheet makes room, and photos are ready when their card shows.
const { test } = require('@playwright/test');
const { open, blankTiles, isPhone, startReplay, visible, expect } = require('../helpers');
const replaying = page => page.evaluate(() => document.body.classList.contains('replaying'));

test('controls keep the replay in the right state (real clicks)', async ({ page }) => {
  await blankTiles(page); await open(page, { look: 'E' });
  await startReplay(page); await page.waitForTimeout(1500);
  expect(await replaying(page), 'playing after play').toBe(true);
  const speed = page.locator(visible('.rspd')).first();
  await speed.click(); await speed.click(); await page.waitForTimeout(400);
  expect(await replaying(page), 'still playing after two speed clicks').toBe(true);
  await expect(speed).toHaveText('4×');
  if (isPhone(page)) {
    const top = await page.evaluate(() => document.querySelector('#panel').getBoundingClientRect().top);
    expect(top, 'phone sheet out of the way during the replay').toBeGreaterThanOrEqual(page.viewportSize().height);
    await page.locator('#rdPause').click();
  } else await page.locator('#sdPlay').click();
  await page.waitForTimeout(400);
  expect(await replaying(page), 'paused after pause').toBe(false);
  const counts = await page.evaluate(() => { const nums = s => { const e = [...document.querySelectorAll(s)].find(x => x.offsetParent); const m = e && e.textContent.match(/(\d+)\s*(?:von|of|\/)\s*(\d+)/); return m ? m[1] + '/' + m[2] : null; };
    return { card: nums('#rcard .rc:last-child small'), bar: nums('#rdNo') || nums('#sdNo') }; });
  if (counts.bar) expect(counts.bar, 'card and bar show the same day count').toBe(counts.card);
});

test('camera moves smoothly and starts at the start of the line', async ({ page }) => {
  await blankTiles(page); await open(page, { look: 'E' });
  const lineStart = await page.evaluate(async () => { const t = await (await fetch('api/trips/unterwegs-test.json')).json(); return (t.track && t.track[0] && (t.track[0].pts || t.track[0].points) || [])[0] || null; });
  await page.evaluate(() => { window.__cam = []; const m = Mini._map; const tick = () => { const c = m.getCenter(); window.__cam.push({ lat: c.lat, lng: c.lng, z: m.getZoom(), t: performance.now() }); window.__camRaf = requestAnimationFrame(tick); }; tick(); });
  await startReplay(page); await page.waitForTimeout(400);
  const head = await page.evaluate(ls => { const h = [...document.querySelectorAll('.leaflet-marker-icon.head')].find(e => e.getBoundingClientRect().width > 0); const r = h && h.getBoundingClientRect(); if (!r || !ls) return null; const p = Mini._map.latLngToContainerPoint(ls); return Math.round(Math.hypot(r.x + r.width / 2 - p.x, r.y + r.height / 2 - p.y)); }, lineStart);
  await page.waitForTimeout(9000);
  /* PER-49: each frame's move in screen pixels: both centres projected at the later frame's zoom. World pixels of two
     frames with a slightly different zoom (a zoom flight near its end) differ by 175 px at zoom 11 for 0.001 zoom steps,
     which read as camera jumps that were not there */
  const cam = await page.evaluate(() => { cancelAnimationFrame(window.__camRaf); const m = Mini._map; return window.__cam.map((c, i, a) => { const b = a[i + 1] || c, p = m.project([c.lat, c.lng], b.z), q = m.project([b.lat, b.lng], b.z); return { z: c.z, d: p.distanceTo(q) }; }); });
  let vmax = 0, flips = 0, dir = 0, path = 0;
  for (let i = 1; i < cam.length; i++) { const a = cam[i - 1], b = cam[i]; { const d = a.d; vmax = Math.max(vmax, d); path += d; } const d = Math.sign(Math.round((b.z - a.z) * 1000)); if (d && dir && d !== dir) flips++; if (d) dir = d; }
  const zSpan = Math.max(...cam.map(c => c.z)) - Math.min(...cam.map(c => c.z));
  /* FERN-43: with a frozen clock Leaflet never animated and this check passed with a still camera */
  expect(zSpan > 0.5 || path > 200, `camera really moves during the replay (zoom span ${zSpan.toFixed(2)}, pan ${Math.round(path)} px)`).toBe(true);
  if (head !== null) expect(head, 'replay head starts within 60 px of the start of the line').toBeLessThan(60);
  expect(Math.round(vmax), 'largest camera move in one frame (px)').toBeLessThan(90);
  expect(flips, 'zoom in-out changes of direction').toBeLessThanOrEqual(2);
});

test('photos are ready when their card shows (slow connection)', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'needs Chromium network throttling');
  await open(page, { look: 'E' });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 300, downloadThroughput: 190000, uploadThroughput: 90000 });
  await page.evaluate(() => { window.__img = []; const seen = new WeakSet(); new MutationObserver(() => document.querySelectorAll('#rcard img').forEach(i => { if (seen.has(i)) return; seen.add(i); const t0 = performance.now(), rec = { ms: null }; window.__img.push(rec); const ok = () => { rec.ms = Math.round(performance.now() - t0); }; if (i.complete && i.naturalWidth) ok(); else i.addEventListener('load', ok, { once: true }); })).observe(document.body, { childList: true, subtree: true }); });
  await startReplay(page); await page.waitForTimeout(12000);
  const ms = await page.evaluate(() => window.__img.map(r => r.ms));
  expect(ms.length, 'cards with photos seen').toBeGreaterThan(1);
  expect(Math.max(...ms.map(x => x === null ? 99999 : x)), 'slowest photo after its card showed (ms)').toBeLessThan(150);
});
