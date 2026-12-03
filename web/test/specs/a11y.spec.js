// axe-core on the main screens: no serious or critical accessibility problem (WCAG 2 A/AA rules).
const { test } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { open, blankTiles, expect } = require('../helpers');
for (const look of [''] /* look E is the only look (FERN-36); '' = the plain address */) {
  test(`no serious accessibility problems, look E`, async ({ page }) => {
    await blankTiles(page); await open(page, { look });
    const scan = async () => (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).exclude('.leaflet-tile-pane').exclude('#draftbar').analyze()).violations.filter(v => ['serious', 'critical'].includes(v.impact));
    const all = [...await scan()];
    await page.locator('#title').first().click(); await page.waitForTimeout(1200); all.push(...await scan());
    expect(all.map(v => `${v.id}: ${v.help} (${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(', ')})`)).toEqual([]);
  });
}
