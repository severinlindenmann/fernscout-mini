// In English and Hungarian no German UI text may show (visible text and screen-reader names). Texts that come
// from the trip data (titles, places, captions) are allowed: they are content, not UI.
const { test } = require('@playwright/test');
const { open, blankTiles, expect } = require('../helpers');
const DE = /\b(Tag|Tage|Tagen|Reise|Reisen|Zurück|Öffnen|Länder|Besucht|Ausgewählt|Konto|Tempo|Std|hier|Karte|Wetter|Ausgaben|Kommentar\w*|Einstellungen|Fotos?|Ortszeit|Zuletzt|Tippe|heiter|bewölkt|bedeckt|Regen|Schnee|Nebel|Alle|Unsere|seit|Uhr|Heute|Gestern|Geplant|Unterwegs|Aufgang|Untergang|Pro|erwartet|Nochmals|Beenden|Schliessen|Später|Weiter)\b/;

for (const lang of ['en', 'hu']) {
  test(`no German UI text in ${lang}`, async ({ page }) => {
    await blankTiles(page); await open(page, { look: 'E', lang });
    const data = await page.evaluate(async () => { const out = new Set(); const add = s => s && out.add(String(s).trim());
      const idx = await (await fetch('api/index.json')).json().catch(() => ({ trips: [] }));
      for (const t of idx.trips || []) { add(t.title); try { const tr = await (await fetch(`api/trips/${t.id}.json`)).json(); add(tr.title); add(tr.tagline); (tr.entries || []).forEach(e => { add(e.title); add(e.location); add(e.content); (e.media || []).forEach(m => add(m.caption)); }); } catch (e) {} }
      return [...out]; });
    const strip = s => data.reduce((x, d) => d && d.length > 2 ? x.split(d).join(' ') : x, s);
    const found = new Set();
    const grab = async where => { const texts = await page.evaluate(() => { const vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && +s.opacity > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; };
        const o = []; const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n; while ((n = tw.nextNode())) { const t = n.textContent.trim(); if (t && n.parentElement && vis(n.parentElement) && !n.parentElement.closest('#draftbar,.leaflet-control-attribution')) o.push(t); }
        document.querySelectorAll('[aria-label]').forEach(e => { if (vis(e)) o.push(e.getAttribute('aria-label')); }); return o; });
      texts.forEach(t => { if (DE.test(strip(t))) found.add(`${where}: ${t}`); }); };
    await grab('home');
    const tabs = page.locator('#tabs button:visible'); for (let i = 0; i < await tabs.count(); i++) { await tabs.nth(i).click(); await page.waitForTimeout(900); await grab('tab ' + (i + 1)); }
    await page.locator('#tabs button:visible').first().click(); await page.waitForTimeout(600);
    await page.evaluate(() => document.querySelector('#replay').click()); await page.waitForTimeout(2500); await grab('replay');
    await page.reload(); await page.waitForTimeout(2500); /* leave the replay the plain way; the language stays saved */
    await page.locator('#title').first().click(); await page.waitForTimeout(1200); await grab('trips');
    if (await page.locator('#allGo').count()) { await page.locator('#allGo').click(); await page.waitForTimeout(2000); await grab('alle reisen'); }
    expect([...found], 'German text on an ' + lang + ' page').toEqual([]);
  });
}
