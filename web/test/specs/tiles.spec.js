// PER-80: where Esri has no map tile it answers 200 with a grey 'Map data not yet available' picture (2521 bytes).
// The map leaves such a tile empty (the country shapes show through) and the service worker does not keep it.
// Here every second base tile is that picture; the others are empty PNGs. The service worker is off for this check:
// Playwright's page.route does not see its requests (the SW part is the size check in sw.js cacheFirst).
const { test } = require('@playwright/test');
const { open, watch, expect } = require('../helpers');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
const nodata = Buffer.alloc(2521, 0xff); /* same size as Esri's picture; the bytes do not matter */
const isNoData = u => { const m = u.match(/_Base\/MapServer\/tile\/(\d+)\/(\d+)\/(\d+)/); return !!m && (+m[2] + +m[3]) % 2 === 0; };

test.use({ serviceWorkers: 'block' });

test("Esri's 'no data' tiles stay empty, the real ones show", async ({ page }) => {
  const errs = watch(page);
  await page.route(/arcgisonline\.com/, r => r.fulfill({ status: 200, contentType: isNoData(r.request().url()) ? 'image/jpeg' : 'image/png',
    headers: { 'access-control-allow-origin': '*' }, body: isNoData(r.request().url()) ? nodata : png }));
  await open(page);
  await page.evaluate(() => { setTimeout(() => Mini._map.setView([19.43, -99.13], 6, { animate: false }), 0); });
  await page.waitForTimeout(1500);
  const r = await page.evaluate(() => {
    let base; Mini._map.eachLayer(l => { if (l._url && /_Base\//.test(l._url)) base = l; });
    const out = { empty: 0, shown: 0, wrong: [] };
    for (const t of Object.values(base._tiles)) {
      if (!t.el.classList.contains('leaflet-tile-loaded')) continue;
      const nd = (t.coords.x + t.coords.y) % 2 === 0, src = t.el.getAttribute('src') || '';
      if (nd) { out.empty++; if (src) out.wrong.push('no-data tile drawn ' + t.coords.z + '/' + t.coords.y + '/' + t.coords.x); }
      else { out.shown++; if (!src.startsWith('blob:')) out.wrong.push('real tile missing ' + t.coords.z + '/' + t.coords.y + '/' + t.coords.x); }
    }
    return out;
  });
  expect(r.wrong, 'tiles drawn as expected').toEqual([]);
  expect(r.empty, 'some no-data tiles on screen').toBeGreaterThan(2);
  expect(r.shown, 'some real tiles on screen').toBeGreaterThan(2);
  expect(errs).toEqual([]);
});
