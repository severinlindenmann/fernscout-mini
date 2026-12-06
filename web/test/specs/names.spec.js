// PER-65: the names of the places we stayed show on the map, one per place, and the replay names each place when
// the head gets there (look E).
const { test } = require('@playwright/test');
const { open, blankTiles, startReplay, expect } = require('../helpers');
const names = page => page.evaluate(() => [...document.querySelectorAll('.nlab span')].map(e => ({ n: e.textContent, later: e.classList.contains('later'), dc: e.classList.contains('dc'), cur: e.classList.contains('cur') })));

test('one name per place, all reached when the trip shows', async ({ page }, info) => {
  await blankTiles(page); await open(page, { look: 'E' });
  const ns = await names(page);
  expect(ns.map(x => x.n)).toEqual(['Bern', 'Thun', 'Interlaken', 'Grindelwald', 'Brienz', 'Luzern']);
  expect(ns.filter(x => x.later), 'no name waits for the replay').toEqual([]);
  expect(ns.filter(x => x.cur).map(x => x.n), 'the current day is the last').toEqual(['Luzern']);
  expect(ns.filter(x => !x.dc).length, 'names show at the overview').toBeGreaterThan(0);
  await page.screenshot({ path: info.outputPath('names-overview.png') });
});

test('the replay names each place when it gets there', async ({ page }, info) => {
  await blankTiles(page); await open(page, { look: 'E' });
  await startReplay(page); await page.waitForTimeout(2600);
  const mid = await names(page);
  expect(mid.some(x => x.later), 'later places are not named yet').toBe(true);
  expect(mid.some(x => !x.later), 'places already reached are named').toBe(true);
  const firstLater = mid.findIndex(x => x.later);
  expect(mid.slice(firstLater).every(x => x.later), 'names appear in the order of the trip').toBe(true);
  await page.screenshot({ path: info.outputPath('names-replay.png') });
  await page.waitForFunction(() => !document.body.classList.contains('replaying'), null, { timeout: 30000 });
  await page.waitForTimeout(600);
  expect((await names(page)).filter(x => x.later), 'every place named after the replay').toEqual([]);
});
