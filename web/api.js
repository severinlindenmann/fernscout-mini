/* fernscout-mini: the page's only way to the server (docs/api.md). Every path is relative, so the site also runs
   under a prefix such as /a/travel/. The session lives in the HttpOnly cookie mini_session; the page never sees it. */
(function () {
  const A = (window.Api = {});

  class ApiError extends Error {
    constructor(status, msg) { super(msg || 'HTTP ' + status); this.status = status; }
  }
  A.Error = ApiError;

  /* orch publish serves the page in a sandbox without its own origin: the browser then neither keeps nor sends the
     mini_session cookie, and the proxy does not allow an Authorization header. There the page keeps the session it
     got from verify / link in memory and sends it as ?g= (docs/api.md "Who is calling"); a reload asks again. */
  const SANDBOX = (() => { try { return self.origin === 'null'; } catch (e) { return true; } })();
  let G = null;
  A.sandboxed = SANDBOX;
  A.setSession = token => { if (SANDBOX) G = token || null; };
  /* only the app's own relative paths ever carry it (never an absolute or protocol-relative address) */
  const withG = p => (G && !/^[a-z][a-z0-9+.-]*:|^\/\//i.test(p) ? p + (p.includes('?') ? '&' : '?') + 'g=' + encodeURIComponent(G) : p);

  async function req(path, { method = 'GET', body, headers = {}, okEmpty = false } = {}) {
    const h = { Accept: 'application/json', ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    let r;
    try {
      r = await fetch(withG(path), { method, headers: h, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) { throw new ApiError(0, 'offline'); }
    if (r.status === 304 || (okEmpty && r.status === 204)) return null;
    let data = null;
    try { data = await r.json(); } catch (e) { /* not JSON */ }
    if (!r.ok) throw new ApiError(r.status, data && data.error);
    A.preview = A.preview || r.headers.get('X-Mini-Preview') === '1';
    return data;
  }
  const opt = p => p.catch(e => { if (e.status === 404 || e.status === 403) return null; throw e; });

  /* ---------- content ---------- */
  const cache = {};
  const ver = {};               // media src -> v, filled from the trip JSON (immutable caching on the server)
  /* fresh: a different address than the page's preload, which was fetched before a sign-in link was used */
  A.index = fresh => cache.idx || (cache.idx = req(fresh ? 'api/index.json?fresh=1' : 'api/index.json'));
  A.trip = id => cache['t:' + id] || (cache['t:' + id] = req('api/trips/' + encodeURIComponent(id) + '.json').then(t => {
    for (const e of t.entries || []) for (const m of e.media || []) if (m.v) ver[m.src] = m.v;
    return t;
  }));
  /* not in docs/api.md yet: the 2027 plan, its open places, the traveller figures. Missing -> null and the page hides them. */
  A.plan = () => cache.plan || (cache.plan = opt(req('api/plan.json')));
  A.forget = () => { for (const k of Object.keys(cache)) delete cache[k]; };

  /* photos: the server makes 640, 1280 and 2000 px copies; ask for the smallest one that is big enough */
  A.media = (src, w) => {
    if (!src) return '';
    const size = !w ? 2000 : w <= 640 ? 640 : w <= 1280 ? 1280 : 2000;
    const v = ver[src];
    return withG(`${src}?w=${size}${v ? '&v=' + encodeURIComponent(v) : ''}`);
  };
  A.video = src => { const v = ver[src]; return withG(v ? `${src}?v=${encodeURIComponent(v)}` : src); };
  /* PER-147: the film of a trip or of the plan ({src, v, poster}); the poster address already carries its version */
  A.film = f => ({ src: withG(f.v ? `${f.src}?v=${encodeURIComponent(f.v)}` : f.src), poster: f.poster ? withG(f.poster) : '' });

  /* ---------- sign-in by e-mail ---------- */
  A.me = () => req('api/me');
  /* invite: the code of a group invite link (?invite=, the publish sandbox sends no cookies) */
  A.start = (name, email, lang, invite) => req('api/auth/start', { method: 'POST', body: invite ? { name, email, lang, invite } : { name, email, lang } });
  A.verify = (email, code) => req('api/auth/verify', { method: 'POST', body: { email, code } });
  A.link = token => req('api/auth/link', { method: 'POST', body: { token } });
  A.signout = () => req('api/auth/signout', { method: 'POST', body: {} }).finally(() => { G = null; });

  /* ---------- comments and hearts (reader) ---------- */
  A.comments = (trip, day) => req('api/comments?trip=' + encodeURIComponent(trip) + (day ? '&day=' + encodeURIComponent(day) : ''));
  A.comment = (trip, day, text) => req('api/comments', { method: 'POST', body: { trip, day, text } });
  A.uncomment = id => req('api/comments/' + encodeURIComponent(id), { method: 'DELETE' });
  A.reactions = trip => req('api/reactions?trip=' + encodeURIComponent(trip));
  A.react = (trip, day) => req('api/react', { method: 'POST', body: { trip, day, kind: 'heart' } });

  /* ---------- where we are (delayed, coarse) ---------- */
  A.now = () => opt(req('api/now'));
  /* PER-20: the place for visitors (no sign-in), by default only the nearest big city */
  A.live = () => opt(req('api/live'));
  /* the forecast the server keeps for that place (FERN-38): the page never asks a weather service itself */
  A.weather = () => opt(req('api/weather'));

  /* ---------- mini preview only (cli/README.md): never answers on the hosted site ---------- */
  const PH = { 'X-Mini-Preview': '1' };
  /* mini preview answers only on this computer; anywhere else there is nothing to ask */
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  /* FERN-37: any other server answers api/preview with a 404 the browser prints in the console on every load, so ask
     only after an ordinary answer (the trip list, which the page needs anyway) carried the X-Mini-Preview header */
  A.previewState = async () => {
    if (!local) return null;
    try { await A.index(); } catch (e) { /* offline: no preview to ask */ }
    return A.preview ? opt(req('api/preview')) : null;
  };
  A.previewAs = as => req('api/preview/as', { method: 'POST', body: { as }, headers: PH });
  A.changes = lang => req('api/preview/changes?lang=' + encodeURIComponent(lang || 'de'));
  A.sync = (lang, yes) => req('api/preview/sync?lang=' + encodeURIComponent(lang || 'de') + (yes ? '&yes=1' : ''), { method: 'POST', body: {}, headers: PH });
  A.syncState = () => req('api/preview/sync');
})();
