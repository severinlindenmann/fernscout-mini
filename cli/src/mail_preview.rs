//! `mini mail preview`: the draft of one week on 127.0.0.1 as every reader will get it (each language as the
//! real mail, desktop and phone width), who gets which language (from private/contacts.json), a test mail to
//! the owner, and Send. Sending goes through the server (`api/mail/send`); this page only shows and asks.
use crate::mail::{self, Draft};
use crate::remote::Client;
use axum::extract::{Path as AxPath, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::Arc;

pub struct MailPreview {
    pub content: PathBuf,
    pub week: String,
    /// the signed-in server (None: preview only, the buttons say why)
    pub client: Option<Client>,
    pub test_to: Vec<String>,
}

type St = State<Arc<MailPreview>>;

fn jerr(code: u16, m: &str) -> Response {
    (StatusCode::from_u16(code).unwrap(), Json(json!({"error": m}))).into_response()
}

fn draft(p: &MailPreview) -> Result<Draft, Response> {
    mail::load(&p.content, &p.week).map_err(|e| jerr(404, &e))
}

fn stamp(d: &Draft) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    for e in std::fs::read_dir(&d.dir).into_iter().flatten().flatten() {
        if let Ok(m) = e.metadata() {
            e.file_name().hash(&mut h);
            m.len().hash(&mut h);
            m.modified().ok().hash(&mut h);
        }
    }
    h.finish()
}

async fn state(State(p): St) -> Response {
    let d = match draft(&p) {
        Ok(d) => d,
        Err(r) => return r,
    };
    let langs: Vec<String> = d.texts.keys().cloned().collect();
    let texts: BTreeMap<String, Value> = d.texts.iter().map(|(l, s)| {
        let t = server::teaser::parse_text(s);
        (l.clone(), json!({"subject": t.subject, "translated": t.translated, "todo": t.text.contains("TODO"), "file": format!("mail/{}/{l}.md", d.week)}))
    }).collect();
    let people: Vec<Value> = mail::people(&p.content, &langs).iter().map(|x| json!({"email": x.email, "name": x.name, "want": x.want, "lang": x.lang, "mail": x.mail, "status": x.status, "on": x.gets_it(), "lastSeen": x.last_seen})).collect();
    let sent: Vec<Value> = std::fs::read_to_string(d.dir.join("sent.jsonl")).unwrap_or_default().lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    let cfg = mail::config(&p.content);
    Json(json!({
        "week": d.week, "mail": d.mail, "langs": langs, "texts": texts, "people": people, "sent": sent,
        "site": cfg["title"], "server": p.client.as_ref().map(|c| c.base.clone()), "testTo": p.test_to, "stamp": stamp(&d).to_string(),
    })).into_response()
}

async fn mail_html(State(p): St, AxPath(lang): AxPath<String>, Query(q): Query<HashMap<String, String>>) -> Response {
    let d = match draft(&p) {
        Ok(d) => d,
        Err(r) => return r,
    };
    let lang = lang.trim_end_matches(".html").to_string();
    match mail::preview_html(&p.content, &d, &lang, q.get("name").map(|s| s.as_str()).unwrap_or("")) {
        Some(h) => ([(header::CONTENT_TYPE, "text/html; charset=utf-8"), (header::CACHE_CONTROL, "no-store")], h).into_response(),
        None => jerr(404, "no such language in this draft"),
    }
}

async fn img(State(p): St, AxPath(name): AxPath<String>) -> Response {
    let d = match draft(&p) {
        Ok(d) => d,
        Err(r) => return r,
    };
    let (path, ct) = match name.as_str() {
        "map" => (Some(d.dir.join(d.mail["map"].as_str().unwrap_or("map.jpg"))), "image/png"),
        "photo.jpg" => (mail::photo_path(&p.content, &d), "image/jpeg"),
        _ => (None, ""),
    };
    let Some(b) = path.and_then(|f| std::fs::read(f).ok()) else { return jerr(404, "not found") };
    // the photo as the server will send it (3:2)
    let b = if name == "photo.jpg" { server::teaser::mail_photo(&b).unwrap_or(b) } else { b };
    let ct = if b.starts_with(b"\x89PNG") { "image/png" } else if b.starts_with(b"\xff\xd8") { "image/jpeg" } else { ct };
    ([(header::CONTENT_TYPE, ct), (header::CACHE_CONTROL, "no-store")], b).into_response()
}

async fn remote(p: Arc<MailPreview>, f: impl FnOnce(&Client, &Draft) -> Result<Value, String> + Send + 'static) -> Response {
    let Some(c) = p.client.clone() else { return jerr(409, "not signed in to a server: mini login <url> first (or pass --url and MINI_TOKEN)") };
    let r = tokio::task::spawn_blocking(move || {
        let d = mail::load(&p.content, &p.week)?;
        f(&c, &d)
    })
    .await;
    match r {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => jerr(502, &e),
        Err(e) => jerr(500, &e.to_string()),
    }
}

async fn test(State(p): St, Json(b): Json<Value>) -> Response {
    let to: Vec<String> = b["to"].as_str().map(|s| mail::test_to(&p.content, Some(s))).unwrap_or_else(|| p.test_to.clone());
    if to.is_empty() {
        return jerr(400, "no address for the test mail: set \"mail\": {\"testTo\": \"you@example.ch\"} in config.json or pass --to");
    }
    remote(p.clone(), move |c, d| c.mail_send(&mail::send_body(d, true, &to, None, &BTreeMap::new())?).map_err(|e| e.to_string())).await
}

async fn send(State(p): St, Json(b): Json<Value>) -> Response {
    let only: Vec<String> = b["only"].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(String::from)).collect();
    if only.is_empty() {
        return jerr(400, "nobody chosen");
    }
    let langs: BTreeMap<String, String> = b["langs"].as_object().into_iter().flatten().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect();
    remote(p.clone(), move |c, d| c.mail_send(&mail::send_body(d, false, &[], Some(&only), &langs)?).map_err(|e| e.to_string())).await
}

async fn status(State(p): St) -> Response {
    remote(p.clone(), |c, d| {
        let s = c.mail_status(&d.week).map_err(|e| e.to_string())?;
        if s["job"]["test"] != json!(true) {
            mail::write_sent(d, &s)?;
        }
        Ok(s)
    })
    .await
}

async fn cancel(State(p): St) -> Response {
    remote(p.clone(), |c, _| c.mail_cancel().map_err(|e| e.to_string())).await
}

async fn edit(State(p): St, Json(b): Json<Value>) -> Response {
    let Some(l) = b["lang"].as_str().and_then(|l| server::teaser::clean_lang(&json!(l))) else { return jerr(400, "lang") };
    let f = mail::root(&p.content).join(&p.week).join(format!("{l}.md"));
    if !f.is_file() {
        return jerr(404, "no such file");
    }
    let ok = std::process::Command::new("open").arg("-t").arg(&f).status().map(|s| s.success()).unwrap_or(false);
    Json(json!({"opened": ok, "file": f.display().to_string()})).into_response()
}

async fn page() -> Response {
    ([(header::CONTENT_TYPE, "text/html; charset=utf-8"), (header::CACHE_CONTROL, "no-store")], PAGE).into_response()
}

/// Only requests from this page: a site on another tab must not be able to send (no CORS, JSON bodies only,
/// and the Host must be the loopback address the preview listens on).
async fn local_only(req: axum::extract::Request, next: axum::middleware::Next) -> Response {
    let host = req.headers().get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("");
    if !(host.starts_with("127.0.0.1:") || host.starts_with("localhost:")) {
        return jerr(403, "only from this computer");
    }
    if req.method() == axum::http::Method::POST {
        let ct = req.headers().get(header::CONTENT_TYPE).and_then(|h| h.to_str().ok()).unwrap_or("");
        if !ct.starts_with("application/json") {
            return jerr(415, "JSON only");
        }
    }
    next.run(req).await
}

pub fn router(p: Arc<MailPreview>) -> Router {
    Router::new()
        .route("/", get(page))
        .route("/api/state", get(state))
        .route("/mail/{lang}", get(mail_html))
        .route("/img/{name}", get(img))
        .route("/api/test", post(test))
        .route("/api/send", post(send))
        .route("/api/status", get(status))
        .route("/api/cancel", post(cancel))
        .route("/api/edit", post(edit))
        .layer(axum::middleware::from_fn(local_only))
        .with_state(p)
}

const PAGE: &str = r##"<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>mini mail</title>
<style>
:root{--bg:#0f1115;--s1:#161920;--s2:#1d2128;--line:#23262d;--line2:#353a43;--ink:#e9ecf1;--mut:#969ca8;--acc:#ff6b5a;--ok:#4cc38a;--warn:#e7b04b}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:400 16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
.app{max-width:1240px;margin:20px auto;border:1px solid var(--line2);border-radius:10px;overflow:hidden;background:var(--s1)}
.bar{display:flex;align-items:center;gap:12px;padding:12px 16px;border-bottom:1px solid var(--line);font-size:15px;flex-wrap:wrap}.bar b{font-weight:600}.bar .sp{flex:1}
.tag{font-size:12px;font-weight:600;border:1px solid var(--line2);border-radius:999px;padding:2px 8px;color:var(--mut)}.tag.ok{color:var(--ok);border-color:var(--ok)}.tag.warn{color:var(--warn);border-color:var(--warn)}
.muted{color:var(--mut)}
.grid{display:grid;grid-template-columns:330px 1fr;min-height:640px}@media (max-width:900px){.grid{grid-template-columns:1fr}}
.side{border-right:1px solid var(--line);padding:14px 16px;overflow:auto;max-height:1160px}@media (max-width:900px){.side{border-right:0;border-bottom:1px solid var(--line);max-height:none}}
.side h4{margin:16px 0 6px;font-size:13px;font-weight:600;color:var(--mut);display:flex;justify-content:space-between}.side h4:first-child{margin-top:0}
.rc{display:flex;align-items:center;gap:10px;min-height:44px;border-top:1px solid var(--line);font-size:15px}
.rc input{width:18px;height:18px;accent-color:var(--acc)}.rc .n{flex:1;min-width:0}.rc .n small{display:block;color:var(--mut);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rc select{background:var(--s2);color:var(--ink);border:1px solid var(--line2);border-radius:6px;font-size:13px;padding:3px 4px}.rc.off .n{opacity:.5}
.main{padding:14px 16px;display:flex;flex-direction:column;gap:12px;min-width:0}
.tabs{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.tabs button{background:var(--s2);color:var(--mut);border:1px solid var(--line2);border-radius:8px;padding:8px 12px;font:600 14px/1 inherit;cursor:pointer;min-height:40px}.tabs button.on{color:var(--ink);border-color:var(--ink)}.tabs .sp{flex:1}
.subj{font-size:15px}.subj b{font-weight:600}
.frame{background:#f1f3f5;border-radius:8px;overflow:hidden;display:flex;justify-content:center}
iframe{border:0;width:640px;height:1080px;max-width:100%;background:#f1f3f5;transition:width .25s ease}.frame.phone iframe{width:390px}
.acts{display:flex;gap:10px;flex-wrap:wrap;align-items:center;border-top:1px solid var(--line);padding-top:12px}
.btn{border:0;border-radius:8px;padding:12px 18px;font:600 15px/1 inherit;cursor:pointer;min-height:44px}.btn.p{background:var(--acc);color:#0f1115}.btn.l{background:transparent;color:var(--ink);border:1px solid var(--line2)}.btn:disabled{opacity:.45;cursor:default}
.note{font-size:14px;color:var(--mut)}.err{color:var(--acc)}
dialog{background:var(--s1);color:var(--ink);border:1px solid var(--line2);border-radius:10px;padding:22px;max-width:460px}dialog::backdrop{background:rgba(0,0,0,.55)}
.prog{height:4px;background:var(--s2);border-radius:2px;overflow:hidden;margin:14px 0 8px}.prog i{display:block;height:100%;width:0;background:var(--acc);transition:width .2s}
</style></head><body>
<div class="app">
  <div class="bar"><b>mini mail</b><span class="tag" id="st">Entwurf</span><span class="muted" id="head"></span><span class="sp"></span><span class="muted" id="cnt"></span></div>
  <div class="grid">
    <div class="side" id="side"></div>
    <div class="main">
      <div class="tabs" role="tablist" id="tabs"></div>
      <div class="subj" id="subj"></div>
      <div class="frame" id="frame"><iframe id="mail" title="Mail-Vorschau"></iframe></div>
      <div class="acts">
        <button class="btn l" id="test">Testmail an mich</button>
        <button class="btn l" id="edit">Text ändern</button>
        <span style="flex:1"></span>
        <button class="btn p" id="send"></button>
      </div>
      <div class="note" id="note"></div>
    </div>
  </div>
</div>
<dialog id="dlg">
  <h3 style="margin-top:0" id="dT"></h3>
  <p id="dB" class="muted" style="margin:0"></p>
  <div class="prog" id="prog" hidden><i></i></div>
  <p id="dS" class="muted" style="margin:0"></p>
  <div class="acts" style="border:0;padding-top:16px"><button class="btn l" id="dX">Abbrechen</button><span style="flex:1"></span><button class="btn p" id="dGo"></button></div>
</dialog>
<script>
const LN = { de: 'Deutsch', en: 'English', hu: 'Magyar', fr: 'Français', it: 'Italiano' };
const ln = l => LN[l] || l.toUpperCase();
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let S = null, cur = null, stamp = '', choice = {}, over = {}, phone = false;
const ago = t => { if (!t) return 'nie angemeldet'; const d = Math.floor((Date.now() / 1000 - t) / 86400); return d <= 0 ? 'zuletzt heute' : d === 1 ? 'zuletzt gestern' : d < 14 ? `zuletzt vor ${d} Tagen` : `zuletzt vor ${Math.round(d / 7)} Wochen`; };
const fdate = s => s ? new Date(s + 'T12:00:00').toLocaleDateString('de-CH', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const langOf = p => over[p.email] || p.lang;
const sentTo = () => new Set((S.sent || []).filter(x => x.status === 'sent').map(x => x.email));
const chosen = () => S.people.filter(p => p.on && choice[p.email] !== false && !sentTo().has(p.email));
async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
}
async function load() {
  const s = await api('api/state');
  const changed = s.stamp !== stamp; S = s; stamp = s.stamp;
  if (!cur || !S.langs.includes(cur)) cur = S.langs[0];
  draw(); if (changed) frame();
}
function frame() { const p = S.people.find(p => p.on && langOf(p) === cur); $('#mail').src = 'mail/' + cur + '.html?name=' + encodeURIComponent(p ? p.name : '') + '&s=' + stamp; }
function draw() {
  const m = S.mail, sent = sentTo();
  $('#head').textContent = `${S.week} · ${fdate(m.from)} – ${fdate(m.to)} · ${m.trip}`;
  const done = m.status === 'sent'; $('#st').textContent = done ? 'Verschickt' : 'Entwurf'; $('#st').className = 'tag' + (done ? ' ok' : '');
  const side = $('#side'); side.innerHTML = '';
  S.langs.forEach(l => {
    const rs = S.people.filter(p => langOf(p) === l);
    side.insertAdjacentHTML('beforeend', `<h4><span>${esc(ln(l))}</span><span>${rs.filter(p => p.on && choice[p.email] !== false).length} von ${rs.length}</span></h4>`);
    rs.forEach(p => {
      const off = !p.on, got = sent.has(p.email);
      const why = p.status === 'removed' ? 'gesperrt' : p.mail === 'off' ? 'Teaser abbestellt' : got ? 'hat ihn schon' : ago(p.lastSeen);
      const want = p.want && p.want !== p.lang ? ` · möchte ${esc(ln(p.want))}` : '';
      side.insertAdjacentHTML('beforeend', `<label class="rc${off || got ? ' off' : ''}"><input type="checkbox" data-e="${esc(p.email)}" ${!off && !got && choice[p.email] !== false ? 'checked' : ''} ${off || got ? 'disabled' : ''}><span class="n">${esc(p.name || p.email)}<small>${esc(p.email)} · ${why}${want}</small></span>
        <select data-e="${esc(p.email)}" aria-label="Sprache für ${esc(p.name)}" ${off || got ? 'disabled' : ''}>${S.langs.map(x => `<option value="${x}" ${x === langOf(p) ? 'selected' : ''}>${x.toUpperCase()}</option>`).join('')}</select></label>`);
    });
  });
  if (!S.people.length) side.insertAdjacentHTML('beforeend', '<p class="note">Noch keine Kontakte: <code>mini sync</code> holt sie vom Server nach private/contacts.json.</p>');
  side.querySelectorAll('input').forEach(c => c.onchange = () => { choice[c.dataset.e] = c.checked; draw(); });
  side.querySelectorAll('select').forEach(s => s.onchange = () => { over[s.dataset.e] = s.value; draw(); frame(); });
  const tabs = $('#tabs'); tabs.innerHTML = '';
  S.langs.forEach(l => { const t = S.texts[l]; const n = chosen().filter(p => langOf(p) === l).length;
    tabs.insertAdjacentHTML('beforeend', `<button role="tab" data-l="${l}" class="${l === cur ? 'on' : ''}" aria-selected="${l === cur}">${esc(ln(l))} <span class="muted">· ${n}</span>${t.translated ? ' <span class="tag warn">übersetzt</span>' : ''}${t.todo ? ' <span class="tag warn">Text fehlt</span>' : ''}</button>`); });
  tabs.insertAdjacentHTML('beforeend', `<span class="sp"></span><button id="dev" aria-pressed="${phone}">${phone ? 'Desktop' : 'Handy'}</button>`);
  tabs.querySelectorAll('[data-l]').forEach(b => b.onclick = () => { cur = b.dataset.l; draw(); frame(); });
  $('#dev').onclick = () => { phone = !phone; $('#frame').classList.toggle('phone', phone); draw(); };
  const n = chosen().length;
  $('#cnt').textContent = `${n} Empfänger` + (sent.size ? ` · ${sent.size} haben ihn schon` : '');
  $('#subj').innerHTML = `<span class="muted">Betreff:</span> <b>${esc(S.texts[cur].subject)}</b>`;
  const todo = S.langs.filter(l => S.texts[l].todo);
  $('#send').textContent = n ? `An ${n} Personen senden` : 'Niemand ausgewählt';
  $('#send').disabled = !n || !S.server || todo.length > 0;
  $('#test').disabled = !S.server;
  const notes = [];
  if (!S.server) notes.push('Nicht angemeldet: <code>mini login &lt;url&gt;</code>, dann gehen Testmail und Senden.');
  if (todo.length) notes.push(`Noch kein Text in ${todo.map(ln).join(', ')} (TODO im Entwurf): der Skill schreibt ihn, oder "Text ändern".`);
  const tr = S.langs.filter(l => S.texts[l].translated);
  if (tr.length) notes.push(`${tr.map(ln).join(', ')} ist vom Skill übersetzt: vor dem Senden lesen lassen.`);
  notes.push(`"Text ändern" öffnet ${esc(S.texts[cur].file)}; die Vorschau lädt neu, sobald die Datei gespeichert ist.` + (S.server ? ` Gesendet wird über ${esc(S.server)}.` : ''));
  $('#note').innerHTML = notes.join('<br>');
}
const dlg = $('#dlg');
function dialog(title, body, go, run) {
  $('#dT').textContent = title; $('#dB').textContent = body; $('#dS').textContent = ''; $('#dS').className = 'muted';
  $('#prog').hidden = true; $('#prog i').style.width = '0'; $('#dGo').hidden = false; $('#dGo').textContent = go; $('#dGo').disabled = false; $('#dX').textContent = 'Abbrechen';
  $('#dGo').onclick = run; dlg.showModal();
}
async function follow(test) {
  $('#prog').hidden = false; $('#dGo').hidden = true; $('#dX').textContent = 'Stoppen';
  $('#dX').onclick = async () => { if ($('#dX').textContent === 'Stoppen') { await api('api/cancel', {}).catch(() => {}); } else dlg.close(); };
  for (;;) {
    const s = await api('api/status').catch(e => ({ error: e.message }));
    if (s.error) { $('#dS').textContent = s.error; $('#dS').className = 'err'; break; }
    const j = s.job || { total: 0, done: 0, failed: 0, running: false };
    $('#prog i').style.width = (j.total ? (j.done + j.failed) / j.total * 100 : 100) + '%';
    $('#dS').textContent = `${j.done} von ${j.total} ${s.logMode ? 'in den Ordner geschrieben (Log-Modus, nichts verschickt)' : 'zugestellt'}` + (j.failed ? `, ${j.failed} Fehler` : '') + (j.cancelled ? ', gestoppt' : '');
    if (!j.running) { $('#dT').textContent = test ? 'Testmail verschickt' : 'Verschickt'; break; }
    await new Promise(r => setTimeout(r, 700));
  }
  $('#dX').textContent = 'Schliessen'; $('#dX').onclick = () => dlg.close(); load();
}
$('#dX').onclick = () => dlg.close();
$('#test').onclick = () => {
  const to = (S.testTo || []).join(', ');
  dialog('Testmail', to ? `Alle ${S.langs.length} Sprachen gehen an ${to}. Die Links darin öffnen den Tag, melden aber niemanden an.` : 'Keine Adresse für die Testmail: "mail": {"testTo": "…"} in config.json.', 'Testmail senden', async () => {
    $('#dGo').disabled = true;
    try { await api('api/test', {}); follow(true); } catch (e) { $('#dS').textContent = e.message; $('#dS').className = 'err'; $('#dGo').disabled = false; }
  });
};
$('#send').onclick = () => {
  const c = chosen(), by = S.langs.map(l => `${c.filter(p => langOf(p) === l).length} ${ln(l)}`).join(', ');
  dialog('Wochen-Teaser senden?', `${c.length} Personen bekommen ihn: ${by}. Über den Server, eine Mail pro Sekunde. Jede Person nur einmal.`, 'Jetzt senden', async () => {
    $('#dGo').disabled = true;
    const langs = {}; c.forEach(p => { if (over[p.email]) langs[p.email] = over[p.email]; });
    try { const r = await api('api/send', { only: c.map(p => p.email), langs }); $('#dB').textContent = `Der Server schickt ${r.total} Mails` + (r.alreadySent ? ` (${r.alreadySent} haben ihn schon)` : '') + '.'; follow(false); }
    catch (e) { $('#dS').textContent = e.message; $('#dS').className = 'err'; $('#dGo').disabled = false; }
  });
};
$('#edit').onclick = () => api('api/edit', { lang: cur }).catch(e => alert(e.message));
load().catch(e => { document.body.innerHTML = '<p style="padding:24px">' + esc(e.message) + '</p>'; });
setInterval(() => { if (!dlg.open) load().catch(() => {}); }, 2000);
</script></body></html>
"##;
