// The running trip (owner, FERN-36 q9): its GPS track shows up to the last diary day, never today's points.
// Fixture: GPS track every day 27 Nov - 2 Dec, today is 2 Dec; today's leg Brienz - Luzern goes over [46.896, 8.245].
const { test } = require('@playwright/test');
const { open, blankTiles, expect } = require('../helpers');

test('running trip: GPS track up to yesterday, today only a plain line', async ({ page }) => {
  await blankTiles(page); await open(page);
  const near = await page.evaluate(() => {
    const pts = []; Mini._map.eachLayer(l => { if (l instanceof L.Polyline && !(l instanceof L.Polygon)) l.getLatLngs().flat(2).forEach(p => pts.push([p.lat, p.lng])); });
    const d = q => Math.min(...pts.map(p => Math.hypot(p[0] - q[0], p[1] - q[1])));
    return { yesterday: d([46.717, 7.932]) /* GPS point of 1 Dec (Interlaken - Brienz) */, today: d([46.896, 8.245]) /* GPS point of 2 Dec */, luzern: d([47.05, 8.309]), n: pts.length };
  });
  expect(near.n, 'route drawn').toBeGreaterThan(50);
  expect(near.yesterday, "yesterday's GPS track is on the map").toBeLessThan(0.01);
  expect(near.today, "no GPS point of today on the map").toBeGreaterThan(0.03);
  expect(near.luzern, "the route still reaches today's stop").toBeLessThan(0.02);
});
