/* fernscout-mini mockup kit: shared data loading, map, snake, privacy simulation.
   Every concept page uses this so they all show the same real data. */
(function () {
  const M = (window.Mini = {});

  /* ---------- data ---------- */
  const cache = {};
  M.index = () => cache.idx || (cache.idx = fetch(rel('data/index.json')).then(r => r.json()));
  M.trip = id => cache[id] || (cache[id] = fetch(rel(`data/trips/${id}.json`)).then(r => r.json()));
  M.plan = () => cache.plan || (cache.plan = fetch(rel('data/plan-2027.json')).then(r => r.json()));
  /* thumbnails: img-160 (pins, tiny), img-480 (strip, grid); full img/ only in the lightbox */
  M.img = (src, w) => rel(w ? String(src).replace(/^img\//, 'img-' + w + '/') : src);
  M.srcset = src => `${M.img(src, 160)} 160w, ${M.img(src, 480)} 480w`;
  function rel(p) { return (window.MINI_ROOT || '../') + p; }
  M.rel = rel;

  /* the "live" demo: we pretend this trip is happening now and the last day is today */
  M.LIVE_TRIP = 'thailand-2025';

  /* ---------- formatting ---------- */
  M.fmtDate = (d, opts = { day: 'numeric', month: 'short' }) =>
    new Date(d + 'T12:00:00').toLocaleDateString('de-CH', opts);
  M.fmtRange = (a, b) => `${M.fmtDate(a)} – ${M.fmtDate(b, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  M.chf = n => 'CHF ' + Math.round(n).toLocaleString('de-CH');
  M.dayCost = e => (e.costs || []).reduce((s, c) => s + (c.amount || 0), 0);
  M.flag = cc => cc ? String.fromCodePoint(...[...cc.toUpperCase()].map(c => 0x1f1a5 + c.charCodeAt(0))) : '';
  M.nights = t => Math.round((new Date(t.to) - new Date(t.from)) / 864e5) + 1;

  /* transport modes: label, glyph, colour (snake segments), dashed? */
  M.MODES = {
    flight: { de: 'Flug', g: '✈', c: '#d13b2e', dash: '6 6' },
    plane: { de: 'Flug', g: '✈', c: '#d13b2e', dash: '6 6' },
    car: { de: 'Auto', g: '🚗', c: '#d13b2e' },
    taxi: { de: 'Taxi', g: '🚕', c: '#d13b2e' },
    bus: { de: 'Bus', g: '🚌', c: '#d13b2e' },
    train: { de: 'Zug', g: '🚆', c: '#d13b2e', dash: '1 5' },
    boat: { de: 'Boot', g: '⛴', c: '#2e6fd1', dash: '2 6' },
    ferry: { de: 'Fähre', g: '⛴', c: '#2e6fd1', dash: '2 6' },
    walk: { de: 'zu Fuss', g: '🚶', c: '#d13b2e', dash: '1 4' },
    on_foot: { de: 'zu Fuss', g: '🚶', c: '#d13b2e', dash: '1 4' },
    bike: { de: 'Velo', g: '🚲', c: '#d13b2e' },
    motorbike: { de: 'Töff', g: '🛵', c: '#d13b2e' },
  };
  M.mode = m => M.MODES[m] || { de: m || 'unterwegs', g: '•', c: '#d13b2e' };

  /* open-meteo WMO weather codes */
  M.weather = w => {
    if (!w) return null;
    const c = w.code;
    const [g, de] = c === 0 ? ['☀️', 'klar'] : c <= 2 ? ['🌤', 'heiter'] : c === 3 ? ['☁️', 'bedeckt'] :
      c <= 48 ? ['🌫', 'Nebel'] : c <= 57 ? ['🌦', 'Niesel'] : c <= 67 ? ['🌧', 'Regen'] :
      c <= 77 ? ['🌨', 'Schnee'] : c <= 82 ? ['🌧', 'Schauer'] : ['⛈', 'Gewitter'];
    return { g, de, max: Math.round(w.tempMax), min: Math.round(w.tempMin), rain: w.precipitation };
  };

  /* ---------- map (severin.io style: Leaflet + Natural Earth, no tiles) ---------- */
  M.palette = dark => dark
    ? { sea: '#0b0d10', land: '#1a1d24', line: '#2c313a', accent: '#ff6b5a', visited: 'rgba(255,107,90,.22)', bg: '#0f1115', text: '#e9ecf1' }
    : { sea: '#eef2f6', land: '#ffffff', line: '#d5dbe1', accent: '#d13b2e', visited: 'rgba(209,59,46,.14)', bg: '#ffffff', text: '#16181d' };

  let world;
  M.world = () => world || (world = fetch(M.rel('lib/countries-50m.json')).then(r => r.json())
    .then(t => topojson.feature(t, t.objects.countries)));

  /* ISO numeric → alpha2 for the countries we touch (enough for visited fills) */
  const N2A = { 764: 'TH', 348: 'HU', 620: 'PT', 752: 'SE', 724: 'ES', 250: 'FR', 276: 'DE', 380: 'IT', 756: 'CH', 826: 'GB', 300: 'GR', 376: 'IL', 56: 'BE', 246: 'FI', 40: 'AT', 704: 'VN', 116: 'KH', 418: 'LA', 458: 'MY', 702: 'SG', 360: 'ID', 392: 'JP', 410: 'KR', 156: 'CN', 604: 'PE', 152: 'CL', 32: 'AR', 68: 'BO', 218: 'EC', 170: 'CO', 484: 'MX', 840: 'US', 554: 'NZ', 36: 'AU', 608: 'PH', 524: 'NP', 356: 'IN', 144: 'LK', 496: 'MN' };

  /** Create a map in el. opts: {dark, visited:[cc], interactive, zoomControl} */
  M.map = async (el, opts = {}) => {
    const p = M.palette(opts.dark);
    el.style.background = p.sea;
    const map = L.map(el, {
      zoomSnap: 0.25, minZoom: 1, maxZoom: 12, attributionControl: false,
      zoomControl: opts.zoomControl !== false, scrollWheelZoom: !!opts.scrollZoom,
      dragging: opts.interactive !== false, touchZoom: opts.interactive !== false,
      doubleClickZoom: opts.interactive !== false, renderer: L.canvas({ padding: 0.5 }),
      worldCopyJump: false,
    }).setView([30, 20], 2);
    const geo = await M.world();
    const visited = new Set(opts.visited || []);
    L.geoJSON(geo, {
      style: f => ({
        color: p.line, weight: 0.8, fillOpacity: 1,
        fillColor: visited.has(N2A[+f.id]) ? mix(p) : p.land,
      }),
      interactive: false,
    }).addTo(map);
    map._mini = { p };
    return map;
  };
  function mix(p) { return p.accent === '#d13b2e' ? '#f9e1df' : '#3a2423'; }

  /** Build the ordered route of a trip: track segments if present, else entry coordinates.
      Returns [{pts:[[lat,lng]...], mode, day}] */
  M.route = trip => {
    if (trip.track && trip.track.length) {
      return trip.track.filter(s => s.pts.length > 1).map(s => ({ pts: s.pts, mode: s.mode || 'car', day: s.day }));
    }
    const stops = trip.entries.filter(e => e.ll);
    const segs = [];
    for (let i = 1; i < stops.length; i++) {
      const a = stops[i - 1].ll, b = stops[i].ll;
      if (Math.abs(a[0] - b[0]) < 1e-4 && Math.abs(a[1] - b[1]) < 1e-4) continue;
      const mode = (stops[i].transport && stops[i].transport.mode) || guessMode(a, b);
      segs.push({ pts: isFlight(mode) ? arc(a, b) : [a, b], mode, day: stops[i].date });
    }
    return segs;
  };
  const isFlight = m => m === 'flight' || m === 'plane';
  function guessMode(a, b) { return dist(a, b) > 600 ? 'flight' : 'car'; }
  function dist(a, b) {
    const R = 6371, r = Math.PI / 180, dl = (b[0] - a[0]) * r, dn = (b[1] - a[1]) * r;
    const h = Math.sin(dl / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dn / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(h));
  }
  M.dist = dist;
  function arc(a, b, bend = 0.18, n = 40) {
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, dx = b[1] - a[1], dy = b[0] - a[0];
    const cx = mx + dx * bend, cy = my - dy * bend;
    const out = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n, u = 1 - t;
      out.push([u * u * a[0] + 2 * u * t * cx + t * t * b[0], u * u * a[1] + 2 * u * t * cy + t * t * b[1]]);
    }
    return out;
  }
  M.arc = arc;
  M.km = segs => Math.round(segs.reduce((s, g) => s + g.pts.reduce((k, p, i) => i ? k + dist(g.pts[i - 1], p) : 0, 0), 0));

  /**
   * The snake: draws the route progressively, like a snake following the travellers.
   * snake.setProgress(0..1) or snake.play(ms). Head = pulsing dot with the transport glyph.
   */
  M.snake = (map, segs, opts = {}) => {
    const p = map._mini.p;
    const flat = [];
    segs.forEach((s, si) => s.pts.forEach((pt, i) => flat.push({ pt, si, first: i === 0 })));
    const total = flat.length;
    const lines = segs.map(s => L.polyline([], {
      color: opts.color || M.mode(s.mode).c || p.accent, weight: isFlight(s.mode) ? 2 : 3.2,
      opacity: 0.9, dashArray: M.mode(s.mode).dash, lineCap: 'round', lineJoin: 'round', interactive: false,
    }).addTo(map));
    const ghost = opts.ghost !== false ? segs.map(s => L.polyline(s.pts, {
      color: p.accent, weight: 1.5, opacity: 0.18, dashArray: '2 5', interactive: false,
    }).addTo(map)) : [];
    ghost.forEach(g => g.bringToBack());
    const head = L.marker(flat.length ? flat[0].pt : [0, 0], {
      icon: L.divIcon({ className: 'mini-head', html: '<span class="mini-pulse"></span><b></b>', iconSize: [30, 30], iconAnchor: [15, 15] }),
      interactive: false, zIndexOffset: 1000,
    });
    if (opts.head !== false && total) head.addTo(map);
    let raf, prog = 0;
    function set(x) {
      prog = Math.max(0, Math.min(1, x));
      const n = Math.max(1, Math.round(prog * total));
      const per = segs.map(() => []);
      for (let i = 0; i < n; i++) per[flat[i].si].push(flat[i].pt);
      lines.forEach((l, i) => l.setLatLngs(per[i]));
      const cur = flat[n - 1];
      if (cur) {
        head.setLatLng(cur.pt);
        const el = head.getElement();
        if (el) el.querySelector('b').textContent = M.mode(segs[cur.si].mode).g;
        if (opts.follow) map.panTo(cur.pt, { animate: false });
      }
      opts.onProgress && opts.onProgress(prog, cur && segs[cur.si]);
    }
    function play(ms = 6000, from = 0) {
      cancelAnimationFrame(raf);
      const t0 = performance.now();
      const step = t => {
        const x = from + (1 - from) * Math.min(1, (t - t0) / ms);
        set(easeInOut(x));
        if (x < 1) raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    }
    set(opts.start != null ? opts.start : 1);
    return { set, play, stop: () => cancelAnimationFrame(raf), get progress() { return prog; }, lines, head, segs };
  };
  const easeInOut = x => x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2;

  M.fit = (map, segs, pad = [30, 30]) => {
    const all = segs.flatMap(s => s.pts);
    if (all.length) map.fitBounds(L.latLngBounds(all), { padding: pad, maxZoom: 9 });
  };

  /** small stop dots for entries */
  M.stops = (map, entries, onClick) => {
    const p = map._mini.p;
    return entries.filter(e => e.ll).map(e => L.circleMarker(e.ll, {
      radius: 4.5, color: p.accent, weight: 2, fillColor: p.bg, fillOpacity: 1,
    }).addTo(map).on('click', () => onClick && onClick(e)));
  };

  /* ---------- privacy simulation (mockup only: localStorage, no server) ---------- */
  const K = 'fernscout-mini-demo';
  const st = () => JSON.parse(localStorage.getItem(K) || '{}');
  const save = s => localStorage.setItem(K, JSON.stringify(s));
  M.DEMO_GUEST_CODE = 'balaton';
  M.DEMO_PRIVATE_CODE = 'lavendel';
  M.guest = () => st().guest || null;               // {name, fp}
  M.isPrivate = () => !!st().priv;
  M.unlockGuest = (code, name) => {
    if (code.trim().toLowerCase() !== M.DEMO_GUEST_CODE) return false;
    const s = st(); s.guest = { name: name || 'Gast', fp: fingerprint(), since: Date.now() }; save(s); return true;
  };
  M.unlockPrivate = code => {
    if (code.trim().toLowerCase() !== M.DEMO_PRIVATE_CODE) return false;
    const s = st(); s.priv = true; save(s); return true;
  };
  M.lock = () => save({});
  M.comments = id => (st().comments || {})[id] || seedComments(id);
  M.addComment = (id, text) => {
    const s = st(); s.comments = s.comments || {};
    s.comments[id] = [...(s.comments[id] || seedComments(id)), { who: (s.guest || {}).name || 'Gast', text, at: Date.now() }];
    save(s);
  };
  function seedComments(id) {
    const h = [...id].reduce((a, c) => a + c.charCodeAt(0), 0);
    const pool = [
      { who: 'Mami', text: 'Wunderschön! Passt auf euch auf ❤️' },
      { who: 'Anikó', text: 'Nagyon szép! Hiányoztok 🥰' },
      { who: 'Lukas', text: 'Neid. Pures Neid. 😅' },
      { who: 'Grosi', text: 'Hesch dr Sunnecreme dabi?' },
      { who: 'Andreas', text: 'Das Essen sieht genial aus!' },
    ];
    return h % 3 === 0 ? [] : [pool[h % 5], pool[(h + 2) % 5]].slice(0, 1 + (h % 2)).map((c, i) => ({ ...c, at: Date.now() - (i + 1) * 36e5 * (h % 9 + 1) }));
  }
  function fingerprint() {
    const s = [navigator.userAgent, screen.width, screen.height, Intl.DateTimeFormat().resolvedOptions().timeZone, navigator.language].join('|');
    let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0;
    return 'fp-' + (h >>> 0).toString(36);
  }
  M.ago = t => {
    const m = Math.round((Date.now() - t) / 6e4);
    return m < 60 ? `vor ${m} Min.` : m < 1440 ? `vor ${Math.round(m / 60)} Std.` : `vor ${Math.round(m / 1440)} Tagen`;
  };

  /* demo private content: mark some photos/days as "private" so the extra password has something to show */
  M.isHidden = (item, idx) => item.vis === 'private' || (idx % 7 === 5);

  /* ---------- shared CSS injected once ---------- */
  const css = `
  .mini-head{position:relative}
  .mini-head b{position:absolute;inset:4px;display:grid;place-items:center;background:#fff;border:2px solid #d13b2e;border-radius:50%;font-size:12px;line-height:1;box-shadow:0 2px 6px rgba(0,0,0,.25)}
  .mini-pulse{position:absolute;inset:0;border-radius:50%;background:rgba(209,59,46,.35);animation:miniPulse 1.8s ease-out infinite}
  @keyframes miniPulse{0%{transform:scale(.5);opacity:1}100%{transform:scale(1.6);opacity:0}}
  .leaflet-container{font:inherit}
  .mini-demo-bar{position:fixed;left:50%;bottom:10px;transform:translateX(-50%);z-index:9999;background:#16181d;color:#fff;border-radius:999px;padding:6px 8px 6px 14px;font:12px/1.2 -apple-system,system-ui,sans-serif;display:flex;gap:8px;align-items:center;box-shadow:0 6px 24px rgba(0,0,0,.3);white-space:nowrap}
  .mini-demo-bar a,.mini-demo-bar button{color:#fff;background:#2b2f37;border:0;border-radius:999px;padding:5px 10px;font:inherit;cursor:pointer;text-decoration:none}
  .mini-demo-bar .dot{width:8px;height:8px;border-radius:50%;background:#3ccf6e;display:inline-block}`;
  const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s);

  /** floating "mockup" bar: back to overview + reset demo state */
  M.demoBar = (label) => {
    const b = document.createElement('div');
    b.className = 'mini-demo-bar';
    b.innerHTML = `<span class="dot"></span><span>Mockup · ${label}</span><a href="${rel('index.html')}">Übersicht</a><button>Zurücksetzen</button>`;
    b.querySelector('button').onclick = () => { M.lock(); location.reload(); };
    document.body.appendChild(b);
  };
})();

/* ================= r2 additions: override rough edges of the round-1 kit ================= */
(function () {
  const M = window.Mini;
  const N2A = { 764: 'TH', 348: 'HU', 620: 'PT', 752: 'SE', 724: 'ES', 250: 'FR', 276: 'DE', 380: 'IT', 756: 'CH', 826: 'GB', 300: 'GR', 376: 'IL', 56: 'BE', 246: 'FI', 40: 'AT', 704: 'VN', 156: 'CN', 158: 'TW', 604: 'PE', 392: 'JP', 484: 'MX', 188: 'CR' };
  const ACCENT = '#d13b2e';
  /* stand-in: CARTO light_all now answers with an API-key placeholder tile, so use OSM tiles, desaturated by CSS (real app: Protomaps/OpenFreeMap) */
  const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

  /* mode -> Lucide icon name */
  M.modeIcon = m => ({ flight: 'plane', plane: 'plane', car: 'car', taxi: 'car-taxi-front', bus: 'bus', train: 'train-front',
    boat: 'ship', ferry: 'ship', walk: 'footprints', on_foot: 'footprints', bike: 'bike', motorbike: 'bike' }[m] || 'navigation');
  M.wxIcon = c => c == null ? 'cloud' : c === 0 ? 'sun' : c <= 2 ? 'cloud-sun' : c === 3 ? 'cloud' : c <= 48 ? 'cloud-fog' :
    c <= 57 ? 'cloud-drizzle' : c <= 67 ? 'cloud-rain' : c <= 77 ? 'cloud-snow' : c <= 82 ? 'cloud-rain' : 'cloud-lightning';
  M.wxText = c => c == null ? '' : c === 0 ? 'klar' : c <= 2 ? 'heiter' : c === 3 ? 'bedeckt' : c <= 48 ? 'Nebel' :
    c <= 57 ? 'Niesel' : c <= 67 ? 'Regen' : c <= 77 ? 'Schnee' : c <= 82 ? 'Schauer' : 'Gewitter';

  /* ---------- r4: brand colours from CSS, fixed country geometry ---------- */
  const cssv = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const O = () => window.OPT || {};
  M.accent = () => cssv('--sv-accent') || ACCENT;
  const rgb = h => { h = h.replace('#', ''); if (h.length === 3) h = [...h].map(c => c + c).join(''); return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)); };
  const blend = (a, b, k) => { const x = rgb(a), y = rgb(b); return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, '0')).join(''); };

  /* CAUSE OF THE STRAY BANDS: Natural Earth rings of Russia (Chukotka), Fiji and Antarctica cross +-180 degrees.
     Their points jump from +180 to -180, so the canvas draws one filled polygon edge right across the whole
     world (a horizontal white band). Fix: unwrap every ring so its longitudes are continuous, draw it twice
     (as is and shifted by 360), and drop Antarctica (its ring also runs along the pole). */
  const unwrapRing = r => { let off = 0, prev = r[0][0]; return r.map(([x, y], i) => { if (i) { const d = x - prev; if (d > 180) off -= 360; else if (d < -180) off += 360; } prev = x; return [x + off, y]; }); };
  const shiftC = (c, d) => typeof c[0] === 'number' ? [c[0] + d, c[1]] : c.map(k => shiftC(k, d));
  const fixGeo = geo => {
    const feats = [];
    geo.features.forEach(f => {
      if (f.properties && f.properties.name === 'Antarctica' || +f.id === 10) return;
      const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates, out = [];
      polys.forEach(poly => {
        const rings = poly.map(unwrapRing), xs = rings[0].map(p => p[0]), lo = Math.min(...xs), hi = Math.max(...xs);
        out.push(rings);
        if (hi > 180) out.push(shiftC(rings, -360));
        if (lo < -180) out.push(shiftC(rings, 360));
      });
      feats.push({ ...f, geometry: { type: 'MultiPolygon', coordinates: out } });
    });
    return { type: 'FeatureCollection', features: feats };
  };
  let fixed;
  M.world = () => fixed || (fixed = fetch(M.rel('lib/countries-50m.json')).then(r => r.json())
    .then(t => fixGeo(topojson.feature(t, t.objects.countries))));

  /* ==================== MAP (r5): tiles, country layer, visited modes ====================
     Options read here: q02 (street map look), q10 (visited colours); the teaser/trip callers pass a visited mode. */
  const ESRI = k => `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_${k}/MapServer/tile/{z}/{y}/{x}`;
  const rgba = (h, a) => { const c = rgb(h); return `rgba(${c[0]},${c[1]},${c[2]},${a})`; };
  const isDark = () => document.documentElement.dataset.theme !== 'light';
  M.isDark = isDark;
  M.map = async (el, opts = {}) => {
    const map = L.map(el, {
      /* r7: smoother hands on phones: free pinch zoom, softer inertia, no bounce, larger tap tolerance */
      zoomSnap: 0, zoomDelta: 0.5, wheelPxPerZoomLevel: 90, bounceAtZoomLimits: false, inertia: true, inertiaDeceleration: 2200, inertiaMaxSpeed: 1800, easeLinearity: 0.22, tapTolerance: 18,
      minZoom: 1.5, maxZoom: 15, attributionControl: false, zoomControl: false,
      scrollWheelZoom: true, renderer: L.canvas({ padding: 0.5, tolerance: 8 }), worldCopyJump: false, zoomAnimation: true,
    }).setView([30, 20], 2);
    map.createPane('land').style.zIndex = 150;
    map.getPane('tilePane').style.zIndex = 250;
    map.createPane('labels').style.zIndex = 260; map.getPane('labels').style.pointerEvents = 'none';
    const tp = map.getPane('tilePane'), lp = map.getPane('labels');
    tp.style.opacity = 0; tp.style.transition = 'opacity .5s ease'; lp.style.opacity = 0; lp.style.transition = 'opacity .5s ease';
    /* q02: a = OSM through a CSS filter (as r4), d = same, calmer filter (CSS), b = no-labels base + separate latin label layer, c = no-labels base only */
    let baseL = null, labL = null;
    map.setBase = () => {
      [baseL, labL].forEach(l => l && l.remove());baseL = labL = null;
      const th = isDark() ? 'Dark_Gray' : 'Light_Gray';
      const common = { minZoom: 7, maxZoom: 15, maxNativeZoom: 16, detectRetina: false, noWrap: true, keepBuffer: 1, updateWhenIdle: true };
      baseL = L.tileLayer(ESRI(th + '_Base'), { ...common, opacity: 0.7, attribution: 'Esri' }).addTo(map);
      labL = L.tileLayer(ESRI(th + '_Reference'), { ...common, minZoom: 13, pane: 'labels' }).addTo(map);
    };
    map.setBase();
    L.control.attribution({ prefix: false, position: 'topright' }).addTo(map);
    const attr = el.querySelector('.leaflet-control-attribution');
    const fade = () => {
      const o = Math.max(0, Math.min(1, (map.getZoom() - 7.25) / 1.25));
      tp.style.opacity = o; lp.style.opacity = o; if (attr) attr.style.opacity = o;
    };
    map.on('zoom zoomend', fade); fade();
    const geo = await M.world();
    const landR = L.canvas({ pane: 'land', padding: 0.5 });
    const state = { cur: new Set(), all: new Set(), mode: null };
    /* visited modes: a = r4 fill (visA/visB), soft = accent-soft + 40% border (q10 B, q12 B), tint2 = 18%/6% no border (q10 C),
       outline2 = 1.5px accent outline at 60% (q10 D), softN = current soft + others surface-2 (q12 D), none */
    const q10 = () => ('soft');
    const style = f => {
      const land = cssv('--land'), acc = M.accent(), cc = N2A[+f.id], o = O(), dk = isDark();
      const isCur = state.cur.has(cc), isVis = isCur || state.all.has(cc), mode = state.mode || q10();
      const bd = cssv('--border'), out = (fill, color, weight) => ({ color, weight, fillOpacity: 1, fillColor: fill });
      if (mode === 'soft') return isCur ? out(blend(land, acc, dk ? 0.12 : 0.09), rgba(acc, 0.4), 1) : out(land, bd, 0.8);
      if (mode === 'softN') return isCur ? out(blend(land, acc, dk ? 0.12 : 0.09), rgba(acc, 0.4), 1) : isVis ? out(cssv('--surface2'), bd, 0.8) : out(land, bd, 0.8);
      if (mode === 'tint2') return out(isCur ? blend(land, acc, 0.18) : isVis ? blend(land, acc, 0.06) : land, bd, 0.8);
      if (mode === 'outline2') return isVis ? out(land, rgba(acc, 0.6), 1.5) : out(land, bd, 0.8);
      if (mode === 'none') return out(land, bd, 0.8);
      const k = o.vis === 'off' ? 0 : isCur ? +o.visA : isVis ? +o.visB : 0;
      return { color: isVis && o.vis === 'outline' ? acc : bd, weight: isVis && o.vis === 'outline' ? 1.2 : 0.8, fillOpacity: 1, fillColor: k ? blend(land, acc, k) : land };
    };
    const land = L.geoJSON(geo, { pane: 'land', renderer: landR, interactive: false, style }).addTo(map);
    /* second copy of the land, shifted by 360 degrees, so a route across the Pacific has land on both sides */
    let wrapL = null;
    map.setWrap = on => {
      if (on && !wrapL) {
        const wf = { type: 'FeatureCollection', features: geo.features.map(f => ({ ...f, geometry: { ...f.geometry, coordinates: shiftC(f.geometry.coordinates, 360) } })) };
        wrapL = L.geoJSON(wf, { pane: 'land', renderer: landR, interactive: false, style }).addTo(map);
      } else if (!on && wrapL) { wrapL.remove(); wrapL = null; }
    };
    map.setVisited = (cur, all, mode) => { state.cur = new Set(cur || []); state.all = new Set(all || cur || []); state.mode = mode || null; land.setStyle(style); if (wrapL) wrapL.setStyle(style); };
    map.restyle = () => { map.setBase(); land.setStyle(style); if (wrapL) wrapL.setStyle(style); };
    map._mini = { p: M.palette(false) };
    return map;
  };

  /* bounds of the trip region: stops near the median, so a flight from home does not zoom out */
  M.region = trip => {
    const pts = trip.entries.filter(e => e.ll).map(e => e.ll);
    if (!pts.length) return null;
    const med = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
    const c = [med(pts.map(p => p[0])), med(pts.map(p => p[1]))];
    let near = pts.filter(p => M.dist(p, c) < 1500);
    if (near.length < pts.length * 0.7) near = pts;
    return L.latLngBounds(near).pad(0.08);
  };

  /* ==================== ROUTE / THREAD (r5) ====================
     Options read here: q04 (line style), q05 (arrows), q06 (leg from home), q07 (GPS tracks with one day open), q18 (head marker).
     Fixes: f23 (head icon from the data's leg mode). */
  const R = Math.PI / 180;
  /* great-circle points between two [lat,lng] */
  M.gc = (a, b, n = 48) => {
    const [la1, lo1, la2, lo2] = [a[0] * R, a[1] * R, b[0] * R, b[1] * R];
    const d = 2 * Math.asin(Math.sqrt(Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2));
    if (d < 1e-6) return [a, b];
    const out = []; let prev = a[1];
    for (let i = 0; i <= n; i++) {
      const f = i / n, A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
      const x = A * Math.cos(la1) * Math.cos(lo1) + B * Math.cos(la2) * Math.cos(lo2), y = A * Math.cos(la1) * Math.sin(lo1) + B * Math.cos(la2) * Math.sin(lo2), z = A * Math.sin(la1) + B * Math.sin(la2);
      let lo = Math.atan2(y, x) / R; while (lo - prev > 180) lo -= 360; while (lo - prev < -180) lo += 360; prev = lo;
      out.push([Math.atan2(z, Math.hypot(x, y)) / R, lo]);
    }
    return out;
  };
  /* leg bent sideways: points moved perpendicular to the chord by sin(pi t) * k * length (k>0 = to the right of the travel direction) */
  const bendLeg = (pts, k) => {
    const a = pts[0], b = pts[pts.length - 1], dx = b[1] - a[1], dy = b[0] - a[0], len = Math.hypot(dx, dy) || 1;
    const src = pts.length > 2 ? pts : Array.from({ length: 25 }, (_, i) => [a[0] + dy * i / 24, a[1] + dx * i / 24]);
    return src.map((p, i) => { const o = Math.sin(Math.PI * i / (src.length - 1)) * k * len; return [p[0] - (dx / len) * o, p[1] + (dy / len) * o]; });
  };
  /* Douglas-Peucker in metres (q07 D) */
  const dp = (pts, tol) => {
    const kx = Math.cos(pts[0][0] * R) * 111320, ky = 110540, P = pts.map(p => [p[1] * kx, p[0] * ky]);
    const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    const rec = (i, j) => {
      let m = 0, mi = -1; const [ax, ay] = P[i], [bx, by] = P[j], l = Math.hypot(bx - ax, by - ay) || 1;
      for (let k = i + 1; k < j; k++) { const d = Math.abs((bx - ax) * (ay - P[k][1]) - (ax - P[k][0]) * (by - ay)) / l; if (d > m) { m = d; mi = k; } }
      if (m > tol && mi > 0) { keep[mi] = 1; rec(i, mi); rec(mi, j); }
    };
    rec(0, pts.length - 1); return pts.filter((_, i) => keep[i]);
  };
  /* q07 D: split GPS tracks where two points are more than 400 m apart (no timestamps in the data, so no 10 min rule), then simplify to 12 m */
  const splitTracks = segs => segs.flatMap(s => {
    if (s.pts.length < 4 || s.mode === 'flight' || s.mode === 'plane') return [s];
    const out = []; let cur = [s.pts[0]];
    for (let i = 1; i < s.pts.length; i++) { if (M.dist(s.pts[i - 1], s.pts[i]) > 0.4) { if (cur.length > 1) out.push(cur); cur = []; } cur.push(s.pts[i]); }
    if (cur.length > 1) out.push(cur);
    return out.map(p => ({ ...s, pts: dp(p, 12) }));
  });
  /* a leg that runs back along an earlier one (same two places, reversed) is bent sideways so the two never overlap; the V where they meet opens up.
     Used by q04 D (7 %) and q05 B (5 %): the 'arrowhead' of r4 is that V. */
  const reverseBend = (segs, k) => segs.map((s, i) => {
    const a = s.pts[0], b = s.pts[s.pts.length - 1];
    const rev = segs.slice(0, i).some(o => M.dist(o.pts[o.pts.length - 1], a) < 60 && M.dist(o.pts[0], b) < 60 && M.dist(a, b) > 20);
    return rev ? { ...s, pts: bendLeg(s.pts, k) } : s;
  });

  /* the thread: per-day progress mapping, destroyable, head = marker with a mode icon / dot / initials (q18) */
  M.thread = (map, trip, opts = {}) => {
    let segs = M.route(trip).filter(s => s.pts && s.pts.length > 1);
    const flight = m => m === 'flight' || m === 'plane';
    const reg = M.region(trip), frame = reg ? reg.pad(0.35) : null;
    segs.forEach(s => { s.far = !!frame && !(frame.contains(s.pts[0]) && frame.contains(s.pts[s.pts.length - 1])) && M.dist(s.pts[0], s.pts[s.pts.length - 1]) > 400; });
    segs = reverseBend(segs, 0.05);
    const info = [];let acc = 0;
    segs.forEach(s => {
      const start = acc, cum = [acc];
      for (let i = 1; i < s.pts.length; i++) { acc += M.dist(s.pts[i - 1], s.pts[i]); cum.push(acc); }
      info.push({ s, start, end: acc, cum, far: s.far });
    });
    const total = acc;
    const n = trip.entries.length;
    const dated = info.every(x => typeof x.s.day === 'string' && /^\d{4}-/.test(x.s.day));
    let ends = trip.entries.map((e, i) => {
      if (!dated) return n > 1 ? total * i / (n - 1) : total;
      let d = 0; info.forEach(x => { if (x.s.day <= e.date) d = x.end; }); return d;
    });
    for (let i = 1; i < n; i++) ends[i] = Math.max(ends[i], ends[i - 1]);
    if (n) ends[n - 1] = total;
    /* f23: the head's icon is the transport mode of the current leg in the data: the latest entry at or before the current day that names one */
    const modeAt = i => { for (let k = Math.min(n - 1, Math.max(0, i)); k >= 0; k--) { const m = trip.entries[k].transport && trip.entries[k].transport.mode; if (m) return m; } return null; };
    const group = L.layerGroup().addTo(map);
    const AC = M.accent(), RW = +(3), LS = cssv('--line2') || cssv('--sv-line-strong');
    const solidAll = true;
    const baseStyle = x => {
      const fl = flight(x.s.mode);
      if (x.far && false) return { color: AC, weight: 1.5, opacity: 0.45, dashArray: null };
      return { color: AC, weight: RW, opacity: 0.95, dashArray: null };
    };
    const ghostStyle = () => ({
      color: LS,
      weight: 1.5,
      opacity: 0.6,
      dashArray: null
    });
    const ghosts = info.map(x => L.polyline(x.s.pts, { ...ghostStyle(), interactive: false }).addTo(group));
    const lines = info.map(x => L.polyline([], { ...baseStyle(x), lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(group));
    const startPt = info.length ? info[0].s.pts[0] : (trip.entries.find(e => e.ll) || { ll: [0, 0] }).ll;
    const headCls = "head";
    const head = L.marker(startPt, {
      icon: L.divIcon({ className: "head figs", html: '<span class="party" aria-hidden="true"></span><span class="pulse"></span><i class="disc"></i>', iconSize: [34, 34], iconAnchor: [17, 17] }),
      interactive: false, zIndexOffset: 1000,
    }).addTo(group);
    /* r7.2 (owner): the trip's own travellers (figures/*.json, drawn by fernscout's renderer into figures/<trip>.svg)
       stand on the head of the route; the round mode icon stays small at their feet */
    (function () {
      const put = svg => { const el = head.getElement(); const pa = el && el.querySelector('.party'); if (pa) pa.innerHTML = svg; };
      const load = u => fetch(u).then(r => r.ok ? r.text() : Promise.reject(r.status));
      load('figures/' + trip.id + '.svg').catch(() => load('figures/party-default.svg')).then(put, () => {});
    })();
    /* q05 D: hollow start dot */
    const near0 = info.find(x => !x.far);
    /* q05 C: small chevrons every 120 px along the travelled line, rebuilt (throttled) when the line or the zoom changes */
    let chev = null, chevT = 0;
    const drawChev = () => {
      chevT = 0;return;
      if (chev) chev.remove();chev = L.layerGroup().addTo(group);
      lines.forEach(l => {
        const ll = l.getLatLngs(); if (ll.length < 2) return; let carry = 60;
        for (let i = 1; i < ll.length; i++) {
          const a = map.latLngToContainerPoint(ll[i - 1]), b = map.latLngToContainerPoint(ll[i]), len = a.distanceTo(b); if (!len) continue;
          let pos = carry;
          while (pos < len) {
            const f = pos / len, p = a.add(b.subtract(a).multiplyBy(f)), ang = Math.atan2(b.y - a.y, b.x - a.x) / R;
            L.marker(map.containerPointToLatLng(p), { interactive: false, icon: L.divIcon({ className: 'chev', iconSize: [8, 8], iconAnchor: [4, 4], html: `<svg width="8" height="8" viewBox="0 0 8 8" style="transform:rotate(${ang.toFixed(0)}deg)"><path d="M2 .5 6 4 2 7.5" fill="none" stroke="${cssv('--sv-bg')}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M2 .5 6 4 2 7.5" fill="none" stroke="${AC}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>` }) }).addTo(chev);
            pos += 120;
          }
          carry = pos - len;
        }
      });
    };
    const chevSoon = () => {};
    let curMode = '', dist = 0, day = 0, raf = 0, modeT = 0, modeSince = 0, pendMode = null;
    const paintMode = m => {
      const d = head.getElement() && head.getElement().querySelector('.disc');if (!d) return;
      const html = Icon.svg(M.modeIcon(m), 15, 2.1);
      if (d.innerHTML) { d.style.opacity = 0; setTimeout(() => { d.innerHTML = html; d.style.opacity = 1; }, 110); } else d.innerHTML = html;
    };
    function setMode(m) {
      if (m === curMode) return;
      if (modeSince && performance.now() - modeSince < 800) { /* hold each icon for at least 800 ms */
        pendMode = m; if (!modeT) modeT = setTimeout(() => { modeT = 0; const p = pendMode; pendMode = null; if (p !== curMode) { curMode = p; modeSince = performance.now(); paintMode(p); } }, 800 - (performance.now() - modeSince));
        return;
      }
      curMode = m; modeSince = performance.now(); paintMode(m);
    }
    function setDist(d) {
      dist = Math.max(0, Math.min(total, d));
      let pos = info.length ? info[0].s.pts[0] : head.getLatLng();
      info.forEach((x, i) => {
        if (dist <= x.start) { lines[i].setLatLngs([]); return; }
        if (dist >= x.end) { lines[i].setLatLngs(x.s.pts); pos = x.s.pts[x.s.pts.length - 1]; return; }
        const pts = []; let k = 0;
        while (k < x.cum.length - 1 && x.cum[k + 1] <= dist) { pts.push(x.s.pts[k]); k++; }
        pts.push(x.s.pts[k]);
        const a = x.s.pts[k], b = x.s.pts[k + 1], span = x.cum[k + 1] - x.cum[k] || 1, f = (dist - x.cum[k]) / span;
        const p = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
        pts.push(p); lines[i].setLatLngs(pts); pos = p;
      });
      head.setLatLng(pos); setMode(modeAt(Math.floor(day)));
      chevSoon();
      opts.onMove && opts.onMove(L.latLng(pos));
    }
    function setDay(x) {
      day = Math.max(0, Math.min(n - 1, x));
      const i = Math.floor(day), f = day - i;
      const a = ends[i] || 0, b = ends[Math.min(i + 1, n - 1)] || 0;
      setDist(a + (b - a) * f);
    }
    const ease = x => x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2;
    function tween(from, to, ms, onDay, done, easing) {
      cancelAnimationFrame(raf);
      if (ms <= 0 || from === to) { setDay(to); onDay && onDay(to); done && done(); return; }
      const t0 = performance.now();
      const step = t => {
        const k = Math.min(1, (t - t0) / ms), x = from + (to - from) * (easing ? ease(k) : k * (2 - k));
        setDay(x); onDay && onDay(x);
        if (k < 1) raf = requestAnimationFrame(step); else done && done();
      };
      raf = requestAnimationFrame(step);
    }
    /* q07: with a day open, B draws that day on top and the rest quiet, C hides the rest */
    let focus = null;
    const restyle = () => {
      lines.forEach((l, i) => {
        const x = info[i], b = baseStyle(x), on = !focus || x.s.day === focus;
        if (!focus || (false))
          l.setStyle(b);
        else
          l.setStyle(on ? { ...b, weight: 3, color: AC, opacity: 0.95, dashArray: null } : { color: LS, weight: 2, opacity: 0.6, dashArray: null });
        if (focus && on && (true)) l.bringToFront();
      });
      ghosts.forEach(g => g.setStyle({ opacity: focus && (true) ? 0 : ghostStyle().opacity }));
    };
    const api = {
      setDay, get day() { return day; }, n, total, info, segs,
      to: (x, ms = 380, done) => tween(day, x, ms, null, done),
      play: (ms, onDay, done) => tween(0, n - 1, ms, onDay, done, true),
      stop: () => cancelAnimationFrame(raf),
      destroy: () => { cancelAnimationFrame(raf); clearTimeout(chevT); clearTimeout(modeT); map.off('zoomend', chevSoon); group.remove(); },
      headLatLng: () => head.getLatLng(),
      hideHead: on => { const e = head.getElement(); if (e) e.classList.toggle('merged', !!on); }, /* r7.2: the photo pin takes the head's place, the figures stay on top */
      focus: d => { focus = d; restyle(); }, restyle,
      farLegs: () => info.filter(x => x.far),
    };
    setDay(opts.start != null ? opts.start : n - 1);
    return api;
  };

  /* small stop dots */
  M.dots = (map, entries, onClick) => {
    const g = L.layerGroup().addTo(map), seen = [];
    entries.forEach((e, i) => {
      if (!e.ll || seen.some(p => M.dist(p, e.ll) < 0.4)) return; seen.push(e.ll);
      L.circleMarker(e.ll, { radius: 3.6, color: M.accent(), weight: 1.6, fillColor: cssv('--sv-bg'), fillOpacity: 1 })
        .addTo(g).on('click', () => onClick && onClick(i));
    });
    return g;
  };
})();

/* extra Lucide icons (ISC) not in lib/icons.js */
Object.assign(Icon.paths, {
  'circle-alert': '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
  'circle-user': '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="10" r="3"/><path d="M7 20.662V19a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v1.662"/>',
  maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
  'rotate-ccw': '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  'arrow-left': '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  'skip-back': '<polygon points="19 20 9 12 19 4 19 20"/><line x1="5" x2="5" y1="19" y2="5"/>',
  'skip-forward': '<polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/>',
  camera: '<path d="M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z"/><circle cx="12" cy="13" r="3"/>',
  wind: '<path d="M12.8 19.6A2 2 0 1 0 14 16H2"/><path d="M17.5 8a2.5 2.5 0 1 1 2 4H2"/><path d="M9.8 4.4A2 2 0 1 1 11 8H2"/>',
  droplets: '<path d="M7 16.3c2.2 0 4-1.83 4-4.05 0-1.16-.57-2.26-1.71-3.19S7.29 6.75 7 5.3c-.29 1.45-1.14 2.84-2.29 3.76S3 11.1 3 12.25c0 2.22 1.8 4.05 4 4.05z"/><path d="M12.56 6.6A10.97 10.97 0 0 0 14 3.02c.5 2.5 2 4.9 4 6.5s3 3.5 3 5.5a6.98 6.98 0 0 1-11.91 4.97"/>',
});
