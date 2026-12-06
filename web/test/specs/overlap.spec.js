// Map marks never touch: photo pins, day numbers, the live dot and its label, the place names (PER-65), at zoom 7 to 12 (look E), and the
// floating controls (clock, map credit, buttons) never cover each other.
const { test } = require('@playwright/test');
const { open, blankTiles, overlaps, expect } = require('../helpers');
const MARKS = [['.pinw .pin', 'photo pin '], ['.stopn:not(.dc) b', 'day '], ['.tmw:not(.dc) .tm-lab', 'live label '], ['.tmw:not(.dc) .tm-dot', 'live dot '], ['.nlab span:not(.dc):not(.later)', 'place name ']];

test('map marks never overlap (look E, zoom 7-12)', async ({ page }) => {
  await blankTiles(page); await open(page, { look: 'E' });
  const found = [];
  for (const z of [7, 8, 9, 10, 11, 12]) {
    await page.evaluate(z => { const P = [...document.querySelectorAll('.stopn')].map(e => { const r = e.getBoundingClientRect(); return Mini._map.containerPointToLatLng(L.point(r.x + r.width / 2, r.y + r.height / 2)); });
      Mini._map.setView(L.latLngBounds(P).getCenter(), z, { animate: false }); }, z);
    await page.waitForTimeout(1000);
    (await overlaps(page, MARKS)).forEach(h => found.push(`zoom ${z}: ${h}`));
  }
  expect(found).toEqual([]);
});
test('floating controls never overlap', async ({ page }) => {
  await blankTiles(page); await open(page, { look: 'E' });
  expect(await overlaps(page, [['#ourtime:not([hidden])', 'clock '], ['.leaflet-control-attribution', 'map credit '], ['#ctl', 'map buttons '], ['#acc', 'account '], ['#scrub', 'time bar ']])).toEqual([]);
});
