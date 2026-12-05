// PER-51: on small phones (320, 360 px) nothing is cut off sideways, in any language: no control or text runs past the
// screen edge or out of a parent that hides overflow. Rows below the fold count too (a list scrolls up and down only).
const { test } = require('@playwright/test');
const { open, blankTiles, isPhone, expect } = require('../helpers');

const cut = () => {
  const out = [], name = el => el.id ? '#' + el.id : el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/)[0] : '');
  const path = el => { const a = []; for (let e = el; e && e !== document.body && a.length < 3; e = e.parentElement) a.unshift(name(e)); return a.join(' > '); };
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('.leaflet-pane,.leaflet-control-container,svg') || (el.children.length && !/^(BUTTON|A|INPUT|SELECT|TEXTAREA|IMG|LABEL|H1|H2|H3|P)$/.test(el.tagName))) continue;
    const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue;
    let hid = false; for (let p = el; p; p = p.parentElement) { const s = getComputedStyle(p); if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) { hid = true; break; } } if (hid) continue;
    let bad = r.left < -1 || r.right > innerWidth + 1 ? 'past the screen edge' : '';
    for (let p = el.parentElement; p && !bad; p = p.parentElement) {
      const s = getComputedStyle(p); if (s.overflowX === 'visible') continue;
      if (/auto|scroll/.test(s.overflowX) && !/auto|scroll/.test(s.overflowY)) break; /* a sideways carousel: reachable by scrolling */
      const q = p.getBoundingClientRect(); if (r.left < q.left - 1 || r.right > q.right + 1) bad = 'cut by ' + name(p);
    }
    if (bad) out.push(`${path(el)} "${(el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 24)}": ${bad}`);
  }
  return out;
};
for (const lang of ['de', 'en', 'hu']) {
  test(`everything fits a small phone, ${lang}`, async ({ page }) => {
    test.skip(!isPhone(page), 'phone only');
    test.setTimeout(240000); await blankTiles(page);
    const seen = [];
    for (const w of [320, 360]) {
      await page.setViewportSize({ width: w, height: 780 }); await open(page, { lang });
      const check = async tag => (await page.evaluate(cut)).forEach(x => seen.push(`${w}px ${tag}: ${x}`));
      await check('home');
      await page.locator('#grab').click(); await page.waitForTimeout(700);
      const tabs = page.locator('#tabs button:visible'); for (let i = 1; i < await tabs.count(); i++) { await tabs.nth(i).click(); await page.waitForTimeout(800); await check('tab ' + (i + 1)); }
      await tabs.nth(0).click(); await page.waitForTimeout(800);
      await page.locator('.rowhead').first().click(); await page.waitForTimeout(1000); await check('day open');
    }
    expect([...new Set(seen)], 'cut off on a small phone').toEqual([]);
  });
}
