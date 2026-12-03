// Builds the test data for the checks: the repo's example content plus a running 6-day trip "Unterwegs (Test)"
// (27 Nov - 2 Dec 2026, dense GPS track, live GPS on 2 Dec). Uses only example/ dummy photos.
// The dates are fixed so pictures stay comparable; the checks freeze the browser clock at TODAY (helpers.js).
// usage: node fixture.js <data-dir>   (writes <data-dir>/content)
const fs = require('fs'), path = require('path');
const out = path.resolve(process.argv[2] || 'test-results/data'), C = path.join(out, 'content');
const EX = path.resolve(__dirname, '../../example/content');
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
fs.cpSync(EX, C, { recursive: true });
const cfg = JSON.parse(fs.readFileSync(path.join(C, 'config.json'), 'utf8')); cfg.live = { enabled: true, delayHours: 6, precision: 'exact' };
fs.writeFileSync(path.join(C, 'config.json'), JSON.stringify(cfg, null, 1));

let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const km = (a, b) => { const la = (a[0] + b[0]) / 2 * Math.PI / 180; return 6371 * Math.hypot((b[0] - a[0]) * Math.PI / 180, (b[1] - a[1]) * Math.PI / 180 * Math.cos(la)); };
const dense = (w, step = 0.5, j = 0.00018) => { const o = [w[0]]; for (let i = 1; i < w.length; i++) { const a = w[i - 1], b = w[i], n = Math.max(1, Math.floor(km(a, b) / step)); for (let k = 1; k <= n; k++) { const f = k / n; o.push([+(a[0] + (b[0] - a[0]) * f + (rnd() - .5) * 2 * j).toFixed(5), +(a[1] + (b[1] - a[1]) * f + (rnd() - .5) * 2 * j).toFixed(5)]); } } return o; };
const TODAY = '2026-12-02';
const day = n => { const d = new Date(TODAY + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const BE = [46.948, 7.439], TH = [46.757, 7.63], IL = [46.686, 7.858], GW = [46.624, 8.034], BZ = [46.754, 8.036], LU = [47.05, 8.309];
const M = '/media/beispielreise-2026/';
const days = [
  ['Ankunft', 'Bern', BE, ['tag-1-ankunft/cover.jpg'], 'train', [[47.547, 7.589], [47.484, 7.734], [47.352, 7.907], [47.215, 7.786], [47.058, 7.628], BE]],
  ['Der Aare entlang', 'Thun', TH, ['tag-2-am-see/p0.jpg'], 'bike', [BE, [46.931, 7.487], [46.897, 7.545], [46.874, 7.556], [46.818, 7.583], [46.795, 7.578], TH]],
  ['Am Thunersee', 'Interlaken', IL, ['tag-2-am-see/p1.jpg', 'tag-2-am-see/p2.jpg'], 'bus', [TH, [46.735, 7.662], [46.711, 7.7], [46.697, 7.738], [46.697, 7.768], [46.682, 7.815], IL]],
  ['Hinauf nach Grindelwald', 'Grindelwald', GW, ['tag-3-heimreise/p0.jpg'], 'train', [IL, [46.665, 7.868], [46.633, 7.901], [46.638, 7.95], [46.637, 7.978], GW]],
  ['Am Brienzersee', 'Brienz', BZ, ['tag-3-heimreise/p1.jpg'], 'car', [GW, [46.637, 7.978], [46.633, 7.901], [46.665, 7.868], IL, [46.717, 7.932], [46.746, 7.992], BZ]],
  ['Über den Brünig', 'Luzern', LU, ['tag-2-am-see/p0.jpg', 'tag-3-heimreise/p0.jpg'], 'car', [BZ, [46.749, 8.096], [46.786, 8.16], [46.896, 8.245], [46.985, 8.309], LU]],
];
const T = path.join(C, 'trips/unterwegs-test'); fs.mkdirSync(path.join(T, 'entries'), { recursive: true });
days.forEach(([title, place, ll, media, mode], i) => {
  const d = day(i - 5);
  fs.writeFileSync(path.join(T, 'entries', `${d}-tag-${i + 1}.json`), JSON.stringify({ title, date: d, time: '10:00', timezone: 'Europe/Zurich', location: place, country: 'Schweiz', countryCode: 'CH',
    coordinates: { lat: ll[0], lng: ll[1] }, content: `Beispieltext für Tag ${i + 1}.`, media: media.map((m, k) => ({ src: M + m, type: 'image', caption: `Bild ${k + 1}` })),
    transportMode: mode, weather: { code: [1, 2, 3, 61, 2, 1][i], tempMax: [8, 9, 7, 3, 6, 7][i], tempMin: [1, 2, 0, -3, -1, 0][i], precipitation: 0, windMax: 8 },
    costs: [{ amount: [40, 35, 60, 80, 55, 45][i], currency: 'CHF', category: 'food' }], status: 'published', visibility: 'guest' }, null, 1));
});
fs.writeFileSync(path.join(T, 'track.json'), JSON.stringify({ segments: days.map((x, i) => ({ day: day(i - 5), mode: x[4], points: dense(x[5]) })) }));
fs.writeFileSync(path.join(T, 'trip.json'), JSON.stringify({ id: 'unterwegs-test', title: 'Unterwegs (Test)', tagline: 'Eine Woche Berner Oberland', intro: 'Test trip, nothing real.',
  dates: { from: day(-5), to: day(29) }, visibility: 'guest', people: [{ name: 'Anna Test', nickname: 'Anna' }, { name: 'Ben Test', nickname: 'Ben' }],
  costs: { budget: { total: 300, currency: 'CHF' } }, cover: M + 'tag-2-am-see/p1.jpg' }, null, 1));
// live GPS: Luzern towards Zug on 2 Dec 2026 00:00-12:00 UTC, every 6 minutes (the page shows it 6 h late)
const now = Math.floor(Date.parse(TODAY + 'T12:00:00Z') / 1000), pts = dense([LU, [47.1, 8.4], [47.166, 8.515]], 0.5).slice(0, 120);
const lines = pts.map((p, i) => JSON.stringify([now - 12 * 3600 + i * 360, p[0], p[1], 'car']));
const ym = TODAY.slice(0, 7); fs.mkdirSync(path.join(C, 'gps'), { recursive: true });
fs.appendFileSync(path.join(C, 'gps', `${ym}.jsonl`), lines.join('\n') + '\n');
console.log('test data in', out);
