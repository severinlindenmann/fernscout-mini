//! End-to-end tests against the router, on a scratch copy of example/content, with an in-memory mailer and a
//! local stand-in for open-meteo. Run: cargo test
use crate::mail::{Mail, Mailer};
use crate::{router, App, Settings};
use axum::body::Body;
use axum::http::{header, HeaderMap, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

const SYNC: &str = "sync-test-token";
const GPS: &str = "gps-test-token";
const TRIP: &str = "beispielreise-2026";

static WEATHER_CALLS: AtomicUsize = AtomicUsize::new(0);

struct T {
    app: Arc<App>,
    dir: PathBuf,
    r: Router,
}

impl Drop for T {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

struct Resp {
    status: StatusCode,
    headers: HeaderMap,
    body: Vec<u8>,
}

impl Resp {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }
    fn h(&self, k: header::HeaderName) -> String {
        self.headers.get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string()
    }
}

fn copy_dir(a: &Path, b: &Path) {
    std::fs::create_dir_all(b).unwrap();
    for e in std::fs::read_dir(a).unwrap().flatten() {
        let to = b.join(e.file_name());
        if e.path().is_dir() {
            copy_dir(&e.path(), &to)
        } else {
            std::fs::copy(e.path(), to).unwrap();
        }
    }
}

/// A local HTTP server that answers like open-meteo's `current` block.
async fn weather_stub() -> String {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    let r = Router::new().route(
        "/w",
        axum::routing::get(|| async {
            WEATHER_CALLS.fetch_add(1, Ordering::SeqCst);
            axum::Json(json!({"current": {"temperature_2m": 11.5, "weather_code": 3, "wind_speed_10m": 7.2, "is_day": 1}}))
        }),
    );
    tokio::spawn(async move { axum::serve(l, r).await.unwrap() });
    format!("http://127.0.0.1:{port}/w?lat={{lat}}&lon={{lon}}")
}

async fn setup_with(f: impl FnOnce(&mut Settings)) -> T {
    static N: AtomicUsize = AtomicUsize::new(0);
    let dir = std::env::temp_dir().join(format!("mini-test-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    let _ = std::fs::remove_dir_all(&dir);
    copy_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../example/content"), &dir.join("content"));
    let mut s = Settings { sync_token: Some(SYNC.into()), gps_token: Some(GPS.into()), secret: Some("test-secret".into()), weather_url: weather_stub().await, weather_min_secs: 0, public_url: Some("https://mini.test/a/travel/".into()), max_file_mb: 1, ..Settings::default() };
    f(&mut s);
    let db = rusqlite::Connection::open_in_memory().unwrap();
    let app = Arc::new(App::with_db(dir.clone(), dir.join("web"), dir.join("content"), dir.join("cache"), db, s, Mailer::Memory(Mutex::new(vec![]))).unwrap());
    T { r: router(app.clone()), app, dir }
}

async fn setup() -> T {
    setup_with(|_| {}).await
}

impl T {
    async fn call(&self, method: &str, uri: &str, hdrs: &[(&str, &str)], body: impl Into<Body>) -> Resp {
        let mut b = Request::builder().method(method).uri(uri);
        for (k, v) in hdrs {
            b = b.header(*k, *v);
        }
        let res = self.r.clone().oneshot(b.body(body.into()).unwrap()).await.unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        let body = res.into_body().collect().await.unwrap().to_bytes().to_vec();
        Resp { status, headers, body }
    }
    async fn get(&self, uri: &str, hdrs: &[(&str, &str)]) -> Resp {
        self.call("GET", uri, hdrs, Body::empty()).await
    }
    async fn post(&self, uri: &str, hdrs: &[(&str, &str)], v: Value) -> Resp {
        let mut h = hdrs.to_vec();
        h.push(("content-type", "application/json"));
        self.call("POST", uri, &h, v.to_string()).await
    }
    fn write(&self, rel: &str, s: &str) {
        let p = self.app.content.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, s).unwrap();
    }
    fn mails(&self) -> Vec<Mail> {
        match &self.app.mailer {
            Mailer::Memory(v) => v.lock().unwrap().clone(),
            _ => vec![],
        }
    }
    /// Waits for mail number `n` (sending runs in the background).
    async fn mail(&self, n: usize) -> Option<Mail> {
        for _ in 0..100 {
            if let Some(m) = self.mails().get(n) {
                return Some(m.clone());
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        None
    }
    fn set_config(&self, f: impl FnOnce(&mut Value)) {
        let p = self.app.content.join("config.json");
        let mut v: Value = serde_json::from_slice(&std::fs::read(&p).unwrap()).unwrap();
        f(&mut v);
        std::fs::write(&p, v.to_string()).unwrap();
        // mtime granularity: make sure the cached config is seen as changed
        *self.app.cfg.lock().unwrap() = None;
    }
    /// Invite, request a code, read it from the mail, verify: returns the session token.
    async fn sign_in(&self, name: &str, email: &str) -> String {
        self.write("guests.json", &json!([email]).to_string());
        let n = self.mails().len();
        assert_eq!(self.post("/api/auth/start", &[], json!({"name": name, "email": email})).await.status, 200);
        let m = self.mail(n).await.expect("mail sent");
        let r = self.post("/api/auth/verify", &[], json!({"email": email, "code": code_of(&m)})).await;
        assert_eq!(r.status, 200, "{}", String::from_utf8_lossy(&r.body));
        r.json()["token"].as_str().unwrap().to_string()
    }
}

fn code_of(m: &Mail) -> String {
    m.subject.rsplit(' ').next().unwrap().to_string()
}

fn link_of(m: &Mail) -> String {
    let i = m.body.find("?signin=").unwrap() + 8;
    m.body[i..].split_whitespace().next().unwrap().to_string()
}

fn cookie(tok: &str) -> String {
    format!("mini_session={tok}")
}

// ---------- content ----------

#[tokio::test(flavor = "multi_thread")]
async fn trip_json_public_and_reader_views() {
    let t = setup().await;
    let idx = t.get("/api/index.json", &[]).await;
    assert_eq!(idx.status, 200);
    assert_eq!(idx.json()["trips"][0]["id"], TRIP);
    assert!(idx.json()["trips"][0].get("costTotalCHF").is_none());

    let p = t.get(&format!("/api/trips/{TRIP}.json"), &[]).await;
    assert_eq!(p.status, 200);
    assert!(p.h(header::CACHE_CONTROL).contains("no-cache"));
    let pj = p.json();
    assert_eq!(pj["entries"].as_array().unwrap().len(), 2, "day 2 of the example is guest-only");
    assert!(pj.get("costTotalCHF").is_none(), "public view hides costs");
    assert!(!String::from_utf8_lossy(&p.body).contains("tag-2-am-see"), "guest-only day and its photos hidden");

    // ETag revalidation
    let etag = p.h(header::ETAG);
    assert_eq!(t.get(&format!("/api/trips/{TRIP}.json"), &[("if-none-match", &etag)]).await.status, 304);

    let tok = t.sign_in("Anna", "anna@example.com").await;
    let g = t.get(&format!("/api/trips/{TRIP}.json"), &[("cookie", &cookie(&tok))]).await;
    assert!(g.h(header::CACHE_CONTROL).contains("private"));
    assert!(g.json()["costTotalCHF"].as_f64().is_some());
    assert_eq!(g.json()["entries"].as_array().unwrap().len(), 3);
    assert!(String::from_utf8_lossy(&g.body).contains("p2.jpg"));
    // Authorization header works too
    let g2 = t.get(&format!("/api/trips/{TRIP}.json"), &[("authorization", &format!("Reader {tok}"))]).await;
    assert_eq!(g2.body, g.body);

    assert_eq!(t.get("/api/trips/nope.json", &[]).await.status, 404);
    assert_eq!(t.get("/health", &[]).await.status, 200);
}

#[tokio::test(flavor = "multi_thread")]
async fn guest_only_trip_is_404_for_public() {
    let t = setup().await;
    let p = t.app.content.join(format!("trips/{TRIP}/trip.json"));
    let s = std::fs::read_to_string(&p).unwrap().replace("\"public\"", "\"guest\"");
    std::fs::write(&p, s).unwrap();
    assert_eq!(t.get(&format!("/api/trips/{TRIP}.json"), &[]).await.status, 404);
    let ids: Vec<Value> = t.get("/api/index.json", &[]).await.json()["trips"].as_array().unwrap().iter().map(|r| r["id"].clone()).collect();
    assert!(!ids.contains(&json!(TRIP)), "guest-only trip missing from the visitor's list: {ids:?}");
    let tok = t.sign_in("Anna", "anna@example.com").await;
    assert_eq!(t.get(&format!("/api/trips/{TRIP}.json"), &[("cookie", &cookie(&tok))]).await.status, 200);
}

// ---------- media ----------

#[tokio::test(flavor = "multi_thread")]
async fn image_variant_is_made_once_then_cached() {
    let t = setup().await;
    let url = format!("/media/{TRIP}/tag-3-heimreise/p0.jpg?w=640&v=abc");
    let a = t.get(&url, &[]).await;
    assert_eq!(a.status, 200);
    assert_eq!(a.h(header::CONTENT_TYPE), "image/jpeg");
    assert!(a.h(header::CACHE_CONTROL).contains("max-age=31536000, immutable"));
    assert!(a.h(header::CACHE_CONTROL).starts_with("public"));
    let img = image::load_from_memory(&a.body).unwrap();
    assert_eq!(img.width(), 640);
    let cached: Vec<_> = walk(&t.app.cache);
    assert_eq!(cached.len(), 1, "one variant on disk");
    let mtime = std::fs::metadata(&cached[0]).unwrap().modified().unwrap();

    let b = t.get(&url, &[]).await;
    assert_eq!(b.status, 200);
    assert_eq!(a.body, b.body);
    assert_eq!(std::fs::metadata(&cached[0]).unwrap().modified().unwrap(), mtime, "served from cache, not made again");
    assert_eq!(t.get(&url, &[("if-none-match", &a.h(header::ETAG))]).await.status, 304);

    assert_eq!(t.get(&format!("/media/{TRIP}/tag-3-heimreise/p0.jpg?w=999"), &[]).await.status, 400);
    assert_eq!(t.get(&format!("/media/{TRIP}/tag-3-heimreise/p0.jpg?w=1280&v=abc"), &[]).await.status, 200);
    assert_eq!(walk(&t.app.cache).len(), 2);
}

fn walk(d: &Path) -> Vec<PathBuf> {
    let mut out = vec![];
    for e in std::fs::read_dir(d).into_iter().flatten().flatten() {
        if e.path().is_dir() {
            out.extend(walk(&e.path()));
        } else {
            out.push(e.path());
        }
    }
    out
}

#[tokio::test(flavor = "multi_thread")]
async fn guest_only_media_and_range() {
    let t = setup().await;
    let guest_photo = format!("/media/{TRIP}/tag-2-am-see/p2.jpg?w=640");
    assert_eq!(t.get(&guest_photo, &[]).await.status, 404, "guest-only photo looks missing");
    let tok = t.sign_in("Anna", "anna@example.com").await;
    let r = t.get(&guest_photo, &[("cookie", &cookie(&tok))]).await;
    assert_eq!(r.status, 200);
    assert!(r.h(header::CACHE_CONTROL).starts_with("private"));
    assert_eq!(t.get(&format!("{guest_photo}&g={tok}"), &[]).await.status, 200, "?g= fallback");

    // original with Range (videos use the same path)
    let orig = format!("/media/{TRIP}/tag-3-heimreise/p0.jpg?v=abc");
    let r = t.get(&orig, &[("range", "bytes=0-99")]).await;
    assert_eq!(r.status, 206);
    assert_eq!(r.body.len(), 100);
    assert!(r.h(header::CONTENT_RANGE).starts_with("bytes 0-99/"));
    assert!(r.h(header::CACHE_CONTROL).contains("immutable"));

    // a video file referenced by an entry is served with Range
    let mp4 = vec![7u8; 5000];
    std::fs::write(t.app.content.join(format!("trips/{TRIP}/media/tag-3-heimreise/clip.mp4")), &mp4).unwrap();
    let e = t.app.content.join(format!("trips/{TRIP}/entries/2026-11-03-tag-3-heimreise.json"));
    let mut v: Value = serde_json::from_slice(&std::fs::read(&e).unwrap()).unwrap();
    v["media"].as_array_mut().unwrap().push(json!({"src": format!("/media/{TRIP}/tag-3-heimreise/clip.mp4"), "type": "video"}));
    std::fs::write(&e, v.to_string()).unwrap();
    let r = t.get(&format!("/media/{TRIP}/tag-3-heimreise/clip.mp4"), &[("range", "bytes=1000-1999")]).await;
    assert_eq!(r.status, 206);
    assert_eq!(r.body.len(), 1000);

    assert_eq!(t.get(&format!("/media/{TRIP}/tag-2-am-see/missing.jpg"), &[]).await.status, 404);
    assert_eq!(t.get(&format!("/media/{TRIP}/..%2f..%2fconfig.json/x"), &[]).await.status, 404);
}

// ---------- sync ----------

#[tokio::test(flavor = "multi_thread")]
async fn sync_manifest_upload_delete() {
    let t = setup().await;
    let auth = format!("Bearer {SYNC}");
    let h = [("authorization", auth.as_str())];
    assert_eq!(t.get("/api/sync/manifest", &[]).await.status, 401);
    assert_eq!(t.get("/api/sync/manifest", &[("authorization", "Bearer wrong")]).await.status, 401);
    assert_eq!(t.get("/api/sync/manifest", &[("authorization", &format!("Bearer {GPS}"))]).await.status, 401, "gps token cannot sync");
    let m = t.get("/api/sync/manifest", &h).await;
    assert_eq!(m.status, 200);
    let files = m.json()["files"].as_array().unwrap().clone();
    let paths: Vec<&str> = files.iter().map(|f| f["path"].as_str().unwrap()).collect();
    assert!(paths.contains(&"config.json"));
    assert!(paths.contains(&"gps/2026-10.jsonl"));
    assert!(paths.iter().any(|p| p.ends_with("tag-2-am-see/p0.jpg")));
    let cfg = files.iter().find(|f| f["path"] == "config.json").unwrap();
    assert_eq!(cfg["sha256"].as_str().unwrap(), crate::util::sha_hex(&std::fs::read(t.app.content.join("config.json")).unwrap()));

    // a new day goes live the moment its file lands
    let day = json!({"title": "Tag 4", "date": "2026-11-04", "content": "Neu.", "status": "published"}).to_string();
    let sha = crate::util::sha_hex(day.as_bytes());
    let path = format!("/api/sync/file/trips/{TRIP}/entries/2026-11-04-tag-4.json");
    let r = t.call("PUT", &path, &[h[0], ("x-sha256", &sha)], day.clone()).await;
    assert_eq!(r.status, 200, "{}", String::from_utf8_lossy(&r.body));
    assert_eq!(r.json()["sha256"], sha);
    assert_eq!(t.get(&format!("/api/trips/{TRIP}.json"), &[]).await.json()["entries"].as_array().unwrap().len(), 3);
    assert_eq!(t.get(&path, &h).await.body, day.as_bytes());

    // wrong checksum: refused, nothing left behind
    let bad = format!("/api/sync/file/trips/{TRIP}/entries/bad.json");
    assert_eq!(t.call("PUT", &bad, &[h[0], ("x-sha256", "00")], "x").await.status, 422);
    assert!(!t.app.content.join(format!("trips/{TRIP}/entries/bad.json")).exists());
    assert!(walk(&t.app.content).iter().all(|p| !p.file_name().unwrap().to_string_lossy().starts_with(".tmp")));

    // path rules
    assert_eq!(t.call("PUT", "/api/sync/file/mini.sqlite", &h, "x").await.status, 403);
    assert_eq!(t.call("PUT", "/api/sync/file/cache/x.jpg", &h, "x").await.status, 403);
    assert_eq!(t.call("PUT", "/api/sync/file/trips/../../x", &h, "x").await.status, 400);
    assert_eq!(t.call("PUT", "/api/sync/file/trips/%2e%2e/x", &h, "x").await.status, 400);
    assert_eq!(t.call("PUT", "/api/sync/file/trips/a/.hidden", &h, "x").await.status, 400);
    assert_eq!(t.call("PUT", "/api/sync/file/guests.json", &h, "[]").await.status, 200, "invite list syncs");

    // size limit (test server: 1 MB)
    let big = vec![b'x'; 1024 * 1024 + 10];
    assert_eq!(t.call("PUT", &format!("/api/sync/file/trips/{TRIP}/big.bin"), &h, big).await.status, 413);

    // delete
    assert_eq!(t.call("DELETE", &path, &h, Body::empty()).await.status, 200);
    assert_eq!(t.call("DELETE", &path, &h, Body::empty()).await.status, 404);
    assert_eq!(t.get(&format!("/api/trips/{TRIP}.json"), &[]).await.json()["entries"].as_array().unwrap().len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn sync_disabled_without_token() {
    let t = setup_with(|s| s.sync_token = None).await;
    assert_eq!(t.get("/api/sync/manifest", &[("authorization", "Bearer x")]).await.status, 503);
}

#[tokio::test(flavor = "multi_thread")]
async fn sync_merges_gps_and_weather_logs() {
    let t = setup().await;
    let auth = format!("Bearer {SYNC}");
    let h = [("authorization", auth.as_str())];
    // the laptop has one point the server does not have, and an older copy of one it has
    let laptop = "[1793000000, 46.95, 7.45]\n[1793000300, 46.951, 7.451, \"bike\"]\n";
    let r = t.call("PUT", "/api/sync/file/gps/2026-10.jsonl", &h, laptop).await;
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["merged"], true);
    assert_eq!(r.json()["added"], 1);
    let back = String::from_utf8(t.get("/api/sync/file/gps/2026-10.jsonl", &h).await.body).unwrap();
    let ts: Vec<i64> = back.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()[0].as_i64().unwrap()).collect();
    assert!(ts.windows(2).all(|w| w[0] < w[1]), "sorted by time");
    assert!(ts.contains(&1793000300) && ts.contains(&1793000600), "both sides kept");
    // weather now.json: the newer one wins
    t.write("weather/now.json", &json!({"t": 2000, "temp": 5}).to_string());
    t.call("PUT", "/api/sync/file/weather/now.json", &h, json!({"t": 1000, "temp": 1}).to_string()).await;
    assert_eq!(serde_json::from_slice::<Value>(&t.get("/api/sync/file/weather/now.json", &h).await.body).unwrap()["t"], 2000);
}

// ---------- GPS + weather ----------

#[tokio::test(flavor = "multi_thread")]
async fn gps_upload_appends_and_fetches_weather() {
    let t = setup().await;
    let body = |v: Value| v.to_string();
    assert_eq!(t.call("POST", "/api/gps", &[("content-type", "application/json")], body(json!([]))).await.status, 401);
    assert_eq!(t.call("POST", "/api/gps", &[("content-type", "application/json"), ("authorization", &format!("Bearer {SYNC}"))], body(json!([]))).await.status, 401, "sync token cannot post GPS");
    let now = crate::util::now_secs();
    let fixes = json!([[now - 100, 47.5, 8.5, "car", 420], [now - 50, 47.51, 8.51], [1, 0, 0], [now - 100, 47.5, 8.5, "car", 420], [now, 999, 8.5]]);
    let before = WEATHER_CALLS.load(Ordering::SeqCst);
    let r = t.call("POST", "/api/gps", &[("content-type", "application/json"), ("authorization", &format!("Bearer {GPS}"))], body(fixes)).await;
    assert_eq!(r.status, 200);
    assert_eq!(r.json(), json!({"accepted": 3, "rejected": 2, "added": 2}));
    let month = crate::util::year_month(now - 50);
    let log = std::fs::read_to_string(t.app.content.join(format!("gps/{month}.jsonl"))).unwrap();
    assert!(log.contains("\"car\",420"));
    // weather for the newest point lands in weather/now.json and the month log
    let now_json = t.app.content.join("weather/now.json");
    for _ in 0..150 {
        if now_json.exists() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let w: Value = serde_json::from_slice(&std::fs::read(&now_json).expect("weather/now.json written")).unwrap();
    assert_eq!(w["t"], now - 50);
    assert_eq!(w["temp"], 11.5);
    assert!(WEATHER_CALLS.load(Ordering::SeqCst) > before);
    assert!(std::fs::read_to_string(t.app.content.join(format!("weather/{month}.jsonl"))).unwrap().contains("11.5"));
    // the laptop sees them through the manifest
    let m = t.get("/api/sync/manifest", &[("authorization", &format!("Bearer {SYNC}"))]).await.json();
    assert!(m["files"].as_array().unwrap().iter().any(|f| f["path"] == "weather/now.json"));
}

#[tokio::test(flavor = "multi_thread")]
async fn now_is_delayed_and_needs_sign_in() {
    let t = setup().await;
    assert_eq!(t.get("/api/now", &[]).await.status, 401);
    let tok = t.sign_in("Anna", "anna@example.com").await;
    let now = crate::util::now_secs();
    let ym = crate::util::year_month(now);
    t.write(&format!("gps/{ym}.jsonl"), &format!("[{}, 47.123, 8.456]\n[{}, 48.0, 9.0]\n", now - 7 * 3600, now - 60));
    let r = t.get("/api/now", &[("cookie", &cookie(&tok))]).await.json();
    assert_eq!(r["t"], now - 7 * 3600, "the point 6 h ago, not the live one");
    assert_eq!(r["lat"], 47.12, "snapped to the town grid");
}

// ---------- sign-in ----------

#[tokio::test(flavor = "multi_thread")]
async fn sign_in_with_code() {
    let t = setup().await;
    t.write("guests.json", &json!(["anna@example.com"]).to_string());
    let r = t.post("/api/auth/start", &[], json!({"name": " Anna ", "email": "Anna@Example.com", "lang": "en"})).await;
    assert_eq!(r.status, 200);
    assert_eq!(r.json(), json!({"sent": true, "expiresIn": 900}));
    let m = t.mail(0).await.unwrap();
    assert_eq!(m.to, "anna@example.com");
    assert!(m.subject.starts_with("Your sign-in code: "));
    let code = code_of(&m);
    assert_eq!(code.len(), 6);
    assert!(code.chars().all(|c| c.is_ascii_digit()));
    assert!(m.body.contains("https://mini.test/a/travel/?signin="));
    assert!(m.body.contains("Hi Anna"));

    let wrong = if code == "000000" { "111111" } else { "000000" };
    assert_eq!(t.post("/api/auth/verify", &[], json!({"email": "anna@example.com", "code": wrong})).await.status, 401);
    let ok = t.post("/api/auth/verify", &[], json!({"email": "anna@example.com", "code": code})).await;
    assert_eq!(ok.status, 200);
    let tok = ok.json()["token"].as_str().unwrap().to_string();
    let set = ok.h(header::SET_COOKIE);
    assert!(set.contains("Max-Age=31536000") && set.contains("HttpOnly") && set.contains("Secure"), "{set}");
    assert!(set.contains("Path=/a/travel/;"), "cookie limited to the app's own path: {set}");
    let exp = ok.json()["expires"].as_i64().unwrap();
    assert!((exp - crate::util::now_secs() - 365 * 86400).abs() < 10);
    // one use
    assert_eq!(t.post("/api/auth/verify", &[], json!({"email": "anna@example.com", "code": code})).await.status, 401);

    let me = t.get("/api/me", &[("cookie", &cookie(&tok))]).await.json();
    assert_eq!(me["signedIn"], true);
    assert_eq!(me["name"], "Anna");
    assert_eq!(t.get("/api/me", &[]).await.json()["signedIn"], false);

    // sign out ends the session
    assert_eq!(t.post("/api/auth/signout", &[("cookie", &cookie(&tok))], json!({})).await.status, 200);
    assert_eq!(t.get("/api/me", &[("cookie", &cookie(&tok))]).await.json()["signedIn"], false);
}

#[tokio::test(flavor = "multi_thread")]
async fn sign_in_with_link_once() {
    let t = setup().await;
    t.write("guests.json", &json!({"guests": [{"email": "bela@example.com", "name": "Béla"}]}).to_string());
    t.post("/api/auth/start", &[], json!({"name": "Béla", "email": "bela@example.com", "lang": "hu"})).await;
    let m = t.mail(0).await.unwrap();
    assert!(m.subject.starts_with("Belépési kód"));
    let link = link_of(&m);
    let r = t.post("/api/auth/link", &[], json!({"token": link})).await;
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["name"], "Béla");
    assert_eq!(t.post("/api/auth/link", &[], json!({"token": link})).await.status, 401, "one use");
    // the code from the same mail is used up too
    assert_eq!(t.post("/api/auth/verify", &[], json!({"email": "bela@example.com", "code": code_of(&m)})).await.status, 401);
    assert_eq!(t.post("/api/auth/link", &[], json!({"token": "nope"})).await.status, 401);
}

#[tokio::test(flavor = "multi_thread")]
async fn five_wrong_tries_lock_the_code() {
    let t = setup().await;
    t.write("guests.json", &json!(["anna@example.com"]).to_string());
    t.post("/api/auth/start", &[], json!({"name": "Anna", "email": "anna@example.com"})).await;
    let code = code_of(&t.mail(0).await.unwrap());
    let wrong = if code == "000000" { "111111" } else { "000000" };
    for _ in 0..5 {
        assert_eq!(t.post("/api/auth/verify", &[], json!({"email": "anna@example.com", "code": wrong})).await.status, 401);
    }
    assert_eq!(t.post("/api/auth/verify", &[], json!({"email": "anna@example.com", "code": code})).await.status, 401, "locked after 5 wrong tries");
    // someone guessing codes cannot kill the mailed link
    assert_eq!(t.post("/api/auth/link", &[], json!({"token": link_of(&t.mail(0).await.unwrap())})).await.status, 200);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_request_does_not_void_the_first_code() {
    let t = setup().await;
    t.write("guests.json", &json!(["anna@example.com"]).to_string());
    t.post("/api/auth/start", &[], json!({"name": "Anna", "email": "anna@example.com"})).await;
    t.post("/api/auth/start", &[], json!({"name": "Anna", "email": "anna@example.com"})).await;
    let first = t.mail(0).await.unwrap();
    t.mail(1).await.unwrap();
    assert_eq!(t.post("/api/auth/verify", &[], json!({"email": "anna@example.com", "code": code_of(&first)})).await.status, 200);
}

#[tokio::test(flavor = "multi_thread")]
async fn dropping_an_address_from_guests_json_stops_new_sign_ins() {
    let t = setup().await;
    t.sign_in("Anna", "anna@example.com").await;
    t.write("guests.json", "[]");
    let n = t.mails().len();
    t.post("/api/auth/start", &[], json!({"name": "Anna", "email": "anna@example.com"})).await;
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(t.mails().len(), n, "no mail once the invite is gone");
}

#[tokio::test(flavor = "multi_thread")]
async fn public_view_leaks_nothing_from_guest_days() {
    let t = setup().await;
    // day 2 (guest) gets its own country and is the trip cover
    let e = t.app.content.join(format!("trips/{TRIP}/entries/2026-11-02-tag-2-am-see.json"));
    let mut v: Value = serde_json::from_slice(&std::fs::read(&e).unwrap()).unwrap();
    v["countryCode"] = json!("HU");
    std::fs::write(&e, v.to_string()).unwrap();
    let tp = t.app.content.join(format!("trips/{TRIP}/trip.json"));
    let mut tj: Value = serde_json::from_slice(&std::fs::read(&tp).unwrap()).unwrap();
    tj["cover"] = json!(format!("/media/{TRIP}/tag-2-am-see/p0.jpg"));
    std::fs::write(&tp, tj.to_string()).unwrap();
    let p = t.get(&format!("/api/trips/{TRIP}.json"), &[]).await;
    let body = String::from_utf8_lossy(&p.body).to_string();
    assert!(!body.contains("2026-11-02"), "no track piece or entry of the guest day");
    assert!(!body.contains("tag-2-am-see"), "no guest photo, also not as cover");
    assert!(!body.contains("\"HU\""), "no country of the guest day");
    assert!(p.json()["cover"].as_str().unwrap().starts_with("media/"));
    let idx = String::from_utf8_lossy(&t.get("/api/index.json", &[]).await.body).to_string();
    assert!(!idx.contains("HU") && !idx.contains("tag-2-am-see"));
    // a reader still sees all of it
    let tok = t.sign_in("Anna", "anna@example.com").await;
    let g = String::from_utf8_lossy(&t.get(&format!("/api/trips/{TRIP}.json"), &[("cookie", &cookie(&tok))]).await.body).to_string();
    assert!(g.contains("2026-11-02") && g.contains("\"HU\""));
}

#[tokio::test(flavor = "multi_thread")]
async fn unknown_visibility_values_count_as_guest() {
    let t = setup().await;
    let e = t.app.content.join(format!("trips/{TRIP}/entries/2026-11-03-tag-3-heimreise.json"));
    let mut v: Value = serde_json::from_slice(&std::fs::read(&e).unwrap()).unwrap();
    v["media"][0]["visibility"] = json!("Guest");
    v["media"][1]["visibility"] = json!("public");
    std::fs::write(&e, v.to_string()).unwrap();
    let body = String::from_utf8_lossy(&t.get(&format!("/api/trips/{TRIP}.json"), &[]).await.body).to_string();
    assert!(!body.contains("tag-3-heimreise/p0.jpg"), "a typo never makes a photo public");
    assert!(body.contains("tag-3-heimreise/p1.jpg"));
    let tp = t.app.content.join(format!("trips/{TRIP}/trip.json"));
    std::fs::write(&tp, std::fs::read_to_string(&tp).unwrap().replace("\"public\"", "\"friends\"")).unwrap();
    assert_eq!(t.get(&format!("/api/trips/{TRIP}.json"), &[]).await.status, 404);
}

#[tokio::test(flavor = "multi_thread")]
async fn manifest_lists_guests_json() {
    let t = setup().await;
    t.write("guests.json", "[]");
    let m = t.get("/api/sync/manifest", &[("authorization", &format!("Bearer {SYNC}"))]).await.json();
    assert!(m["files"].as_array().unwrap().iter().any(|f| f["path"] == "guests.json"));
}

#[tokio::test(flavor = "multi_thread")]
async fn codes_expire_after_15_minutes() {
    let t = setup().await;
    t.write("guests.json", &json!(["anna@example.com"]).to_string());
    t.post("/api/auth/start", &[], json!({"name": "Anna", "email": "anna@example.com"})).await;
    let m = t.mail(0).await.unwrap();
    t.app.db.lock().unwrap().execute("UPDATE signin_codes SET expires = expires - 901", []).unwrap();
    assert_eq!(t.post("/api/auth/verify", &[], json!({"email": "anna@example.com", "code": code_of(&m)})).await.status, 401);
    assert_eq!(t.post("/api/auth/link", &[], json!({"token": link_of(&m)})).await.status, 401);
}

#[tokio::test(flavor = "multi_thread")]
async fn five_codes_per_address_per_hour_same_for_unknown() {
    let t = setup().await;
    t.write("guests.json", &json!(["anna@example.com"]).to_string());
    for email in ["anna@example.com", "stranger@example.com"] {
        for _ in 0..5 {
            assert_eq!(t.post("/api/auth/start", &[], json!({"name": "X", "email": email})).await.status, 200);
        }
        assert_eq!(t.post("/api/auth/start", &[], json!({"name": "X", "email": email})).await.status, 429, "{email}");
    }
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(t.mails().len(), 5, "only the invited address got mail");
}

#[tokio::test(flavor = "multi_thread")]
async fn global_mail_cap() {
    let t = setup_with(|s| s.mail_per_hour = 2).await;
    t.set_config(|c| c["guest"] = json!({"allow": "anyone"}));
    for i in 0..2 {
        assert_eq!(t.post("/api/auth/start", &[], json!({"name": "X", "email": format!("p{i}@example.com")})).await.status, 200);
    }
    assert_eq!(t.post("/api/auth/start", &[], json!({"name": "X", "email": "p9@example.com"})).await.status, 429);
}

#[tokio::test(flavor = "multi_thread")]
async fn invited_mode_unknown_address_gets_same_answer_and_can_be_approved() {
    let t = setup().await;
    let known = t.sign_in("Anna", "anna@example.com").await;
    let _ = known;
    let a = t.post("/api/auth/start", &[], json!({"name": "Anna", "email": "anna@example.com"})).await;
    let b = t.post("/api/auth/start", &[], json!({"name": "Eve", "email": "eve@example.com"})).await;
    assert_eq!((a.status, a.body.clone()), (b.status, b.body.clone()), "no address probing");
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert!(t.mails().iter().all(|m| m.to != "eve@example.com"));
    // guessing a code for an address that got no mail never works
    for c in ["000000", "123456"] {
        assert_eq!(t.post("/api/auth/verify", &[], json!({"email": "eve@example.com", "code": c})).await.status, 401);
    }
    // the owner sees the request and approves it
    let sync = format!("Bearer {SYNC}");
    assert_eq!(t.get("/api/readers", &[]).await.status, 401);
    let list = t.get("/api/readers", &[("authorization", &sync)]).await.json();
    assert_eq!(list["allow"], "invited");
    let eve = list["readers"].as_array().unwrap().iter().find(|r| r["email"] == "eve@example.com").unwrap().clone();
    assert_eq!(eve["status"], "pending");
    assert_eq!(eve["name"], "Eve");
    assert_eq!(t.post("/api/readers/approve", &[("authorization", &sync)], json!({"email": "eve@example.com"})).await.status, 200);
    let n = t.mails().len();
    t.post("/api/auth/start", &[], json!({"name": "Eve", "email": "eve@example.com"})).await;
    let m = t.mail(n).await.expect("approved address gets mail");
    assert_eq!(t.post("/api/auth/verify", &[], json!({"email": "eve@example.com", "code": code_of(&m)})).await.status, 200);
}

#[tokio::test(flavor = "multi_thread")]
async fn anyone_mode_lets_any_address_in() {
    let t = setup().await;
    t.set_config(|c| c["guest"] = json!({"allow": "anyone", "sessionDays": 30}));
    assert_eq!(t.get("/api/me", &[]).await.json()["allow"], "anyone");
    t.post("/api/auth/start", &[], json!({"name": "Zoe", "email": "zoe@example.org"})).await;
    let m = t.mail(0).await.expect("mail to anyone");
    let r = t.post("/api/auth/verify", &[], json!({"email": "zoe@example.org", "code": code_of(&m)})).await;
    assert_eq!(r.status, 200);
    assert!(r.h(header::SET_COOKIE).contains(&format!("Max-Age={}", 30 * 86400)));
}

#[tokio::test(flavor = "multi_thread")]
async fn removing_a_reader_ends_their_session() {
    let t = setup().await;
    let tok = t.sign_in("Anna", "anna@example.com").await;
    let c = cookie(&tok);
    assert_eq!(t.get("/api/me", &[("cookie", &c)]).await.json()["signedIn"], true);
    let r = t.call("DELETE", "/api/readers/anna@example.com", &[("authorization", &format!("Bearer {SYNC}"))], Body::empty()).await;
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["sessionsEnded"], 1);
    assert_eq!(t.get("/api/me", &[("cookie", &c)]).await.json()["signedIn"], false);
    assert_eq!(t.get(&format!("/media/{TRIP}/tag-2-am-see/p2.jpg"), &[("cookie", &c)]).await.status, 404);
    // a removed address gets the usual answer but no mail, even though it is in guests.json
    let n = t.mails().len();
    assert_eq!(t.post("/api/auth/start", &[], json!({"name": "Anna", "email": "anna@example.com"})).await.status, 200);
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(t.mails().len(), n);
}

#[tokio::test(flavor = "multi_thread")]
async fn expired_session_greets_by_name() {
    let t = setup().await;
    let tok = t.sign_in("Anna", "anna@example.com").await;
    let (sid, _) = crate::auth::verify_session(&t.app.secret, &tok).unwrap();
    let past = crate::util::now_secs() - 10;
    t.app.db.lock().unwrap().execute("UPDATE sessions SET expires = ?1 WHERE id = ?2", rusqlite::params![past, sid]).unwrap();
    let old = crate::auth::sign_session(&t.app.secret, &sid, past);
    let me = t.get("/api/me", &[("cookie", &cookie(&old))]).await.json();
    assert_eq!(me, json!({"signedIn": false, "expired": true, "name": "Anna", "email": "anna@example.com", "allow": "invited"}));
    // a forged token gets nothing
    let forged = crate::auth::sign_session(b"other", &sid, past);
    assert_eq!(t.get("/api/me", &[("cookie", &cookie(&forged))]).await.json(), json!({"signedIn": false, "allow": "invited"}));
}

#[tokio::test(flavor = "multi_thread")]
async fn bad_sign_in_input() {
    let t = setup().await;
    for b in [json!({"name": "A", "email": "nope"}), json!({"name": "", "email": "a@b.ch"}), json!({"name": "A", "email": "a b@c.ch"}), json!({"name": "A", "email": "a@b"})] {
        assert_eq!(t.post("/api/auth/start", &[], b.clone()).await.status, 400, "{b}");
    }
}

// ---------- comments and reactions ----------

#[tokio::test(flavor = "multi_thread")]
async fn comments_and_reactions() {
    let t = setup().await;
    let day = "2026-11-02-tag-2-am-see";
    assert_eq!(t.get(&format!("/api/comments?trip={TRIP}"), &[]).await.status, 401);
    assert_eq!(t.post("/api/comments", &[], json!({"trip": TRIP, "day": day, "text": "Hi"})).await.status, 401);
    let anna = cookie(&t.sign_in("Anna", "anna@example.com").await);
    let bela = cookie(&t.sign_in("Béla", "bela@example.com").await);

    let c = t.post("/api/comments", &[("cookie", &anna)], json!({"trip": TRIP, "day": day, "text": "<b>Schön</b>", "name": "Fake"})).await;
    assert_eq!(c.status, 200);
    assert_eq!(c.json()["name"], "Anna", "the name is the signed-in reader's");
    let id = c.json()["id"].as_i64().unwrap();
    assert_eq!(t.post("/api/comments", &[("cookie", &anna)], json!({"trip": TRIP, "day": "nope", "text": "x"})).await.status, 404);
    assert_eq!(t.post("/api/comments", &[("cookie", &anna)], json!({"trip": TRIP, "day": day, "text": "  "})).await.status, 400);

    let list = t.get(&format!("/api/comments?trip={TRIP}&day={day}"), &[("cookie", &bela)]).await.json();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["text"], "<b>Schön</b>", "stored raw, the page escapes it");
    assert_eq!(list[0]["mine"], false);
    assert!(list[0].get("email").is_none(), "e-mail never shown to other readers");

    // only the author or the owner deletes
    assert_eq!(t.call("DELETE", &format!("/api/comments/{id}"), &[("cookie", &bela)], Body::empty()).await.status, 404);

    // reactions toggle per reader
    let r = t.post("/api/react", &[("cookie", &anna)], json!({"trip": TRIP, "day": day})).await.json();
    assert_eq!(r, json!({"day": day, "heart": 1, "mine": true, "names": ["Anna"]}));
    t.post("/api/react", &[("cookie", &bela)], json!({"trip": TRIP, "day": day})).await;
    let all = t.get(&format!("/api/reactions?trip={TRIP}"), &[("cookie", &anna)]).await.json();
    assert_eq!(all[day], json!({"heart": 2, "mine": true, "names": ["Anna", "Béla"]}));
    let r = t.post("/api/react", &[("cookie", &anna)], json!({"trip": TRIP, "day": day})).await.json();
    assert_eq!(r["heart"], 1);
    assert_eq!(r["mine"], false);
    assert_eq!(t.post("/api/react", &[("cookie", &anna)], json!({"trip": TRIP, "day": day, "kind": "thumbs"})).await.status, 400);

    // the laptop's read-only copy
    let inbox = t.get("/api/sync/inbox", &[("authorization", &format!("Bearer {SYNC}"))]).await.json();
    assert_eq!(inbox["comments"].as_array().unwrap().len(), 1);
    assert_eq!(inbox["reactions"][0]["name"], "Béla");
    assert_eq!(t.get("/api/sync/inbox", &[("cookie", &anna)]).await.status, 401);

    assert_eq!(t.call("DELETE", &format!("/api/comments/{id}"), &[("cookie", &anna)], Body::empty()).await.status, 200);

    // turned off in config
    t.set_config(|c| c["guest"] = json!({"comments": false, "reactions": false}));
    assert_eq!(t.post("/api/comments", &[("cookie", &anna)], json!({"trip": TRIP, "day": day, "text": "x"})).await.status, 403);
    assert_eq!(t.post("/api/react", &[("cookie", &anna)], json!({"trip": TRIP, "day": day})).await.status, 403);
}

// ---------- plan, figures, routes, photo hearts (FERN-27) ----------

const OLD: &str = "probereise-2025";
const BELLINZONA: [f64; 2] = [46.195, 9.024]; // the guest-only day of the earlier example trip

fn set_json(t: &T, rel: &str, f: impl FnOnce(&mut Value)) {
    let p = t.app.content.join(rel);
    let mut v: Value = serde_json::from_slice(&std::fs::read(&p).unwrap()).unwrap();
    f(&mut v);
    std::fs::write(&p, v.to_string()).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn plan_is_guest_only_unless_made_public() {
    let t = setup().await;
    // the example plan has no visibility and config says guest: readers only
    assert_eq!(t.get("/api/index.json", &[]).await.json()["plan"], false);
    let p = t.get("/api/plan.json", &[]).await;
    assert_eq!(p.status, 404);
    assert!(!String::from_utf8_lossy(&p.body).contains("Lyon"));
    let anna = cookie(&t.sign_in("Anna", "anna@example.com").await);
    assert_eq!(t.get("/api/index.json", &[("cookie", &anna)]).await.json()["plan"], true);
    let g = t.get("/api/plan.json", &[("cookie", &anna)]).await;
    assert_eq!(g.status, 200);
    assert!(g.h(header::CACHE_CONTROL).contains("private"));
    let gj = g.json();
    assert_eq!(gj["vis"], "guest");
    assert_eq!(gj["stops"].as_array().unwrap().len(), 6);
    assert_eq!(gj["options"].as_array().unwrap().len(), 2);
    assert_eq!(gj["stops"][0], json!({"c": "FR", "n": "Lyon", "lat": 45.76, "lon": 4.84, "d": 3, "from": "03-01", "to": "03-03", "tx": 13.1, "tn": 3.2, "rain": 30, "sun": 5.6}));
    assert!(!String::from_utf8_lossy(&g.body).contains("_comment"), "only the known fields go out");

    // made public: visitors get it, without the stops and options that stay guest-only
    set_json(&t, "plan.json", |v| v["visibility"] = json!("public"));
    let p = t.get("/api/plan.json", &[]).await;
    assert_eq!(p.status, 200);
    assert_eq!(p.h(header::CACHE_CONTROL), "no-cache");
    let pj = p.json();
    assert_eq!(pj["vis"], "public");
    assert_eq!(pj["stops"].as_array().unwrap().len(), 5);
    assert_eq!(pj["options"].as_array().unwrap().len(), 1);
    let body = String::from_utf8_lossy(&p.body);
    assert!(!body.contains("Rom\"") && !body.contains("Sardinien") && !body.contains("visibility"), "{body}");
    assert_eq!(t.get("/api/index.json", &[]).await.json()["plan"], true);
    assert_eq!(t.get("/api/plan.json", &[("cookie", &anna)]).await.json()["stops"].as_array().unwrap().len(), 6);

    // a typo is guest, as for trips
    set_json(&t, "plan.json", |v| v["visibility"] = json!("Public"));
    assert_eq!(t.get("/api/plan.json", &[]).await.status, 404);
    assert_eq!(t.get("/api/index.json", &[]).await.json()["plan"], false);

    // a bare list of stops works; a missing or broken file is no plan
    t.write("plan.json", &json!([{"n": "A", "lat": 1.0, "lon": 2.0}, {"n": "no position"}]).to_string());
    let g = t.get("/api/plan.json", &[("cookie", &anna)]).await.json();
    assert_eq!(g["stops"], json!([{"n": "A", "lat": 1.0, "lon": 2.0}]));
    assert_eq!(g["options"], json!([]));
    t.write("plan.json", "{not json");
    assert_eq!(t.get("/api/plan.json", &[("cookie", &anna)]).await.status, 404);
    assert_eq!(t.get("/api/index.json", &[("cookie", &anna)]).await.json()["plan"], false);
    std::fs::remove_file(t.app.content.join("plan.json")).unwrap();
    assert_eq!(t.get("/api/plan.json", &[("cookie", &anna)]).await.status, 404);
}

#[tokio::test(flavor = "multi_thread")]
async fn plan_json_syncs() {
    let t = setup().await;
    let auth = format!("Bearer {SYNC}");
    let m = t.get("/api/sync/manifest", &[("authorization", &auth)]).await.json();
    assert!(m["files"].as_array().unwrap().iter().any(|f| f["path"] == "plan.json"));
    let r = t.call("PUT", "/api/sync/file/plan.json", &[("authorization", &auth)], json!({"visibility": "public", "stops": [{"n": "Neu", "lat": 1, "lon": 2}]}).to_string()).await;
    assert_eq!(r.status, 200, "{}", String::from_utf8_lossy(&r.body));
    assert_eq!(t.get("/api/plan.json", &[]).await.json()["stops"][0]["n"], "Neu", "a synced plan shows at once");
}

#[tokio::test(flavor = "multi_thread")]
async fn figures_follow_the_trip() {
    let t = setup().await;
    let tj = t.get(&format!("/api/trips/{TRIP}.json"), &[]).await.json();
    let f = tj["figures"].as_str().unwrap().to_string();
    assert!(f.starts_with(&format!("figures/{TRIP}.svg?v=")), "{f}");
    let r = t.get(&format!("/{f}"), &[]).await;
    assert_eq!(r.status, 200);
    assert_eq!(r.h(header::CONTENT_TYPE), "image/svg+xml");
    assert_eq!(r.h(header::CACHE_CONTROL), "public, max-age=31536000, immutable");
    assert!(r.h(header::CONTENT_SECURITY_POLICY).contains("sandbox"));
    assert_eq!(r.h(header::X_CONTENT_TYPE_OPTIONS), "nosniff");
    assert!(String::from_utf8_lossy(&r.body).starts_with("<svg"));
    let etag = r.h(header::ETAG);
    assert_eq!(t.get(&format!("/figures/{TRIP}.svg"), &[("if-none-match", &etag)]).await.status, 304);
    // a trip without its own drawing gets the default party
    let old = t.get(&format!("/api/trips/{OLD}.json"), &[]).await.json();
    assert!(old["figures"].as_str().unwrap().starts_with("figures/party-default.svg?v="));
    assert_eq!(t.get("/figures/party-default.svg", &[]).await.status, 200);
    // trip.json can name a drawing shared with another trip
    set_json(&t, &format!("trips/{OLD}/trip.json"), |v| v["figures"] = json!("beispielreise-2026.svg"));
    assert!(t.get(&format!("/api/trips/{OLD}.json"), &[]).await.json()["figures"].as_str().unwrap().starts_with(&format!("figures/{TRIP}.svg?v=")));
    set_json(&t, &format!("trips/{OLD}/trip.json"), |v| v["figures"] = json!("../config.json"));
    assert!(t.get(&format!("/api/trips/{OLD}.json"), &[]).await.json()["figures"].as_str().unwrap().starts_with("figures/party-default.svg"), "a bad name falls back");

    // only .svg, only plain names, only files a trip shows
    t.write("figures/someone.json", "{\"secret\": 1}");
    t.write("figures/unused.svg", "<svg/>");
    for u in ["/figures/someone.json", "/figures/unused.svg", "/figures/nope.svg", "/figures/..%2fconfig.json", "/figures/.hidden.svg", "/figures/"] {
        let r = t.get(u, &[]).await;
        assert_eq!(r.status, 404, "{u}");
        assert!(!String::from_utf8_lossy(&r.body).contains("secret"), "{u}");
    }

    // a guest-only trip: its drawing is for readers only, with the same 404 as a missing file
    set_json(&t, &format!("trips/{OLD}/trip.json"), |v| { v.as_object_mut().unwrap().remove("figures"); });
    set_json(&t, &format!("trips/{TRIP}/trip.json"), |v| v["visibility"] = json!("guest"));
    let r = t.get(&format!("/figures/{TRIP}.svg"), &[]).await;
    assert_eq!(r.status, 404);
    assert_eq!(r.body, t.get("/figures/nope.svg", &[]).await.body);
    let anna = cookie(&t.sign_in("Anna", "anna@example.com").await);
    let g = t.get(&format!("/figures/{TRIP}.svg?v=x"), &[("cookie", &anna)]).await;
    assert_eq!(g.status, 200);
    assert!(g.h(header::CACHE_CONTROL).starts_with("private"));
    assert_eq!(t.get("/figures/unused.svg", &[("cookie", &anna)]).await.status, 404, "readers too get only what a trip shows");
}

#[tokio::test(flavor = "multi_thread")]
async fn routes_in_the_index_follow_the_visitor_rule() {
    let t = setup().await;
    let row = |v: &Value, id: &str| v["trips"].as_array().unwrap().iter().find(|r| r["id"] == id).cloned().unwrap();
    let pubi = t.get("/api/index.json", &[]).await.json();
    let old = row(&pubi, OLD);
    let route: Vec<[f64; 2]> = serde_json::from_value(old["route"].clone()).unwrap();
    assert_eq!(route, vec![[46.948, 7.447], [46.636, 8.594], [46.004, 8.951]], "public days only, in date order");
    assert!(!pubi.to_string().contains("9.024"), "nothing of the guest day");
    let cur = row(&pubi, TRIP);
    let r: Vec<[f64; 2]> = serde_json::from_value(cur["route"].clone()).unwrap();
    assert!(r.len() >= 2 && r.len() <= crate::content::ROUTE_MAX, "{r:?}");

    let anna = cookie(&t.sign_in("Anna", "anna@example.com").await);
    let gi = t.get("/api/index.json", &[("cookie", &anna)]).await.json();
    let route: Vec<[f64; 2]> = serde_json::from_value(row(&gi, OLD)["route"].clone()).unwrap();
    assert!(route.contains(&BELLINZONA), "readers get the whole line: {route:?}");

    // a long track is thinned to a short line
    let pts: Vec<Value> = (0..5000).map(|i| { let a = i as f64 / 300.0; json!([46.0 + a.sin(), 7.0 + a.cos() + a / 10.0]) }).collect();
    t.write(&format!("trips/{OLD}/track.json"), &json!({"segments": [{"day": "2025-06-11", "mode": "car", "points": pts}]}).to_string());
    let gi = t.get("/api/index.json", &[]).await.json();
    let route = row(&gi, OLD)["route"].as_array().unwrap().len();
    assert!((3..=crate::content::ROUTE_MAX).contains(&route), "{route}");
    // a trip with one place has no line
    for e in ["2025-06-11-tag-2-pass", "2025-06-13-tag-4-see"] {
        set_json(&t, &format!("trips/{OLD}/entries/{e}.json"), |v| v["visibility"] = json!("guest"));
    }
    std::fs::remove_file(t.app.content.join(format!("trips/{OLD}/track.json"))).unwrap();
    assert!(row(&t.get("/api/index.json", &[]).await.json(), OLD).get("route").is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn photo_hearts_with_names() {
    let t = setup().await;
    let day = "2026-11-02-tag-2-am-see";
    let anna = cookie(&t.sign_in("Anna", "anna@example.com").await);
    let bela = cookie(&t.sign_in("Béla", "bela@example.com").await);
    let r = t.post("/api/react", &[("cookie", &anna)], json!({"trip": TRIP, "day": day, "photo": "p0.jpg"})).await;
    assert_eq!(r.json(), json!({"day": day, "photo": "p0.jpg", "heart": 1, "mine": true, "names": ["Anna"]}));
    t.post("/api/react", &[("cookie", &bela)], json!({"trip": TRIP, "day": day, "photo": "p0.jpg"})).await;
    t.post("/api/react", &[("cookie", &bela)], json!({"trip": TRIP, "day": day})).await;
    let all = t.get(&format!("/api/reactions?trip={TRIP}"), &[("cookie", &anna)]).await.json();
    assert_eq!(all[format!("{day}/p0.jpg")], json!({"heart": 2, "mine": true, "names": ["Anna", "Béla"]}));
    assert_eq!(all[day], json!({"heart": 1, "mine": false, "names": ["Béla"]}), "the day's heart is its own");
    // only photos of that day
    for bad in ["nope.jpg", "cover.jpg", "../p0.jpg", "p0.jpg/x"] {
        assert_eq!(t.post("/api/react", &[("cookie", &anna)], json!({"trip": TRIP, "day": day, "photo": bad})).await.status, 404, "{bad}");
    }
    assert_eq!(t.post("/api/react", &[], json!({"trip": TRIP, "day": day, "photo": "p0.jpg"})).await.status, 401);
    let inbox = t.get("/api/sync/inbox", &[("authorization", &format!("Bearer {SYNC}"))]).await.json();
    let rx = inbox["reactions"].as_array().unwrap();
    assert!(rx.iter().any(|x| x["day"] == day && x["photo"] == "p0.jpg" && x["name"] == "Béla"));
    assert!(rx.iter().any(|x| x["day"] == day && x["photo"].is_null()));
    // untoggle
    let r = t.post("/api/react", &[("cookie", &anna)], json!({"trip": TRIP, "day": day, "photo": "p0.jpg"})).await.json();
    assert_eq!((r["heart"].clone(), r["mine"].clone(), r["names"].clone()), (json!(1), json!(false), json!(["Béla"])));
}

#[tokio::test(flavor = "multi_thread")]
async fn small_photo_copies_for_pins() {
    let t = setup().await;
    let r = t.get(&format!("/media/{TRIP}/tag-1-ankunft/cover.jpg?w=320"), &[]).await;
    assert_eq!(r.status, 200);
    let img = image::load_from_memory(&r.body).unwrap();
    assert!(img.width() <= 320, "{}", img.width());
    assert_eq!(t.get(&format!("/media/{TRIP}/tag-1-ankunft/cover.jpg?w=100"), &[]).await.status, 400);
}

// ---------- self-test used by the container health check ----------

#[test]
fn self_check_passes() {
    crate::api::self_check().unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn per_ip_limit_on_sign_in_attempts() {
    let t = setup_with(|s| s.ip_per_hour = 3).await;
    let a = [("x-forwarded-for", "10.0.0.9, 203.0.113.7")];
    for _ in 0..3 {
        assert_eq!(t.post("/api/auth/verify", &a, json!({"email": "anna@example.com", "code": "000000"})).await.status, 401);
    }
    assert_eq!(t.post("/api/auth/verify", &a, json!({"email": "x@example.com", "code": "000000"})).await.status, 429, "blocked across addresses");
    assert_eq!(t.post("/api/auth/start", &a, json!({"name": "A", "email": "x@example.com"})).await.status, 429);
    assert_eq!(t.post("/api/auth/link", &a, json!({"token": "x"})).await.status, 429);
    // the right-most entry counts (set by the proxy), so a forged left part does not escape the limit
    assert_eq!(t.post("/api/auth/verify", &[("x-forwarded-for", "1.1.1.1, 203.0.113.7")], json!({"email": "x@example.com", "code": "000000"})).await.status, 429);
    // another network is not affected
    assert_eq!(t.post("/api/auth/start", &[("x-forwarded-for", "198.51.100.2")], json!({"name": "A", "email": "x@example.com"})).await.status, 200);
}

#[test]
fn smtp_needs_public_url() {
    let s = Settings { smtp_url: Some("smtp://localhost:2525".into()), mail_from: Some("a@example.com".into()), ..Settings::default() };
    assert!(Mailer::from_settings(&s).err().unwrap().contains("MINI_PUBLIC_URL"));
    let s = Settings { public_url: Some("https://mini.test/a/travel/".into()), ..s };
    assert!(Mailer::from_settings(&s).is_ok());
}

#[test]
fn old_readers_table_gets_the_approved_column() {
    let db = rusqlite::Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE readers(id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, last_seen INTEGER); INSERT INTO readers(email, name, status, created) VALUES ('a@example.com', 'A', 'removed', 1);").unwrap();
    let dir = std::env::temp_dir().join(format!("mini-migrate-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("content")).unwrap();
    let app = App::with_db(dir.clone(), dir.join("web"), dir.join("content"), dir.join("cache"), db, Settings { secret: Some("s".into()), ..Settings::default() }, Mailer::Log).unwrap();
    let n: i64 = app.db.lock().unwrap().query_row("SELECT approved FROM readers WHERE email = 'a@example.com'", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 0);
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn sign_in_mail_has_html_with_code_button_and_escaped_name() {
    let t = setup().await;
    t.write("guests.json", &json!(["eva@example.org"]).to_string());
    assert_eq!(t.post("/api/auth/start", &[], json!({"name": "Eva <b>", "email": "eva@example.org", "lang": "en"})).await.status, 200);
    let m = t.mail(0).await.expect("mail sent");
    let h = m.html.as_deref().expect("html part");
    let code = code_of(&m);
    assert!(h.contains(&format!(">{code}</td>")), "code shown as one word (copies cleanly)");
    let link = link_of(&m);
    assert!(h.contains(&format!("?signin={link}\" class=\"btn\"")), "button links to the sign-in link");
    assert!(h.contains("Sign in") && h.contains("Hi Eva &lt;b&gt;"), "English text, name escaped");
    assert!(!h.contains("Eva <b>"));
    assert!(m.body.contains(&code), "plain-text part kept");
}

/// MAIL_PREVIEW=<folder>: writes the sign-in mail as HTML in every language, for a look in a browser.
#[test]
fn sign_in_mail_preview() {
    let Ok(dir) = std::env::var("MAIL_PREVIEW") else { return };
    for lang in ["de", "en", "hu"] {
        let h = crate::mail::signin_html(lang, "Beispielreise", "Severin", "482915", "https://publish.example/a/travel/~3f2a9c/?signin=Xy7pQ2mN8vT4kL1s");
        std::fs::write(format!("{dir}/signin-{lang}.html"), h).unwrap();
    }
}
