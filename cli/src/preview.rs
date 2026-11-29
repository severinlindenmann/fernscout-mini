//! `mini preview`: the site's own server (the `server` crate, same router, same pages) on 127.0.0.1, reading
//! the content folder in place. Nothing is copied: a saved file shows on the next reload.
//!
//! Preview state lives in `<content>/.mini/preview/` (resize cache, a local SQLite with the read-only copy of
//! comments and reactions from the last `mini sync`). The page is shown "as guest" (a local reader called
//! Vorschau is signed in for every request) or "as stranger" (no sign-in at all); `api/preview/*` switches it
//! and drives the Sync button of the preview bar. See cli/README.md, "Preview API".
use crate::remote::Client;
use crate::sync::{self, Options, Progress, Shared};
use axum::extract::{Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Value};
use server::{mail::Mailer, App, Settings};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

pub struct Preview {
    pub app: Arc<App>,
    pub content: PathBuf,
    pub port: u16,
    /// the signed-in server, when `mini login` was run
    pub remote: Option<(String, Option<String>)>,
    as_guest: AtomicBool,
    reader_token: String,
    job: Mutex<Job>,
}

#[derive(Default)]
struct Job {
    running: bool,
    progress: Option<Shared>,
    result: Option<Value>,
}

/// The web folder: --web, else $WEB_DIR, else the repo's server/web next to this source tree.
pub fn find_web(flag: Option<&str>) -> Result<PathBuf, String> {
    let cands: Vec<PathBuf> = [flag.map(PathBuf::from), std::env::var_os("WEB_DIR").map(PathBuf::from), Some(Path::new(env!("CARGO_MANIFEST_DIR")).join("../server/web"))].into_iter().flatten().collect();
    for c in &cands {
        if c.join("index.html").is_file() {
            return Ok(c.canonicalize().unwrap_or(c.clone()));
        }
    }
    Err(format!("no web pages found (looked in {}); pass --web <folder with index.html>", cands.iter().map(|c| c.display().to_string()).collect::<Vec<_>>().join(", ")))
}

const READER_EMAIL: &str = "vorschau@localhost";

impl Preview {
    pub fn new(content: &Path, web: PathBuf, port: u16, remote: Option<(String, Option<String>)>) -> Result<Arc<Preview>, String> {
        let content = content.canonicalize().map_err(|e| format!("{}: {e}", content.display()))?;
        let data = crate::local::mini_dir(&content).join("preview");
        let cache = data.join("cache");
        std::fs::create_dir_all(&cache).map_err(|e| format!("cannot create {}: {e}", cache.display()))?;
        let db = rusqlite::Connection::open(data.join("mini.sqlite")).map_err(|e| e.to_string())?;
        // no tokens: the preview has no sync or GPS endpoints of its own, sign-in codes only go to the log
        let s = Settings::default();
        let mailer = Mailer::from_settings(&s)?;
        let app = Arc::new(App::with_db(data, web, content.clone(), cache, db, s, mailer)?);
        let reader_token = {
            let db = app.db.lock().unwrap();
            let now = server::util::now_secs();
            db.execute(
                "INSERT INTO readers(email, name, status, approved, created, last_seen) VALUES (?1, 'Vorschau', 'active', 1, ?2, ?2) ON CONFLICT(email) DO UPDATE SET status = 'active'",
                rusqlite::params![READER_EMAIL, now],
            ).map_err(|e| e.to_string())?;
            let id: i64 = db.query_row("SELECT id FROM readers WHERE email = ?1", [READER_EMAIL], |r| r.get(0)).map_err(|e| e.to_string())?;
            let _ = db.execute("DELETE FROM sessions WHERE reader_id = ?1", [id]); // one preview session at a time
            let sid = hex::encode(server::util::random_bytes(16));
            let exp = now + 365 * 86400;
            db.execute("INSERT INTO sessions(id, reader_id, created, expires) VALUES (?1, ?2, ?3, ?4)", rusqlite::params![sid, id, now, exp]).map_err(|e| e.to_string())?;
            server::auth::sign_session(&app.secret, &sid, exp)
        };
        let p = Arc::new(Preview { app, content, port, remote, as_guest: AtomicBool::new(true), reader_token, job: Mutex::new(Job::default()) });
        p.import_inbox();
        Ok(p)
    }

    /// Comments and reactions from `.mini/inbox.json` (written by `mini sync`) into the preview's SQLite.
    pub fn import_inbox(&self) -> usize {
        let Some(v) = std::fs::read(crate::local::mini_dir(&self.content).join("inbox.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else { return 0 };
        let db = self.app.db.lock().unwrap();
        let _ = db.execute_batch("DELETE FROM comments; DELETE FROM reactions;");
        let mut n = 0;
        for c in v["comments"].as_array().into_iter().flatten() {
            let ok = db.execute(
                "INSERT INTO comments(id, trip, day, reader_id, name, text, ts) VALUES (?1, ?2, ?3, -1, ?4, ?5, ?6)",
                rusqlite::params![c["id"].as_i64(), c["trip"].as_str(), c["day"].as_str(), c["name"].as_str().unwrap_or(""), c["text"].as_str().unwrap_or(""), c["ts"].as_i64().unwrap_or(0)],
            );
            n += ok.unwrap_or(0);
        }
        for (i, r) in v["reactions"].as_array().into_iter().flatten().enumerate() {
            let _ = db.execute(
                "INSERT OR IGNORE INTO reactions(trip, day, reader_id, kind, ts) VALUES (?1, ?2, ?3, ?4, ?5)",
                rusqlite::params![r["trip"].as_str(), r["day"].as_str(), -2 - i as i64, r["kind"].as_str().unwrap_or("heart"), r["ts"].as_i64().unwrap_or(0)],
            );
        }
        n
    }

    fn client(&self) -> Result<Client, (StatusCode, String)> {
        match &self.remote {
            Some((url, Some(tok))) => Ok(Client::new(url, tok)),
            Some((url, None)) => Err((StatusCode::CONFLICT, format!("no sync token for {url}: run `mini login {url}` in the terminal"))),
            None => Err((StatusCode::CONFLICT, "no server yet: run `mini login <url>` in the terminal".into())),
        }
    }
}

pub fn router(p: Arc<Preview>) -> Router {
    let own = Router::new()
        .route("/api/preview", get(status))
        .route("/api/preview/as", axum::routing::post(set_as))
        .route("/api/preview/changes", get(changes))
        .route("/api/preview/sync", get(sync_status).post(sync_start))
        .with_state(p.clone());
    own.merge(server::router(p.app.clone())).layer(axum::middleware::from_fn_with_state(p, guard))
}

fn e(c: StatusCode, m: &str) -> Response {
    (c, Json(json!({"error": m}))).into_response()
}

/// Every request: only from this computer under its own name (no DNS rebinding); POSTs to api/preview need
/// `X-Mini-Preview: 1` (a header other sites cannot send without asking); then sign in as the preview reader
/// or strip every sign-in, depending on "view as".
async fn guard(State(p): State<Arc<Preview>>, mut req: Request, next: Next) -> Response {
    let host = req.headers().get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("");
    let ok_host = [format!("127.0.0.1:{}", p.port), format!("localhost:{}", p.port), format!("[::1]:{}", p.port)];
    if !ok_host.iter().any(|h| h == host) {
        return e(StatusCode::FORBIDDEN, "the preview only answers on 127.0.0.1 / localhost");
    }
    let path = req.uri().path().to_string();
    if path.starts_with("/api/preview") && req.method() != axum::http::Method::GET && req.headers().get("x-mini-preview").map(|v| v != "1").unwrap_or(true) {
        return e(StatusCode::FORBIDDEN, "send the header X-Mini-Preview: 1");
    }
    // Any write from another web page (a form or fetch from a site open in the same browser): refused.
    let m = req.method().clone();
    if m != axum::http::Method::GET && m != axum::http::Method::HEAD {
        let origin = req.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok());
        let site = req.headers().get("sec-fetch-site").and_then(|v| v.to_str().ok());
        if origin.map(|o| o != format!("http://{host}")).unwrap_or(false) || matches!(site, Some("cross-site") | Some("same-site")) {
            return e(StatusCode::FORBIDDEN, "the preview takes no requests from other pages");
        }
    }
    // the view is set by "view as" alone: the page's own sign-in (cookie, header, ?g=) never counts
    if req.uri().query().map(has_g).unwrap_or(false) {
        return e(StatusCode::FORBIDDEN, "the preview signs in by itself; drop ?g=");
    }
    if path == "/api/auth/signout" {
        // signing out would end the preview reader's own session
        return Json(json!({"signedIn": false, "preview": true})).into_response();
    }
    let h = req.headers_mut();
    h.remove(header::AUTHORIZATION);
    h.remove(header::COOKIE);
    if p.as_guest.load(Ordering::Relaxed) {
        if let Ok(v) = HeaderValue::from_str(&format!("Reader {}", p.reader_token)) {
            h.insert(header::AUTHORIZATION, v);
        }
    }
    let mut res = next.run(req).await;
    res.headers_mut().insert("x-mini-preview", HeaderValue::from_static("1"));
    res
}

/// Is there a `g` parameter in the query, however it is written (`g=`, `%67=`)?
fn has_g(q: &str) -> bool {
    q.split('&').any(|kv| {
        let k = kv.split('=').next().unwrap_or("");
        let mut out = vec![];
        let b = k.as_bytes();
        let mut i = 0;
        while i < b.len() {
            if b[i] == b'%' && i + 2 < b.len() {
                if let Ok(x) = u8::from_str_radix(std::str::from_utf8(&b[i + 1..i + 3]).unwrap_or("zz"), 16) {
                    out.push(x);
                    i += 3;
                    continue;
                }
            }
            out.push(if b[i] == b'+' { b' ' } else { b[i] });
            i += 1;
        }
        out == b"g"
    })
}

fn last_sync(content: &Path) -> Value {
    std::fs::read(crate::local::mini_dir(content).join("sync-state.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null)
}

/// GET api/preview: for the preview bar.
async fn status(State(p): State<Arc<Preview>>) -> Response {
    let job = p.job.lock().unwrap();
    Json(json!({
        "local": true,
        "as": if p.as_guest.load(Ordering::Relaxed) { "guest" } else { "stranger" },
        "folder": p.content.file_name().map(|n| n.to_string_lossy().to_string()),
        "remote": p.remote.as_ref().map(|r| r.0.clone()),
        "signedIn": matches!(&p.remote, Some((_, Some(_)))),
        "syncing": job.running,
        "lastSync": last_sync(&p.content),
    }))
    .into_response()
}

/// POST api/preview/as {"as": "guest" | "stranger"}
async fn set_as(State(p): State<Arc<Preview>>, Json(b): Json<Value>) -> Response {
    match b["as"].as_str() {
        Some("guest") => p.as_guest.store(true, Ordering::Relaxed),
        Some("stranger") => p.as_guest.store(false, Ordering::Relaxed),
        _ => return e(StatusCode::BAD_REQUEST, "as must be guest or stranger"),
    }
    Json(json!({"as": b["as"]})).into_response()
}

fn de(q: &HashMap<String, String>) -> bool {
    q.get("lang").map(|l| l != "en").unwrap_or(true)
}

/// GET api/preview/changes[?lang=de|en]: what a sync would send (the list on the sync sheet).
async fn changes(State(p): State<Arc<Preview>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let client = match p.client() {
        Ok(c) => c,
        Err((c, m)) => return e(c, &m),
    };
    let content = p.content.clone();
    let r = tokio::task::spawn_blocking(move || {
        let mut o = Options::new(&content);
        o.dry_run = true;
        o.retry.truncate(2);
        sync::run(&client, &o, &Shared::default(), &|_| false)
    })
    .await;
    match r {
        Ok(Ok(rep)) => Json(rep.to_json(de(&q))).into_response(),
        Ok(Err(m)) => e(StatusCode::BAD_GATEWAY, &m),
        Err(_) => e(StatusCode::INTERNAL_SERVER_ERROR, "join"),
    }
}

/// POST api/preview/sync[?lang=][&yes=1]: start a sync in the background (202). Poll GET api/preview/sync.
/// More than 10 deletions are only done with yes=1 (the sheet shows them first).
async fn sync_start(State(p): State<Arc<Preview>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let client = match p.client() {
        Ok(c) => c,
        Err((c, m)) => return e(c, &m),
    };
    let prog: Shared = Arc::new(Mutex::new(Progress::default()));
    {
        let mut j = p.job.lock().unwrap();
        if j.running {
            return e(StatusCode::CONFLICT, "a sync is already running");
        }
        *j = Job { running: true, progress: Some(prog.clone()), result: None };
    }
    let (p2, lang_de, yes) = (p.clone(), de(&q), q.get("yes").map(|v| v == "1").unwrap_or(false));
    tokio::task::spawn_blocking(move || {
        let mut o = Options::new(&p2.content);
        o.yes = yes;
        // a panic must not leave the job "running" for ever
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| sync::run(&client, &o, &prog, &|_| false)));
        let v = match r {
            Ok(Ok(rep)) => rep.to_json(lang_de),
            Ok(Err(m)) => json!({"ok": false, "error": m}),
            Err(_) => json!({"ok": false, "error": "the sync stopped with an internal error; see the terminal"}),
        };
        p2.import_inbox();
        let mut j = p2.job.lock().unwrap();
        j.running = false;
        j.result = Some(v);
    });
    (StatusCode::ACCEPTED, Json(json!({"started": true}))).into_response()
}

/// GET api/preview/sync: progress of the running sync, or the result of the last one.
async fn sync_status(State(p): State<Arc<Preview>>, _h: HeaderMap) -> Response {
    let j = p.job.lock().unwrap();
    let pr = j.progress.as_ref().map(|s| {
        let s = s.lock().unwrap();
        json!({"phase": s.phase, "filesDone": s.files_done, "filesTotal": s.files_total, "bytesDone": s.bytes_done.load(Ordering::Relaxed), "bytesTotal": s.bytes_total})
    });
    Json(json!({"running": j.running, "progress": pr, "result": j.result})).into_response()
}

#[cfg(test)]
mod tests {
    #[test]
    fn finds_g_in_every_spelling() {
        for q in ["g=x", "a=1&g=x", "%67=x", "%67", "g"] {
            assert!(super::has_g(q), "{q}");
        }
        for q in ["gg=x", "a=g", "lang=de", "%6=x", ""] {
            assert!(!super::has_g(q), "{q}");
        }
    }
}
