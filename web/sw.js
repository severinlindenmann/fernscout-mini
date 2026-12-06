/* service worker: photos, map tiles and trip data come from a local cache after the first visit.
   - photos with a version (media/...?w=..&v=..), figures, map tiles: cache first, then network (they never change:
     the server sends them as immutable, v changes with the file)
   - any other photo or video (no v): network only, as if there were no service worker (PER-107)
   - the trip list, trips and the app's own files: network first with a 2.5 s limit, cache as fallback
   - sign-in, comments, hearts, position, preview and weather: network only, never cached here
   The page clears every cache when the reader signs out (guest-only photos and days must not stay behind).
   Caches are versioned so an update replaces them cleanly. */
const V = 'mini-2'; /* mini-2: drops the mini-1 caches full of opaque tiles */
const IMG = V + '-img', TILE = V + '-tile2' /* tile2: drops tiles kept before PER-80, some were Esri's no-data picture */, DATA = V + '-data';
const NODATA = 2521; /* Esri's grey 'Map data not yet available' tile (PER-80): never kept, so a later visit asks again */
const MAX = { [IMG]: 900, [TILE]: 1500 };

self.addEventListener('install', e => { self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => !k.startsWith(V) || k === V + '-tile').map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

const isImg = u => (/\/media\//.test(u.pathname) && u.searchParams.has('v') && u.searchParams.has('w')) || /\/figures\/.+\.svg$/.test(u.pathname);
/* PER-107: any other photo or video (a trip cover in the list, a photo of a trip not opened yet: no v) goes straight
   to the network. Never the 2.5 s limit below: 30 covers at once on a phone, or a first resize, take longer, and the
   cut-off showed them as 'Foto nicht verfügbar' */
const isMedia = u => /\/media\//.test(u.pathname);
const isData = u => /\/api\/(index\.json|trips\/|plan\.json)/.test(u.pathname);
const isApi = u => /\/api\//.test(u.pathname);
const isTile = u => /tile\.openstreetmap\.org|arcgisonline\.com/.test(u.hostname);

async function trim(name) {
  const c = await caches.open(name), ks = await c.keys(), max = MAX[name] || 0;
  if (max && ks.length > max) for (const k of ks.slice(0, ks.length - max)) await c.delete(k);
}
/* a full storage must not break the page: on QuotaExceededError empty the photo and tile caches and go on */
function store(c, req, res, name) {
  return c.put(req, res).then(() => name && trim(name)).catch(e => {
    if (e && e.name === 'QuotaExceededError') return Promise.all([IMG, TILE].map(n => caches.delete(n)));
  });
}
async function cacheFirst(req, name) {
  const c = await caches.open(name), hit = await c.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && name === TILE) res.clone().blob().then(b => { if (b.size !== NODATA) store(c, req, new Response(b, { headers: res.headers }), name); });
  else if (res.ok) store(c, req, res.clone(), name); /* opaque answers are not kept: Chrome counts each as ~7 MB */
  return res;
}
async function networkFirst(req) {
  const c = await caches.open(DATA);
  try {
    const res = await Promise.race([fetch(req), new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 2500))]);
    if (res.ok) store(c, req, res.clone());
    return res;
  } catch (e) { const hit = await c.match(req); if (hit) return hit; throw e; }
}

self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (isImg(u)) { e.respondWith(cacheFirst(req, IMG)); return; }
  if (isTile(u)) { e.respondWith(cacheFirst(req, TILE)); return; }
  if (u.origin !== location.origin || isMedia(u)) return;
  if (isData(u) || !isApi(u)) e.respondWith(networkFirst(req));
});

/* the page can ask to warm the cache: postMessage({ warm: [urls] }) */
self.addEventListener('message', e => {
  const urls = (e.data && e.data.warm) || []; if (!urls.length) return;
  e.waitUntil(caches.open(IMG).then(async c => { for (const u of urls) { if (!(await c.match(u))) { try { const r = await fetch(u); if (r.ok) await store(c, u, r); } catch (x) { /* offline */ } } } trim(IMG); }));
});
