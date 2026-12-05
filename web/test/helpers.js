// Shared steps for the checks: sign in as a reader, collect errors, geometry, and the replay controls.
const fs = require('fs'), path = require('path');
const { expect } = require('@playwright/test');
const LOG = path.join(__dirname, 'test-results/server.log');
const PORT = process.env.PORT || 8873, BASE = `http://127.0.0.1:${PORT}/`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* a fresh reader: approved with the sync token, sign-in mail read from the server log (MINI_SMTP_URL=log) */
async function signInLink(name = 'Test Reader') {
  const email = `t${Date.now() % 1e9}${Math.floor(Math.random() * 1e4)}@example.ch`;
  const H = { authorization: 'Bearer sync-test', 'content-type': 'application/json' };
  await fetch(BASE + 'api/readers/approve', { method: 'POST', headers: H, body: JSON.stringify({ email }) });
  await fetch(BASE + 'api/auth/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, email, lang: 'de' }) });
  for (let i = 0; i < 40; i++) {
    const part = fs.readFileSync(LOG, 'utf8').split('mail (dev, not sent) to ' + email + ':')[1];
    const m = part && part.match(/signin=([A-Za-z0-9._-]+)/); if (m) return m[1];
    await sleep(150);
  }
  throw new Error('no sign-in mail in the server log for ' + email);
}
/* open the app signed in; look E is the only look now (FERN-36), look '' = the plain address. lang: de/en/hu */
/* the test data is fixed on 2 Dec 2026 (fixture.js); the browser's clock starts there and keeps running.
   Not setFixedTime (FERN-43): Leaflet times its flyTo/pan/zoom with Date.now(), so a frozen clock keeps the replay
   camera still and the camera checks pass without anything moving. */
const NOW = new Date('2026-12-02T17:00:00Z');
async function open(page, { look = '', lang = 'de' } = {}) {
  await page.clock.setSystemTime(NOW);
  const q = look ? `?look=${look}` : '';
  await page.goto(BASE + (q ? q + '&' : '?') + 'signin=' + await signInLink());
  await settle(page);
  await page.evaluate(l => { for (const k of Object.keys(localStorage)) { try { const v = JSON.parse(localStorage.getItem(k)); if (v && 'lang' in v) { v.lang = l; v.howto = 1; /* PER-24: the first-visit steps card stays out of the checks */ localStorage.setItem(k, JSON.stringify(v)); } } catch (e) {} } }, lang);
  await page.goto(BASE + q); await settle(page); /* second load: no auto-replay after sign-in */
}
async function settle(page) { try { await page.waitForLoadState('networkidle', { timeout: 10000 }); } catch (e) {} await page.evaluate(() => document.fonts && document.fonts.ready); await page.waitForTimeout(1200); }
/* every page error and failed request (except the laptop-only api/preview, map tiles and the outside weather service) */
function watch(page) {
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('response', r => { if (r.status() >= 400 && !/api\/preview|arcgisonline|open-meteo/.test(r.url()) /* open-meteo: outside service, answers 429 when busy (FERN-38 moves it to the server) */) errs.push(`http ${r.status()} ${r.url().replace(/signin=[^&]+/, 'signin=…')}`); });
  return errs;
}
/* map tiles come from Esri; for stable pictures and no outside calls the checks draw empty tiles */
async function blankTiles(page) {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
  await page.route(/arcgisonline\.com/, r => r.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' } /* like Esri; the map asks for tiles with CORS */, body: png }));
}
const isPhone = page => page.viewportSize().width < 900;
async function startReplay(page) { if (isPhone(page)) await page.locator('#replay').click(); else await page.locator('#sdPlay').click(); }
const visible = sel => `${sel} >> visible=true`;
/* pairs of boxes that overlap by more than 2 px */
async function overlaps(page, selectors) {
  return page.evaluate(sels => {
    const boxes = [];
    for (const [sel, tag] of sels) document.querySelectorAll(sel).forEach((e, i) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e.closest('.leaflet-marker-icon') || e);
      if (r.width && r.height && +s.opacity > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight) boxes.push({ tag: tag + (i + 1), r, e }); });
    const hit = []; for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) { const a = boxes[i].r, c = boxes[j].r; if (boxes[i].e.contains(boxes[j].e) || boxes[j].e.contains(boxes[i].e)) continue; /* one inside the other: placed there on purpose */
      if (Math.min(a.right, c.right) - Math.max(a.left, c.left) > 2 && Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top) > 2) hit.push(boxes[i].tag + ' × ' + boxes[j].tag); }
    return hit;
  }, selectors);
}
module.exports = { NOW, BASE, sleep, open, settle, watch, blankTiles, isPhone, startReplay, visible, overlaps, expect };
