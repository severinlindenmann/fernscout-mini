//! travel-stack: single-user read-only travel blog backend for orch publish (docker stack, store sqlite).
//! Env: HOST PORT DATA_DIR (set by orch) + MINI_SYNC_TOKEN MINI_GPS_TOKEN MINI_GUEST_CODE MINI_SECRET (see README).
mod api;
mod content;
mod media;
mod util;

use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use tower_http::services::ServeDir;

pub type Q = Query<HashMap<String, String>>;

pub struct E(pub StatusCode, pub String);
impl IntoResponse for E {
    fn into_response(self) -> Response {
        (self.0, [(header::CONTENT_TYPE, "application/json")], format!("{{\"error\":{}}}", serde_json::json!(self.1))).into_response()
    }
}
pub type Res = Result<Response, E>;
pub fn err(c: u16, m: &str) -> E {
    E(StatusCode::from_u16(c).unwrap(), m.into())
}

pub struct App {
    pub content: PathBuf,
    pub data: PathBuf,
    pub cache: PathBuf,
    pub web: PathBuf,
    pub sync_token: Option<String>,
    pub gps_token: Option<String>,
    pub guest_code: Option<String>,
    pub secret: Vec<u8>,
    pub max_file: u64,
    pub max_video: u64,
    pub weather_url: String,
    pub weather_min_secs: i64,
    pub db: Mutex<rusqlite::Connection>,
    pub trips: RwLock<HashMap<String, Arc<content::TripData>>>,
    pub cfg: Mutex<Option<(u64, Arc<Value>)>>,
    pub index: Mutex<Option<(u64, Arc<(String, String)>)>>,
    pub sha: Mutex<HashMap<String, (u64, u64, String)>>,
    pub write_lock: tokio::sync::Mutex<()>,
    pub inflight: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pub resize_sem: tokio::sync::Semaphore,
}

fn env(k: &str) -> Option<String> {
    std::env::var(k).ok().filter(|v| !v.is_empty())
}

impl App {
    pub fn new(data: PathBuf, web: PathBuf) -> Result<App, String> {
        let content = data.join("content");
        let cache = data.join("cache");
        for d in [&content, &cache] {
            std::fs::create_dir_all(d).map_err(|e| format!("cannot create {}: {e}", d.display()))?;
        }
        let db = rusqlite::Connection::open(data.join("mini.sqlite")).map_err(|e| e.to_string())?;
        Self::with_db(data, web, content, cache, db)
    }

    pub fn with_db(data: PathBuf, web: PathBuf, content: PathBuf, cache: PathBuf, db: rusqlite::Connection) -> Result<App, String> {
        db.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
             CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY, trip TEXT NOT NULL, day TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL);
             CREATE INDEX IF NOT EXISTS comments_td ON comments(trip, day);
             CREATE TABLE IF NOT EXISTS reactions(trip TEXT NOT NULL, day TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY(trip, day, name, kind));",
        ).map_err(|e| e.to_string())?;
        // Signing secret: env, else a random one kept in DATA_DIR so guest tokens survive restarts.
        let secret = match env("MINI_SECRET") {
            Some(s) => s.into_bytes(),
            None => {
                let f = data.join("secret.key");
                match std::fs::read(&f) {
                    Ok(b) if b.len() >= 32 => b,
                    _ => {
                        let b = util::random_bytes(48);
                        let _ = util::atomic_write(&f, &b);
                        b
                    }
                }
            }
        };
        let mb = |k: &str, d: u64| env(k).and_then(|v| v.parse::<u64>().ok()).unwrap_or(d) * 1024 * 1024;
        Ok(App {
            content, data, cache, web,
            sync_token: env("MINI_SYNC_TOKEN"),
            gps_token: env("MINI_GPS_TOKEN"),
            guest_code: env("MINI_GUEST_CODE"),
            secret,
            max_file: mb("MINI_MAX_FILE_MB", 25),
            max_video: mb("MINI_MAX_VIDEO_MB", 500),
            weather_url: env("MINI_WEATHER_URL").unwrap_or_else(|| "https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}&current=temperature_2m,weather_code,wind_speed_10m,is_day&timezone=auto".into()),
            weather_min_secs: env("MINI_WEATHER_MIN_SECS").and_then(|v| v.parse().ok()).unwrap_or(600),
            db: Mutex::new(db),
            trips: RwLock::new(HashMap::new()),
            cfg: Mutex::new(None),
            index: Mutex::new(None),
            sha: Mutex::new(HashMap::new()),
            write_lock: tokio::sync::Mutex::new(()),
            inflight: Mutex::new(HashMap::new()),
            resize_sem: tokio::sync::Semaphore::new(std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2).clamp(2, 6)),
        })
    }

    /// config.json, re-read when its mtime/size changes.
    pub fn config(&self) -> Arc<Value> {
        let p = self.content.join("config.json");
        let st = content::file_stamp(&p);
        let mut g = self.cfg.lock().unwrap();
        if let Some((s, v)) = g.as_ref() {
            if *s == st {
                return v.clone();
            }
        }
        let v = Arc::new(std::fs::read(&p).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Object(Default::default())));
        *g = Some((st, v.clone()));
        v
    }

    /// Parsed trip, cached; rebuilt when any of its files changed (blocking: call from spawn_blocking or tests).
    pub fn trip(&self, id: &str) -> Option<Arc<content::TripData>> {
        if !util::safe_name(id) {
            return None;
        }
        let dir = self.content.join("trips").join(id);
        if !dir.join("trip.json").is_file() {
            self.trips.write().unwrap().remove(id);
            return None;
        }
        let cfg = self.config();
        let st = content::trip_stamp(&dir, content::file_stamp(&self.content.join("config.json")));
        if let Some(t) = self.trips.read().unwrap().get(id) {
            if t.stamp == st {
                return Some(t.clone());
            }
        }
        match content::build_trip(&self.content, id, &cfg, st) {
            Ok(t) => {
                let t = Arc::new(t);
                self.trips.write().unwrap().insert(id.to_string(), t.clone());
                Some(t)
            }
            Err(e) => {
                eprintln!("trip {id}: {e}");
                None
            }
        }
    }

    /// (guest index json, public index json), cached on the combined stamp of all trips.
    pub fn index(&self) -> Arc<(String, String)> {
        use std::hash::{Hash, Hasher};
        let mut ids: Vec<String> = std::fs::read_dir(self.content.join("trips")).map(|rd| rd.flatten().filter(|e| e.path().join("trip.json").is_file()).filter_map(|e| e.file_name().into_string().ok()).collect()).unwrap_or_default();
        ids.sort();
        let trips: Vec<Arc<content::TripData>> = ids.iter().filter_map(|i| self.trip(i)).collect();
        let mut h = std::collections::hash_map::DefaultHasher::new();
        for t in &trips {
            t.stamp.hash(&mut h);
        }
        let st = h.finish();
        let mut g = self.index.lock().unwrap();
        if let Some((s, v)) = g.as_ref() {
            if *s == st {
                return v.clone();
            }
        }
        let cfg = self.config();
        let v = Arc::new((
            content::build_index(&cfg, trips.iter().map(|t| &t.index_guest).collect()),
            content::build_index(&cfg, trips.iter().filter_map(|t| t.index_public.as_ref()).collect()),
        ));
        *g = Some((st, v.clone()));
        v
    }
}

pub type S = State<Arc<App>>;

/// JSON body with ETag + 304 support. `no-cache` = always revalidate (cheap), so edits show at once.
pub fn json_resp(headers: &HeaderMap, body: String, private: bool) -> Response {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    body.hash(&mut h);
    let etag = format!("\"{:016x}-{}\"", h.finish(), body.len());
    let cc = if private { "private, no-cache" } else { "no-cache" };
    if headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()) == Some(etag.as_str()) {
        return (StatusCode::NOT_MODIFIED, [(header::ETAG, etag), (header::CACHE_CONTROL, cc.to_string())]).into_response();
    }
    (
        [(header::CONTENT_TYPE, "application/json".to_string()), (header::ETAG, etag), (header::CACHE_CONTROL, cc.to_string())],
        body,
    ).into_response()
}

async fn index_json(State(app): S, headers: HeaderMap, Query(q): Q) -> Res {
    let guest = api::guest_name(&app, &headers, &q).is_some();
    let a = app.clone();
    let idx = tokio::task::spawn_blocking(move || a.index()).await.map_err(|_| err(500, "join"))?;
    Ok(json_resp(&headers, if guest { idx.0.clone() } else { idx.1.clone() }, guest))
}

async fn trip_json(State(app): S, Path(id): Path<String>, headers: HeaderMap, Query(q): Q) -> Res {
    let id = id.strip_suffix(".json").unwrap_or(&id).to_string();
    let guest = api::guest_name(&app, &headers, &q).is_some();
    let a = app.clone();
    let t = tokio::task::spawn_blocking(move || a.trip(&id)).await.map_err(|_| err(500, "join"))?;
    let t = t.ok_or_else(|| err(404, "no such trip"))?;
    // public visitors get the same 404 for a guest-only trip as for a missing one
    let body = if guest { t.guest_json.clone() } else { t.public_json.clone().ok_or_else(|| err(404, "no such trip"))? };
    Ok(json_resp(&headers, body, guest))
}

pub fn router(app: Arc<App>) -> Router {
    let web = ServeDir::new(&app.web).append_index_html_on_directories(true);
    Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/api/index.json", get(index_json))
        .route("/api/trips/{id}", get(trip_json))
        .route("/media/{trip}/{day}/{file}", get(media::media))
        .route("/api/sync/manifest", get(api::manifest))
        .route("/api/sync/file/{*path}", get(api::sync_get).put(api::sync_put).delete(api::sync_delete))
        .route("/api/gps", post(api::gps_post))
        .route("/api/now", get(api::now))
        .route("/api/guest", post(api::guest_login))
        .route("/api/me", get(api::me))
        .route("/api/comments", get(api::comments_get).post(api::comments_post))
        .route("/api/react", post(api::react))
        .route("/api/reactions", get(api::reactions_get))
        .fallback_service(web)
        .with_state(app)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--check") {
        match api::self_check() {
            Ok(n) => println!("check ok ({n} assertions)"),
            Err(e) => {
                eprintln!("check FAILED: {e}");
                std::process::exit(1);
            }
        }
        return;
    }
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
    rt.block_on(async {
        let data = PathBuf::from(env("DATA_DIR").unwrap_or_else(|| ".data".into()));
        let web = PathBuf::from(env("WEB_DIR").unwrap_or_else(|| if PathBuf::from("/app/web").is_dir() { "/app/web".into() } else { "web".into() }));
        let app = Arc::new(App::new(data, web).unwrap_or_else(|e| {
            eprintln!("startup: {e}");
            std::process::exit(1)
        }));
        seed_demo(&app);
        let host = env("HOST").unwrap_or_else(|| "127.0.0.1".into());
        let port = env("PORT").unwrap_or_else(|| "8000".into());
        let l = tokio::net::TcpListener::bind(format!("{host}:{port}")).await.expect("cannot listen on $HOST:$PORT");
        eprintln!("listening on {host}:{port}, data {}", app.data.display());
        let shutdown = async {
            let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
            tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = term.recv() => {} }
        };
        use axum::serve::ListenerExt;
        let l = l.tap_io(|t| {
            let _ = t.set_nodelay(true);
        });
        axum::serve(l, router(app)).with_graceful_shutdown(shutdown).await.unwrap();
    });
}

/// MINI_SEED_DEMO=1: if the content folder is empty, copy the demo content shipped in the image (for a public test).
fn seed_demo(app: &App) {
    if env("MINI_SEED_DEMO").is_none() || app.content.join("config.json").exists() {
        return;
    }
    let src = PathBuf::from(env("DEMO_DIR").unwrap_or_else(|| "/app/demo-content/content".into()));
    fn copy(a: &std::path::Path, b: &std::path::Path) -> std::io::Result<()> {
        std::fs::create_dir_all(b)?;
        for e in std::fs::read_dir(a)?.flatten() {
            let to = b.join(e.file_name());
            if e.path().is_dir() { copy(&e.path(), &to)?; } else { std::fs::copy(e.path(), to)?; }
        }
        Ok(())
    }
    match copy(&src, &app.content) {
        Ok(()) => eprintln!("seeded demo content from {}", src.display()),
        Err(e) => eprintln!("demo seed failed: {e}"),
    }
}
