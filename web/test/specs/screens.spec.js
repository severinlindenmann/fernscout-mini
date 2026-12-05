// Every main screen, look E (the only look): no page error or failed request, no sideways scroll, no "undefined"
// and friends, every control named. Phone tap targets: under 24 px fails (WCAG 2.2 AA 2.5.8); 24-44 px (Apple's 44 pt)
// is written to test-results/tap-targets.txt as a note for design work, not a failure.
const { test } = require('@playwright/test');
const { open, watch, blankTiles, isPhone, expect } = require('../helpers');

async function audit(page) {
  return page.evaluate(() => {
    const vis = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && +s.opacity > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; };
    const name = el => el.id ? '#' + el.id : el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/)[0] : '');
    const o = { hscroll: document.documentElement.scrollWidth > innerWidth + 1, small: [], tiny: [], noName: [], bad: [] };
    for (const el of document.querySelectorAll('button,a[href],[role=button],input,select')) {
      if (!vis(el) || el.closest('.leaflet-control-attribution,#draftbar')) continue; const r = el.getBoundingClientRect();
      if (innerWidth < 900 && (r.width < 43.5 || r.height < 43.5)) o[(r.width < 23.5 || r.height < 23.5) ? 'tiny' : 'small'].push(`${name(el)} ${Math.round(r.width)}x${Math.round(r.height)}`);
      if (!(el.getAttribute('aria-label') || el.textContent || el.title || el.value || el.placeholder || '').trim() && !el.closest('.leaflet-container')) o.noName.push(name(el));
    }
    const txt = document.body.innerText;
    for (const b of ['undefined', 'NaN', 'null', '[object Object]', 'Invalid Date']) if (new RegExp('(^|\\W)' + b.replace(/[[\]]/g, '\\$&') + '(\\W|$)').test(txt)) o.bad.push(b);
    return o;
  });
}
for (const look of [''] /* look E is the only look (FERN-36); '' = the plain address */) {
  test(`screens are clean, look E`, async ({ page }) => {
    const errs = watch(page); await blankTiles(page); await open(page, { look });
    const seen = {};
    const check = async tag => { const a = await audit(page); seen[tag] = a; };
    await check('home');
    const tabs = page.locator('#tabs button:visible'); for (let i = 0; i < await tabs.count(); i++) { await tabs.nth(i).click(); await page.waitForTimeout(900); await check('tab ' + (i + 1)); }
    await page.locator('#title').first().click(); await page.waitForTimeout(1200); await check('trips');
    if (await page.locator('#allGo').count()) { await page.locator('#allGo').click(); await page.waitForTimeout(2000); await check('alle reisen'); }
    const report = Object.entries(seen).flatMap(([k, a]) => [...(a.hscroll ? [`${k}: sideways scroll`] : []), ...a.bad.map(b => `${k}: shows "${b}"`), ...a.noName.map(n => `${k}: control without a name ${n}`), ...(isPhone(page) ? a.tiny.map(s => `${k}: tap target under 24 px ${s}`) : [])]);
    if (isPhone(page)) require('fs').appendFileSync(require('path').join(__dirname, '../test-results/tap-targets.txt'), [...new Set(Object.values(seen).flatMap(a => a.small))].map(x => `look E: ${x} (under 44 px)\n`).join(''));
    expect(errs, 'page errors and failed requests').toEqual([]);
    expect([...new Set(report)], 'screen problems').toEqual([]);
  });
}
