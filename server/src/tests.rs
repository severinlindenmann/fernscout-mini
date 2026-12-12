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
    assert!(pj.get("booked").is_none(), "public view hides costs booked ahead");
    assert!(!String::from_utf8_lossy(&p.body).contains("tag-2-am-see"), "guest-only day and its photos hidden");

    // ETag revalidation
    let etag = p.h(header::ETAG);
    assert_eq!(t.get(&format!("/api/trips/{TRIP}.json"), &[("if-none-match", &etag)]).await.status, 304);

    let tok = t.sign_in("Anna", "anna@example.com").await;
    let g = t.get(&format!("/api/trips/{TRIP}.json"), &[("cookie", &cookie(&tok))]).await;
    assert!(g.h(header::CACHE_CONTROL).contains("private"));
    assert!(g.json()["costTotalCHF"].as_f64().is_some());
    // costs booked ahead (trip.json costs.items) come apart from the days and count in the total
    assert_eq!(g.json()["booked"][0]["amount"], json!(120));
    assert_eq!(g.json()["booked"][0]["category"], "accommodation");
    assert_eq!(g.json()["costTotalCHF"], json!(270.0), "40 + 50 + 60 on the days + 120 booked ahead");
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

async fn trip_json(t: &T, c: &[(&str, &str)]) -> Value {
    t.get(&format!("/api/trips/{TRIP}.json"), c).await.json()
}

#[tokio::test(flavor = "multi_thread")]
async fn trip_film_is_for_readers_unless_film_json_says_public() {
    let t = setup().await;
    assert_eq!(trip_json(&t, &[]).await["film"], Value::Null, "no film folder: no film");

    t.write(&format!("trips/{TRIP}/media/film/film.mp4"), &"x".repeat(5000));
    t.write(&format!("trips/{TRIP}/media/film/poster.jpg"), "jpg");
    let url = format!("/media/{TRIP}/film/film.mp4");
    let anna = cookie(&t.sign_in("Anna", "anna@example.com").await);
    let g = trip_json(&t, &[("cookie", &anna)]).await;
    assert_eq!(g["film"]["src"], format!("media/{TRIP}/film/film.mp4"));
    assert_eq!(g["film"]["vis"], "guest");
    assert!(g["film"]["v"].is_string());
    assert!(g["film"]["poster"].as_str().unwrap().starts_with(&format!("media/{TRIP}/film/poster.jpg?v=")));
    // a visitor of the public trip neither sees nor loads it: the film may show guest days
    assert_eq!(trip_json(&t, &[]).await["film"], Value::Null);
    assert_eq!(t.get(&url, &[]).await.status, 404);
    let r = t.get(&url, &[("cookie", &anna), ("range", "bytes=0-999")]).await;
    assert_eq!(r.status, 206);
    assert_eq!(r.body.len(), 1000);

    // film.json makes it public; a typo does not
    t.write(&format!("trips/{TRIP}/media/film/film.json"), r#"{"visibility": "Public"}"#);
    assert_eq!(trip_json(&t, &[]).await["film"], Value::Null);
    t.write(&format!("trips/{TRIP}/media/film/film.json"), r#"{"visibility": "public"}"#);
    assert_eq!(trip_json(&t, &[]).await["film"]["vis"], "public");
    assert_eq!(t.get(&url, &[]).await.status, 200);
    assert_eq!(t.get(&format!("/media/{TRIP}/film/poster.jpg"), &[]).await.status, 200);
    assert_eq!(t.get(&format!("/media/{TRIP}/film/film.json"), &[]).await.status, 404, "only the film and its poster");

    // a guest-only trip never shows its film to visitors, whatever film.json says
    set_json(&t, &format!("trips/{TRIP}/trip.json"), |v| v["visibility"] = json!("guest"));
    assert_eq!(t.get(&url, &[]).await.status, 404);
    assert_eq!(t.get(&url, &[("cookie", &anna)]).await.status, 200);
}

#[tokio::test(flavor = "multi_thread")]
async fn plan_film_lives_in_its_own_folder() {
    let t = setup().await;
    let anna = cookie(&t.sign_in("Anna", "anna@example.com").await);
    set_json(&t, "plan.json", |v| v["visibility"] = json!("public"));
    assert_eq!(t.get("/api/plan.json", &[]).await.json()["film"], Value::Null);

    // dropped into content/plan/ (plan.json itself is rewritten by the route tool): readers get it at once
    t.write("plan/weltreise-2027.mp4", &"x".repeat(3000));
    t.write("plan/poster.jpg", "jpg");
    let g = t.get("/api/plan.json", &[("cookie", &anna)]).await.json();
    assert_eq!(g["film"]["src"], "media/plan/weltreise-2027.mp4");
    assert_eq!(g["film"]["vis"], "guest");
    assert_eq!(t.get("/api/plan.json", &[]).await.json()["film"], Value::Null);
    assert_eq!(t.get("/media/plan/weltreise-2027.mp4", &[]).await.status, 404);
    let r = t.get("/media/plan/weltreise-2027.mp4", &[("cookie", &anna), ("range", "bytes=0-99")]).await;
    assert_eq!(r.status, 206);
    assert!(r.h(header::CACHE_CONTROL).starts_with("private"));

    t.write("plan/film.json", r#"{"visibility": "public"}"#);
    assert_eq!(t.get("/api/plan.json", &[]).await.json()["film"]["vis"], "public");
    let r = t.get("/media/plan/weltreise-2027.mp4?v=1", &[]).await;
    assert_eq!(r.status, 200);
    assert!(r.h(header::CACHE_CONTROL).contains("immutable"));
    assert_eq!(t.get("/media/plan/poster.jpg", &[]).await.status, 200);
    assert_eq!(t.get("/media/plan/film.json", &[]).await.status, 404);
    assert_eq!(t.get("/media/plan/..%2fconfig.json", &[("cookie", &anna)]).await.status, 404);

    // a guest-only plan keeps its film for readers
    set_json(&t, "plan.json", |v| v["visibility"] = json!("guest"));
    assert_eq!(t.get("/media/plan/weltreise-2027.mp4", &[]).await.status, 404);
    assert_eq!(t.get("/media/plan/weltreise-2027.mp4", &[("cookie", &anna)]).await.status, 200);

    // the laptop syncs the folder like trips/
    let auth = format!("Bearer {SYNC}");
    let r = t.call("PUT", "/api/sync/file/plan/poster.jpg", &[("authorization", auth.as_str())], "new").await;
    assert_eq!(r.status, 200, "{}", String::from_utf8_lossy(&r.body));
    let m = t.get("/api/sync/manifest", &[("authorization", auth.as_str())]).await.json();
    assert!(m["files"].as_array().unwrap().iter().any(|f| f["path"] == "plan/weltreise-2027.mp4"));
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
    assert_eq!(r["lat"], 47.123, "exact when the config says exact (the example does)");
    for p in [json!("town"), json!("Exact"), Value::Null] {
        t.set_config(|c| c["live"]["precision"] = p.clone());
        let r = t.get("/api/now", &[("cookie", &cookie(&tok))]).await.json();
        assert_eq!(r["lat"], 47.12, "anything but exact snaps to the ~2 km grid: {p}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn public_live_place_is_a_big_city_unless_the_owner_says_exact() {
    let t = setup().await;
    let now = crate::util::now_secs();
    let ym = crate::util::year_month(now);
    // a point near Lake Balaton, 7 h ago; the live one an hour ago is never shown
    t.write(&format!("gps/{ym}.jsonl"), &format!("[{}, 46.9612, 17.8851]\n[{}, 47.5, 19.0]\n", now - 7 * 3600, now - 3600));
    let r = t.get("/api/live", &[]).await;
    assert_eq!(r.status, 200, "no sign-in needed");
    let r = r.json();
    assert_eq!((r["place"].as_str(), r["precision"].as_str(), r["lat"].as_f64()), (Some("Siófok"), Some("city"), Some(46.905)), "{r}");
    assert_eq!(r["t"].as_i64().unwrap() % 3600, 0, "to the hour");
    assert!(r["t"].as_i64().unwrap() <= now - 6 * 3600);
    // exact on request: the readers' point, named after a city close by
    t.set_config(|c| c["live"]["publicPrecision"] = json!("exact"));
    let r = t.get("/api/live", &[]).await.json();
    assert_eq!((r["lat"].as_f64(), r["place"].as_str()), (Some(46.9612), Some("Siófok")));
    // far from every big city: a 1-degree grid, no name
    t.set_config(|c| c["live"]["publicPrecision"] = json!("city"));
    t.write(&format!("gps/{ym}.jsonl"), &format!("[{}, -10.4, -150.6]\n", now - 7 * 3600));
    let r = t.get("/api/live", &[]).await.json();
    assert_eq!((r["lat"].as_f64(), r["lon"].as_f64(), r["place"].is_null()), (Some(-10.0), Some(-151.0), true));
    // hidden around home, off when the owner says so
    t.set_config(|c| c["live"]["hideAround"] = json!([{"lat": -10.4, "lon": -150.6, "radiusM": 5000}]));
    assert!(t.get("/api/live", &[]).await.json()["position"].is_null());
    t.set_config(|c| c["live"]["public"] = json!(false));
    assert_eq!(t.get("/api/live", &[]).await.json(), json!({"enabled": false}));
}

// ---------- the readers' forecast (api/weather, weather/forecast.json) ----------

/// A stand-in for the open-meteo forecast; counts its calls, answers 500 while `down` is set.
async fn forecast_stub() -> (String, Arc<AtomicUsize>, Arc<std::sync::atomic::AtomicBool>) {
    let n = Arc::new(AtomicUsize::new(0));
    let down = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    let (n2, d2) = (n.clone(), down.clone());
    let r = Router::new().route(
        "/f",
        axum::routing::get(move |axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>| {
            let (n, down) = (n2.clone(), d2.clone());
            async move {
                n.fetch_add(1, Ordering::SeqCst);
                if down.load(Ordering::SeqCst) {
                    return (StatusCode::INTERNAL_SERVER_ERROR, "down").into_response();
                }
                axum::Json(json!({"latitude": q["lat"], "longitude": q["lon"], "utc_offset_seconds": 3600,
                    "current": {"time": "2026-12-02T12:00", "temperature_2m": 4.5, "weather_code": 3, "wind_speed_10m": 7.2, "precipitation": 0, "is_day": 1},
                    "hourly": {"time": ["2026-12-02T12:00"], "temperature_2m": [4.5], "weather_code": [3], "precipitation_probability": [10]},
                    "daily": {"time": ["2026-12-02"], "weather_code": [3], "temperature_2m_max": [6.0], "temperature_2m_min": [1.0], "precipitation_sum": [0.0], "sunrise": ["2026-12-02T07:50"], "sunset": ["2026-12-02T16:40"]}}))
                .into_response()
            }
        }),
    );
    tokio::spawn(async move { axum::serve(l, r).await.unwrap() });
    (format!("http://127.0.0.1:{port}/f?lat={{lat}}&lon={{lon}}"), n, down)
}
use axum::response::IntoResponse;

#[tokio::test(flavor = "multi_thread")]
async fn weather_forecast_is_cached_on_the_server() {
    let (url, calls, down) = forecast_stub().await;
    let t = setup_with(|s| s.forecast_url = url).await;
    assert_eq!(t.get("/api/weather", &[]).await.status, 401, "readers only");
    let tok = t.sign_in("Anna", "anna@example.com").await;
    let c = cookie(&tok);
    // the example trips are over: the last placed day of the newest one
    let r = t.get("/api/weather", &[("cookie", &c)]).await.json();
    assert_eq!((r["from"].as_str(), r["lat"].as_f64(), r["lon"].as_f64()), (Some("diary"), Some(46.95), Some(7.45)), "{r}");
    assert_eq!(r["forecast"]["daily"]["temperature_2m_max"][0], 6.0);
    assert_eq!(r["forecast"]["utc_offset_seconds"], 3600);
    assert_eq!(r["stale"], false);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    // kept in weather/forecast.json, which the sync lists
    let f: Value = serde_json::from_slice(&std::fs::read(t.app.content.join("weather/forecast.json")).unwrap()).unwrap();
    assert_eq!(f["forecast"]["current"]["temperature_2m"], 4.5);
    let m = t.get("/api/sync/manifest", &[("authorization", &format!("Bearer {SYNC}"))]).await.json();
    assert!(m["files"].as_array().unwrap().iter().any(|f| f["path"] == "weather/forecast.json"));
    // many readers within 30 minutes: one fetch
    for _ in 0..5 {
        assert_eq!(t.get("/api/weather", &[("cookie", &c)]).await.json()["forecast"]["current"]["weather_code"], 3);
    }
    assert_eq!(calls.load(Ordering::SeqCst), 1, "at most one fetch per 30 minutes");
    // older than 30 minutes: fetched again on the next request
    let mut old = f.clone();
    old["t"] = json!(crate::util::now_secs() - 1801);
    t.write("weather/forecast.json", &old.to_string());
    t.get("/api/weather", &[("cookie", &c)]).await;
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    // the weather service is down: the last forecast (under a day old) is served, marked stale, and the server
    // waits a minute before it tries again
    t.write("weather/forecast.json", &old.to_string());
    down.store(true, Ordering::SeqCst);
    let r = t.get("/api/weather", &[("cookie", &c)]).await.json();
    assert_eq!((r["stale"].as_bool(), r["forecast"]["current"]["temperature_2m"].as_f64()), (Some(true), Some(4.5)));
    t.get("/api/weather", &[("cookie", &c)]).await;
    assert_eq!(calls.load(Ordering::SeqCst), 3, "no retry within a minute");
    // more than a day old and no new one: nothing rather than old weather
    old["t"] = json!(crate::util::now_secs() - 90000);
    t.write("weather/forecast.json", &old.to_string());
    assert_eq!(t.get("/api/weather", &[("cookie", &c)]).await.json(), json!({"forecast": null}));
}

#[tokio::test(flavor = "multi_thread")]
async fn weather_forecast_follows_the_delayed_position_on_a_running_trip() {
    let (url, calls, _) = forecast_stub().await;
    let t = setup_with(|s| s.forecast_url = url).await;
    let tok = t.sign_in("Anna", "anna@example.com").await;
    let c = cookie(&tok);
    let tp = format!("trips/{TRIP}/trip.json");
    let mut trip: Value = serde_json::from_slice(&std::fs::read(t.app.content.join(&tp)).unwrap()).unwrap();
    trip["dates"]["to"] = json!("2099-01-01");
    t.write(&tp, &trip.to_string());
    let now = crate::util::now_secs();
    t.write(&format!("gps/{}.jsonl", crate::util::year_month(now)), &format!("[{}, 47.123, 8.456]\n[{}, 48.0, 9.0]\n", now - 7 * 3600, now - 60));
    let file = || serde_json::from_slice::<Value>(&std::fs::read(t.app.content.join("weather/forecast.json")).unwrap()).unwrap();
    let r = t.get("/api/weather", &[("cookie", &c)]).await.json();
    assert_eq!((r["from"].as_str(), r["lat"].as_f64(), r["lon"].as_f64()), (Some("fix"), Some(47.123), Some(8.456)), "the point 6 h ago, never the live one: {r}");
    assert_eq!(file()["forecast"]["latitude"], "47.123", "asked the weather service for that point");
    assert!(r["forecast"]["latitude"].is_null() && r["forecast"]["elevation"].is_null(), "the service's own coordinates stay on the server");
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    // town precision from now on: the cached forecast (same place within 10 km) is served, under the ~2 km point
    t.set_config(|c| c["live"]["precision"] = json!("town"));
    let r = t.get("/api/weather", &[("cookie", &c)]).await.json();
    assert_eq!((r["lat"].as_f64(), r["lon"].as_f64(), r["forecast"]["current"]["weather_code"].as_i64()), (Some(47.12), Some(8.46), Some(3)));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    // a new forecast is asked for the ~2 km point only
    std::fs::remove_file(t.app.content.join("weather/forecast.json")).unwrap();
    t.get("/api/weather", &[("cookie", &c)]).await;
    assert_eq!(file()["forecast"]["latitude"], "47.120");
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    // a hideAround circle added while the fix's forecast is cached: at once the last placed day, never the fix
    t.set_config(|c| c["live"]["hideAround"] = json!([{"lat": 47.12, "lon": 8.46, "radiusM": 5000}]));
    let r = t.get("/api/weather", &[("cookie", &c)]).await.json();
    assert_eq!((r["from"].as_str(), r["lat"].as_f64(), r["lon"].as_f64()), (Some("diary"), Some(46.95), Some(7.45)));
    assert_eq!(calls.load(Ordering::SeqCst), 3, "more than 10 km away: fetched for the new place");
    // live turned off, the weather service down: no forecast of the hidden place under the diary's name
    t.set_config(|c| { c["live"] = json!({"enabled": false}); });
    let mut fixf = file();
    fixf["lat"] = json!(47.123);
    fixf["lon"] = json!(8.456);
    fixf["t"] = json!(crate::util::now_secs());
    t.write("weather/forecast.json", &fixf.to_string());
    let r = t.get("/api/weather", &[("cookie", &c)]).await.json();
    assert_eq!(r["lat"], 46.95);
    assert_eq!(calls.load(Ordering::SeqCst), 4);
}

#[tokio::test(flavor = "multi_thread")]
async fn weather_forecast_syncs_newer_wins() {
    let t = setup().await;
    let auth = format!("Bearer {SYNC}");
    let h = [("authorization", auth.as_str())];
    let f = |t: i64, temp: f64| json!({"t": t, "lat": 46.95, "lon": 7.45, "from": "diary", "forecast": {"current": {"temperature_2m": temp}, "daily": {}}}).to_string();
    t.write("weather/forecast.json", &f(2000, 5.0));
    let r = t.call("PUT", "/api/sync/file/weather/forecast.json", &h, f(1000, 1.0)).await.json();
    assert_eq!(r["merged"], true);
    let got = || serde_json::from_slice::<Value>(&std::fs::read(t.app.content.join("weather/forecast.json")).unwrap()).unwrap();
    assert_eq!(got()["t"], 2000, "an older copy from the laptop does not win");
    t.call("PUT", "/api/sync/file/weather/forecast.json", &h, f(3000, 9.0)).await;
    assert_eq!(got()["forecast"]["current"]["temperature_2m"], 9.0, "a newer one does");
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
    for b in [json!({"name": "A", "email": "nope"}), json!({"name": "A", "email": "a b@c.ch"}), json!({"name": "A", "email": "a@b"})] {
        assert_eq!(t.post("/api/auth/start", &[], b.clone()).await.status, 400, "{b}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn sign_in_with_only_the_email_keeps_the_known_name() {
    let t = setup().await;
    // PER-19: the start page asks only the e-mail; the name comes from guests.json, later from the reader list
    t.write("guests.json", &json!([{"email": "anna@example.com", "name": "Anna"}]).to_string());
    assert_eq!(t.post("/api/auth/start", &[], json!({"email": "anna@example.com"})).await.status, 200);
    let m = t.mail(0).await.expect("mail sent");
    assert!(m.body.starts_with("Hallo Anna"), "{}", m.body);
    let r = t.post("/api/auth/verify", &[], json!({"email": "anna@example.com", "code": code_of(&m)})).await.json();
    assert_eq!(r["name"], "Anna");
    // again with an empty name: the reader keeps hers
    t.post("/api/auth/start", &[], json!({"name": "", "email": "anna@example.com"})).await;
    let m = t.mail(1).await.expect("second mail");
    assert_eq!(t.post("/api/auth/verify", &[], json!({"email": "anna@example.com", "code": code_of(&m)})).await.json()["name"], "Anna");
    // approved without a name: the mail greets the part before the @, the reader list keeps no made-up name
    t.post("/api/readers/approve", &[("authorization", &format!("Bearer {SYNC}"))], json!({"email": "bo@example.com"})).await;
    t.post("/api/auth/start", &[], json!({"email": "bo@example.com"})).await;
    assert!(t.mail(2).await.expect("mail to bo").body.starts_with("Hallo bo"));
    // unknown address: the same answer, no mail
    assert_eq!(t.post("/api/auth/start", &[], json!({"email": "eve@example.com"})).await.status, 200);
    assert_eq!(t.mails().len(), 3);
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

// ---------- contacts (mini sync) ----------

impl T {
    async fn put_json(&self, uri: &str, v: Value) -> Resp {
        let sync = format!("Bearer {SYNC}");
        self.call("PUT", uri, &[("authorization", &sync), ("content-type", "application/json")], v.to_string()).await
    }
    async fn contacts(&self) -> Vec<Value> {
        let r = self.get("/api/sync/contacts", &[("authorization", &format!("Bearer {SYNC}"))]).await;
        assert_eq!(r.status, 200, "{}", String::from_utf8_lossy(&r.body));
        r.json()["contacts"].as_array().unwrap().clone()
    }
    async fn contact(&self, email: &str) -> Value {
        self.contacts().await.into_iter().find(|c| c["email"] == email).unwrap_or(Value::Null)
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn contacts_list_readers_requests_and_invites() {
    let t = setup().await;
    assert_eq!(t.get("/api/sync/contacts", &[]).await.status, 401);
    assert_eq!(t.get("/api/sync/contacts", &[("authorization", &format!("Bearer {GPS}"))]).await.status, 401);
    let before = crate::util::now_secs();
    t.sign_in("Anna", "anna@example.ch").await;
    // an access request (not invited) and an address only in guests.json
    t.post("/api/auth/start", &[], json!({"name": "Eve", "email": "eve@example.ch"})).await;
    t.write("guests.json", &json!(["anna@example.ch", {"email": "Bela@Example.ch", "name": "Béla"}]).to_string());
    let list = t.contacts().await;
    let emails: Vec<&str> = list.iter().map(|c| c["email"].as_str().unwrap()).collect();
    assert_eq!(emails, ["anna@example.ch", "bela@example.ch", "eve@example.ch"], "sorted by e-mail");
    let anna = &list[0];
    assert_eq!((anna["name"].as_str(), anna["status"].as_str(), anna["invitedBy"].as_str()), (Some("Anna"), Some("active"), Some("owner")));
    assert!(anna["firstSignIn"].as_i64().unwrap() >= before && anna["lastSignIn"] == anna["firstSignIn"]);
    let bela = &list[1];
    assert_eq!((bela["name"].as_str(), bela["from"].as_str(), bela["firstSignIn"].is_null()), (Some("Béla"), Some("guests.json"), true));
    let eve = &list[2];
    assert_eq!((eve["status"].as_str(), eve["invitedBy"].as_str(), eve["firstSignIn"].is_null()), (Some("pending"), Some("self"), true));
    // approving a request makes it the owner's invitation
    t.post("/api/readers/approve", &[("authorization", &format!("Bearer {SYNC}"))], json!({"email": "eve@example.ch"})).await;
    assert_eq!(t.contact("eve@example.ch").await["invitedBy"], "owner");
    // first sign-in stays, last sign-in moves
    let n = t.mails().len();
    t.post("/api/auth/start", &[], json!({"name": "Anna", "email": "anna@example.ch"})).await;
    let first = anna["firstSignIn"].as_i64().unwrap();
    t.app.db.lock().unwrap().execute("UPDATE readers SET first_signin = first_signin - 100, last_signin = last_signin - 100", []).unwrap();
    let m = t.mail(n).await.unwrap();
    assert_eq!(t.post("/api/auth/verify", &[], json!({"email": "anna@example.ch", "code": code_of(&m)})).await.status, 200);
    let anna = t.contact("anna@example.ch").await;
    assert_eq!(anna["firstSignIn"].as_i64().unwrap(), first - 100);
    assert!(anna["lastSignIn"].as_i64().unwrap() >= first);
}

#[tokio::test(flavor = "multi_thread")]
async fn contacts_put_adds_renames_and_blocks_newest_wins() {
    let t = setup().await;
    let now = crate::util::now_secs();
    assert_eq!(t.call("PUT", "/api/sync/contacts", &[("content-type", "application/json")], "{\"changes\":[]}").await.status, 401);
    // add an invited person: they may sign in now, without guests.json
    let r = t.put_json("/api/sync/contacts", json!({"changes": [{"email": "Carla@example.ch", "name": "Carla", "updated": now - 50}, {"email": "not an address"}, {"email": "x@example.ch", "status": "boss"}]})).await;
    assert_eq!(r.status, 200);
    let res = r.json()["results"].clone();
    assert_eq!(res[0], json!({"email": "carla@example.ch", "applied": true}));
    assert!(res[1]["error"].is_string() && res[2]["error"].is_string());
    let carla = t.contact("carla@example.ch").await;
    assert_eq!((carla["status"].as_str(), carla["invitedBy"].as_str(), carla["updated"].as_i64()), (Some("active"), Some("owner"), Some(now - 50)));
    // an unchanged sign-in is no change; typing another name is one
    t.post("/api/auth/start", &[], json!({"name": "Carla R.", "email": "carla@example.ch"})).await;
    let m = t.mail(0).await.expect("an added contact is invited");
    let tok = t.post("/api/auth/verify", &[], json!({"email": "carla@example.ch", "code": code_of(&m)})).await.json()["token"].as_str().unwrap().to_string();
    // the sign-in happened after the laptop's change: an older rename from the laptop loses
    let r = t.put_json("/api/sync/contacts", json!({"changes": [{"email": "carla@example.ch", "name": "Carla Old", "updated": now - 10}]})).await.json();
    assert_eq!(r["results"][0], json!({"email": "carla@example.ch", "applied": false, "reason": "changed on the server since"}));
    assert_eq!(t.contact("carla@example.ch").await["name"], "Carla R.");
    // a newer rename wins; a time in the future counts as now
    t.app.db.lock().unwrap().execute("UPDATE readers SET updated = updated - 100", []).unwrap();
    let r = t.put_json("/api/sync/contacts", json!({"changes": [{"email": "carla@example.ch", "name": "Carla M.", "updated": now + 99999}]})).await.json();
    assert_eq!(r["results"][0]["applied"], true);
    let c = t.contact("carla@example.ch").await;
    assert_eq!(c["name"], "Carla M.");
    assert!(c["updated"].as_i64().unwrap() <= crate::util::now_secs());
    // block: the session ends, no new mail
    t.app.db.lock().unwrap().execute("UPDATE readers SET updated = updated - 100", []).unwrap();
    let r = t.put_json("/api/sync/contacts", json!({"changes": [{"email": "carla@example.ch", "status": "removed"}]})).await.json();
    assert_eq!(r["results"][0]["applied"], true);
    assert_eq!(t.get("/api/me", &[("cookie", &cookie(&tok))]).await.json()["signedIn"], false);
    assert_eq!(t.contact("carla@example.ch").await["status"], "removed");
    let n = t.mails().len();
    t.post("/api/auth/start", &[], json!({"name": "Carla", "email": "carla@example.ch"})).await;
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(t.mails().len(), n, "blocked");
    // let in again
    t.app.db.lock().unwrap().execute("UPDATE readers SET updated = updated - 100", []).unwrap();
    t.put_json("/api/sync/contacts", json!({"changes": [{"email": "carla@example.ch", "status": "active"}]})).await;
    t.post("/api/auth/start", &[], json!({"name": "Carla", "email": "carla@example.ch"})).await;
    assert!(t.mail(n).await.is_some(), "active again");
    // a block holds even when the reader changed something after it was made (a sign-in under a new name)
    let n = t.mails().len();
    t.post("/api/auth/start", &[], json!({"name": "Carla Z.", "email": "carla@example.ch"})).await;
    let m = t.mail(n).await.unwrap();
    assert_eq!(t.post("/api/auth/verify", &[], json!({"email": "carla@example.ch", "code": code_of(&m)})).await.status, 200);
    let r = t.put_json("/api/sync/contacts", json!({"changes": [{"email": "carla@example.ch", "name": "Old name", "status": "removed", "updated": now - 1000}]})).await.json();
    assert_eq!(r["results"][0]["applied"], true);
    let c = t.contact("carla@example.ch").await;
    assert_eq!((c["status"].as_str(), c["name"].as_str()), (Some("removed"), Some("Carla Z.")), "blocked; the older rename is dropped");
    // too many changes in one call
    let many: Vec<Value> = (0..1001).map(|i| json!({"email": format!("p{i}@example.ch")})).collect();
    assert_eq!(t.put_json("/api/sync/contacts", json!({"changes": many})).await.status, 413);
}

#[tokio::test(flavor = "multi_thread")]
async fn private_folder_is_never_served() {
    let t = setup().await;
    t.write("private/contacts.json", r#"{"contacts": [{"email": "anna@example.ch"}]}"#);
    std::fs::create_dir_all(t.app.web.clone()).unwrap();
    std::fs::write(t.app.web.join("index.html"), "<html></html>").unwrap();
    let sync = format!("Bearer {SYNC}");
    let tok = t.sign_in("Anna", "anna@example.ch").await;
    let c = cookie(&tok);
    for (uri, h) in [
        ("/private/contacts.json", vec![]),
        ("/private/contacts.json", vec![("cookie", c.as_str())]),
        ("/content/private/contacts.json", vec![]),
        ("/media/private/x/contacts.json", vec![("cookie", c.as_str())]),
        ("/media/..%2Fprivate/x/contacts.json", vec![("cookie", c.as_str())]),
        ("/api/trips/..%2Fprivate%2Fcontacts", vec![("cookie", c.as_str())]),
    ] {
        let r = t.get(uri, &h).await;
        assert!(!String::from_utf8_lossy(&r.body).contains("anna@example.ch"), "{uri} leaked it");
        assert_ne!(r.status, StatusCode::OK, "{uri}");
    }
    // the sync token cannot read, write or list it either
    assert_eq!(t.get("/api/sync/file/private/contacts.json", &[("authorization", &sync)]).await.status, StatusCode::FORBIDDEN);
    assert_eq!(t.call("PUT", "/api/sync/file/private/contacts.json", &[("authorization", &sync)], "{}").await.status, StatusCode::FORBIDDEN);
    assert_eq!(t.call("DELETE", "/api/sync/file/private/contacts.json", &[("authorization", &sync)], Body::empty()).await.status, StatusCode::FORBIDDEN);
    let m = t.get("/api/sync/manifest", &[("authorization", &sync)]).await;
    assert!(!String::from_utf8_lossy(&m.body).contains("private/"));
}

#[test]
fn older_reader_tables_get_the_contact_columns() {
    let db = rusqlite::Connection::open_in_memory().unwrap();
    db.execute_batch(
        "CREATE TABLE readers(id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, last_seen INTEGER);
         INSERT INTO readers(email, name, status, created, last_seen) VALUES ('anna@example.ch', 'Anna', 'active', 100, 200), ('eve@example.ch', 'Eve', 'pending', 150, NULL);",
    )
    .unwrap();
    crate::auth::migrate(&db).unwrap();
    crate::auth::migrate(&db).unwrap(); // twice is fine
    let l = crate::contacts::list(&db, &[]).unwrap();
    assert_eq!((l[0]["firstSignIn"].as_i64(), l[0]["lastSignIn"].as_i64(), l[0]["updated"].as_i64(), l[0]["invitedBy"].as_str()), (Some(100), Some(200), Some(100), Some("self")));
    assert!(l[1]["firstSignIn"].is_null());
}

// ---------- group invite links ----------

impl T {
    async fn new_link(&self, group: &str) -> Value {
        let r = self.post("/api/invites", &[("authorization", &format!("Bearer {SYNC}"))], json!({"group": group})).await;
        assert_eq!(r.status, StatusCode::CREATED, "{}", String::from_utf8_lossy(&r.body));
        r.json()
    }
    /// Opens the link like a browser: returns the invite cookie it set ("" when none).
    async fn open_link(&self, path: &str) -> (Resp, String) {
        let r = self.get(path, &[]).await;
        let set = r.h(header::SET_COOKIE);
        let c = set.split(';').next().unwrap_or("").to_string();
        (r, c)
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn group_link_lets_a_stranger_sign_up_into_the_group() {
    let t = setup().await;
    let sync = format!("Bearer {SYNC}");
    assert_eq!(t.post("/api/invites", &[], json!({"group": "family"})).await.status, 401);
    let l = t.new_link("Family").await;
    assert_eq!(l["group"], "family");
    let code = l["code"].as_str().unwrap().to_string();
    assert_eq!(code.len(), 10);
    assert_eq!(l["url"], format!("https://mini.test/a/travel/family/{code}"));

    // opening the link: invite cookie for the app's own path, then on to the site
    let (r, c) = t.open_link(&format!("/family/{code}")).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    assert_eq!(r.h(header::LOCATION), format!("../?invite={code}"), "the code also in the address (publish sandbox: no cookies)");
    let set = r.h(header::SET_COOKIE);
    assert!(set.contains("Path=/a/travel/;") && set.contains("HttpOnly") && set.contains("Max-Age=604800"), "{set}");
    assert_eq!(c, format!("mini_invite={code}"));
    assert_eq!(t.open_link(&format!("/family/{code}/")).await.0.h(header::LOCATION), format!("../../?invite={code}"));
    assert_eq!(t.get("/api/me", &[("cookie", &c)]).await.json()["invite"], json!({"group": "family"}));
    assert!(t.get("/api/me", &[]).await.json().get("invite").is_none());

    // a stranger (not in guests.json, allow = invited) signs up from there; through a link the first name is needed
    assert_eq!(t.post("/api/auth/start", &[("cookie", &c)], json!({"email": "dora@example.ch"})).await.status, 400);
    assert_eq!(t.post("/api/auth/start", &[("cookie", &c)], json!({"name": "Dora", "email": "dora@example.ch"})).await.status, 200);
    let m = t.mail(0).await.expect("link sign-up gets a mail");
    assert_eq!(m.to, "dora@example.ch");
    let ok = t.post("/api/auth/verify", &[], json!({"email": "dora@example.ch", "code": code_of(&m)})).await;
    // inside the publish sandbox the page sends no cookie, only the code from ?invite= in the body
    let n = t.mails().len();
    assert_eq!(t.post("/api/auth/start", &[], json!({"name": "Sami", "email": "sami@example.ch", "invite": code})).await.status, 200);
    assert_eq!(t.mail(n).await.expect("sign-up with the code in the body gets a mail").to, "sami@example.ch");
    assert_eq!(ok.status, 200);
    let cookies: Vec<String> = ok.headers.get_all(header::SET_COOKIE).iter().map(|v| v.to_str().unwrap().to_string()).collect();
    assert!(cookies.iter().any(|c| c.starts_with("mini_invite=;") && c.contains("Max-Age=0")), "invite cookie used up: {cookies:?}");

    // the owner's next contact sync shows her in the group
    let dora = t.contact("dora@example.ch").await;
    assert_eq!((dora["group"].as_str(), dora["invitedBy"].as_str(), dora["status"].as_str()), (Some("family"), Some("link"), Some("active")));
    let readers = t.get("/api/readers", &[("authorization", &sync)]).await.json();
    assert_eq!(readers["readers"][0]["group"], "family");
    let links = t.get("/api/invites", &[("authorization", &sync)]).await.json();
    assert_eq!((links["links"][0]["signups"].as_i64(), links["links"][0]["active"].as_bool()), (Some(1), Some(true)));

    // later, without the link (and with the link stopped), she can still sign in
    t.call("DELETE", &format!("/api/invites/{code}"), &[("authorization", &sync)], Body::empty()).await;
    let n = t.mails().len();
    t.post("/api/auth/start", &[], json!({"name": "Dora", "email": "dora@example.ch"})).await;
    let m = t.mail(n).await.expect("came in by link: may come back");
    assert_eq!(t.post("/api/auth/verify", &[], json!({"email": "dora@example.ch", "code": code_of(&m)})).await.status, 200);
    assert_eq!(t.contact("dora@example.ch").await["group"], "family");
}

#[tokio::test(flavor = "multi_thread")]
async fn invite_in_the_body_works_and_a_reader_keeps_their_first_group() {
    let t = setup().await;
    let fam = t.new_link("family").await;
    let alt = t.new_link("altyca").await;
    t.post("/api/auth/start", &[], json!({"name": "Emil", "email": "emil@example.ch", "invite": fam["code"]})).await;
    let m = t.mail(0).await.expect("invite in the body");
    t.post("/api/auth/link", &[], json!({"token": link_of(&m)})).await;
    assert_eq!(t.contact("emil@example.ch").await["group"], "family");
    // the same reader through another group's link: still family
    t.post("/api/auth/start", &[], json!({"name": "Emil", "email": "emil@example.ch", "invite": alt["code"]})).await;
    let m = t.mail(1).await.unwrap();
    assert_eq!(t.post("/api/auth/verify", &[], json!({"email": "emil@example.ch", "code": code_of(&m)})).await.status, 200);
    assert_eq!(t.contact("emil@example.ch").await["group"], "family");
    let links = t.get("/api/invites", &[("authorization", &format!("Bearer {SYNC}"))]).await.json();
    let signups: Vec<(String, i64)> = links["links"].as_array().unwrap().iter().map(|l| (l["group"].as_str().unwrap().to_string(), l["signups"].as_i64().unwrap())).collect();
    assert!(signups.contains(&("family".into(), 1)) && signups.contains(&("altyca".into(), 0)), "{signups:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_stopped_link_lets_nobody_new_in() {
    let t = setup().await;
    let sync = format!("Bearer {SYNC}");
    let l = t.new_link("altyca").await;
    let code = l["code"].as_str().unwrap().to_string();
    let (_, c) = t.open_link(&format!("/altyca/{code}")).await;

    // started while the link worked, stopped before the code was typed: refused
    t.post("/api/auth/start", &[("cookie", &c)], json!({"name": "Fritz", "email": "fritz@example.ch"})).await;
    let m = t.mail(0).await.unwrap();
    let r = t.call("DELETE", &format!("/api/invites/altyca/{code}"), &[("authorization", &sync)], Body::empty()).await;
    assert_eq!((r.status, r.json()["active"].as_bool()), (StatusCode::OK, Some(false)));
    assert_eq!(t.post("/api/auth/verify", &[], json!({"email": "fritz@example.ch", "code": code_of(&m)})).await.status, 401);

    // opening it now clears the cookie and sends the visitor on as a stranger
    let (r, c2) = t.open_link(&format!("/altyca/{code}")).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    assert_eq!(c2, "mini_invite=");
    assert_eq!(r.h(header::LOCATION), "../", "a stopped link passes no code on");
    // the old cookie no longer lets anyone in: same answer, no mail, an access request instead
    let n = t.mails().len();
    assert_eq!(t.post("/api/auth/start", &[("cookie", &c)], json!({"name": "Gina", "email": "gina@example.ch"})).await.status, 200);
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(t.mails().len(), n, "no mail through a stopped link");
    let gina = t.contact("gina@example.ch").await;
    assert_eq!((gina["status"].as_str(), gina["group"].is_null()), (Some("pending"), true));
    assert!(t.get("/api/me", &[("cookie", &c)]).await.json().get("invite").is_none());

    // unknown codes, a code under the wrong group and an unknown code to stop
    assert_eq!(t.get("/altyca/zzzzzzzzzz", &[]).await.status, StatusCode::NOT_FOUND);
    let fam = t.new_link("family").await;
    assert_eq!(t.get(&format!("/altyca/{}", fam["code"].as_str().unwrap()), &[]).await.status, StatusCode::NOT_FOUND);
    assert_eq!(t.call("DELETE", "/api/invites/zzzzzzzzzz", &[("authorization", &sync)], Body::empty()).await.status, StatusCode::NOT_FOUND);
    assert_eq!(t.call("DELETE", &format!("/api/invites/{code}"), &[], Body::empty()).await.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_removed_reader_stays_out_even_with_a_link() {
    let t = setup().await;
    let sync = format!("Bearer {SYNC}");
    t.call("DELETE", "/api/readers/hans@example.ch", &[("authorization", &sync)], Body::empty()).await;
    let l = t.new_link("family").await;
    t.post("/api/auth/start", &[], json!({"name": "Hans", "email": "hans@example.ch", "invite": l["code"]})).await;
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert!(t.mails().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn link_names_and_codes_are_checked_and_web_files_still_load() {
    let t = setup().await;
    let sync = format!("Bearer {SYNC}");
    std::fs::create_dir_all(t.app.web.join("js")).unwrap();
    std::fs::write(t.app.web.join("js/app.js"), "ok()").unwrap();
    std::fs::write(t.app.web.join("index.html"), "<html></html>").unwrap();
    for (g, code) in [("api", None), ("media", None), ("js", None), ("Fam ily", None), ("-x", None), ("", None), ("family", Some("short")), ("family", Some("has space here"))] {
        let mut b = json!({"group": g});
        if let Some(c) = code {
            b["code"] = json!(c);
        }
        assert_eq!(t.post("/api/invites", &[("authorization", &sync)], b).await.status, StatusCode::BAD_REQUEST, "{g} {code:?}");
    }
    for weak in ["sommerxx", "12345678", "abc-1"] {
        assert_eq!(t.post("/api/invites", &[("authorization", &sync)], json!({"group": "family", "code": weak})).await.status, StatusCode::BAD_REQUEST, "{weak}");
    }
    let r = t.post("/api/invites", &[("authorization", &sync)], json!({"group": "family", "code": "sommer-2027"})).await;
    assert_eq!(r.json()["path"], "family/sommer-2027");
    assert_eq!(t.post("/api/invites", &[("authorization", &sync)], json!({"group": "altyca", "code": "sommer-2027"})).await.status, StatusCode::CONFLICT);
    // two-part paths that are no link are the web pages as before
    assert_eq!(t.get("/js/app.js", &[]).await.body, b"ok()");
    assert_eq!(t.get("/", &[]).await.status, StatusCode::OK);
    assert_eq!(t.call("POST", "/family/sommer-2027", &[], Body::empty()).await.status, StatusCode::METHOD_NOT_ALLOWED);
}

#[tokio::test(flavor = "multi_thread")]
async fn contacts_carry_the_group_down_and_up() {
    let t = setup().await;
    let now = crate::util::now_secs();
    let r = t.put_json("/api/sync/contacts", json!({"changes": [
        {"email": "ida@example.ch", "name": "Ida", "group": "Friends", "updated": now - 5},
        {"email": "jan@example.ch", "name": "Jan", "group": "no such/name", "updated": now - 5},
        {"email": "kai@example.ch", "name": "Kai", "group": 7, "updated": now - 5},
    ]})).await.json();
    assert_eq!(r["results"][0]["applied"], true);
    assert!(r["results"][1]["error"].as_str().unwrap().contains("group"));
    assert!(r["results"][2]["error"].as_str().unwrap().contains("group"));
    assert_eq!(t.contact("ida@example.ch").await["group"], "friends");
    // move to another group, then take it away
    t.put_json("/api/sync/contacts", json!({"changes": [{"email": "ida@example.ch", "group": "family", "updated": now - 3}]})).await;
    assert_eq!(t.contact("ida@example.ch").await["group"], "family");
    // an older change loses
    let r = t.put_json("/api/sync/contacts", json!({"changes": [{"email": "ida@example.ch", "group": "altyca", "updated": now - 100}]})).await.json();
    assert_eq!(r["results"][0]["applied"], false);
    t.put_json("/api/sync/contacts", json!({"changes": [{"email": "ida@example.ch", "group": "", "updated": now - 1}]})).await;
    assert!(t.contact("ida@example.ch").await["group"].is_null());
    // guests.json-only addresses have no group
    t.write("guests.json", &json!(["lea@example.ch"]).to_string());
    assert!(t.contact("lea@example.ch").await["group"].is_null());
}

#[test]
fn older_tables_get_the_group_columns() {
    let db = rusqlite::Connection::open_in_memory().unwrap();
    db.execute_batch(
        "CREATE TABLE readers(id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, status TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, last_seen INTEGER, invited_by TEXT NOT NULL DEFAULT 'self', first_signin INTEGER, last_signin INTEGER, updated INTEGER NOT NULL DEFAULT 0);
         CREATE TABLE signin_codes(id INTEGER PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL, code_hash TEXT NOT NULL, link_hash TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0, mailed INTEGER NOT NULL DEFAULT 0);
         INSERT INTO readers(email, name, status, created) VALUES ('anna@example.ch', 'Anna', 'active', 100);",
    )
    .unwrap();
    crate::auth::migrate(&db).unwrap();
    crate::auth::migrate(&db).unwrap();
    db.execute("INSERT INTO signin_codes(email, name, code_hash, link_hash, created, expires, invite) VALUES ('a','a','h','l',1,2,'c')", []).unwrap();
    let l = crate::contacts::list(&db, &[]).unwrap();
    assert!(l[0]["group"].is_null());
}

#[tokio::test(flavor = "multi_thread")]
async fn guessing_link_codes_hits_the_per_network_limit() {
    let t = setup_with(|s| s.ip_per_hour = 5).await;
    let l = t.new_link("family").await;
    let good = format!("/family/{}", l["code"].as_str().unwrap());
    for i in 0..5 {
        assert_eq!(t.get(&format!("/family/guess{i:05}"), &[]).await.status, StatusCode::NOT_FOUND);
    }
    // the right link now looks like any unknown path, and /api/me says nothing either
    assert_eq!(t.get(&good, &[]).await.status, StatusCode::NOT_FOUND);
    let c = format!("mini_invite={}", l["code"].as_str().unwrap());
    assert!(t.get("/api/me", &[("cookie", &c)]).await.json().get("invite").is_none());
    // from another network it still works
    assert_eq!(t.get(&good, &[("x-forwarded-for", "203.0.113.9")]).await.status, StatusCode::SEE_OTHER);
    // the guesses did not use up this network's sign-in tries
    t.write("guests.json", &json!(["mia@example.ch"]).to_string());
    assert_eq!(t.post("/api/auth/start", &[], json!({"name": "Mia", "email": "mia@example.ch"})).await.status, 200);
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

#[test]
fn trusted_proxy_ranges() {
    use crate::util::{in_net, parse_net};
    let n = parse_net("10.213.0.0/16").unwrap();
    assert!(in_net(&"10.213.4.1".parse().unwrap(), &n));
    assert!(!in_net(&"10.214.0.1".parse().unwrap(), &n));
    assert!(!in_net(&"::1".parse().unwrap(), &n));
    let one = parse_net("10.213.4.1").unwrap();
    assert_eq!(one.1, 32);
    assert!(in_net(&"10.213.4.1".parse().unwrap(), &one) && !in_net(&"10.213.4.2".parse().unwrap(), &one));
    assert!(parse_net("10.0.0.0/33").is_none() && parse_net("nonsense").is_none());
    assert!(in_net(&"fd00::5".parse().unwrap(), &parse_net("fd00::/8").unwrap()));
}

// ---------- print files (photobook, PER-89) ----------

#[tokio::test(flavor = "multi_thread")]
async fn print_files_upload_serve_expire() {
    let t = setup().await;
    let auth = format!("Bearer {SYNC}");
    let h = [("authorization", auth.as_str())];
    let id = "Abc123_-xyzXYZ0987654321";
    let pdf = b"%PDF-1.7\nbook\n%%EOF\n".to_vec();

    assert_eq!(t.call("PUT", &format!("/api/print/{id}/book-cover.pdf"), &[], pdf.clone()).await.status, 401, "upload needs the sync token");
    assert_eq!(t.call("PUT", &format!("/api/print/{id}/book-cover.pdf"), &[("authorization", &format!("Bearer {GPS}"))], pdf.clone()).await.status, 401);
    assert_eq!(t.call("PUT", "/api/print/short/book-cover.pdf", &h, pdf.clone()).await.status, 400, "the id is the secret: too short is refused");
    assert_eq!(t.call("PUT", &format!("/api/print/{id}/..%2Fx.pdf"), &h, pdf.clone()).await.status, 400);
    assert_eq!(t.call("PUT", &format!("/api/print/{id}/book.exe"), &h, pdf.clone()).await.status, 400);
    assert_eq!(t.call("PUT", &format!("/api/print/{id}/book-cover.pdf"), &h, b"<html>".to_vec()).await.status, 415, "only PDFs");

    let up = t.call("PUT", &format!("/api/print/{id}/book-cover.pdf"), &h, pdf.clone()).await;
    assert_eq!(up.status, 200);
    let expires = up.json()["expires"].as_i64().unwrap();
    assert!((expires - crate::util::now_secs() - 24 * 3600).abs() < 5, "24 hours from the first file");
    assert_eq!(up.json()["sha256"], crate::util::sha_hex(&pdf));
    let wrong_sha = t.call("PUT", &format!("/api/print/{id}/book-interior.pdf"), &[h[0], ("x-sha256", "00")], pdf.clone()).await;
    assert_eq!(wrong_sha.status, 422);

    // Public: the printer downloads it without signing in.
    let got = t.get(&format!("/print/{id}/book-cover.pdf"), &[]).await;
    assert_eq!(got.status, 200);
    assert_eq!(got.body, pdf);
    assert_eq!(got.h(header::CONTENT_TYPE), "application/pdf");
    assert_eq!(got.h(header::HeaderName::from_static("x-robots-tag")), "noindex, nofollow");
    assert_eq!(t.get(&format!("/print/{id}/book-interior.pdf"), &[]).await.status, 404);
    assert_eq!(t.get("/print/Abc123_-xyzXYZ0987654322/book-cover.pdf", &[]).await.status, 404, "another id finds nothing");
    assert!(!t.app.content.join("print").exists(), "print files never land in content/");

    // Time up: gone, and swept from disk.
    let dir = t.app.data.join("print").join(id);
    std::fs::write(dir.join(".expires"), (crate::util::now_secs() - 1).to_string()).unwrap();
    assert_eq!(t.get(&format!("/print/{id}/book-cover.pdf"), &[]).await.status, 404);
    assert!(!dir.exists());

    // Deleted early by the owner.
    let other = "Zzz123_-xyzXYZ0987654321";
    assert_eq!(t.call("PUT", &format!("/api/print/{other}/book.pdf"), &h, pdf.clone()).await.status, 200);
    assert_eq!(t.call("DELETE", &format!("/api/print/{other}"), &[], "").await.status, 401);
    assert_eq!(t.call("DELETE", &format!("/api/print/{other}"), &h, "").await.json()["deleted"], true);
    assert_eq!(t.get(&format!("/print/{other}/book.pdf"), &[]).await.status, 404);
}

// ---------- strangers never get guest-only content (FERN-19) ----------

/// Markers planted in guest-only places; none may appear in anything a stranger receives.
const SECRETS: [&str; 12] = [
    "GUEST-DAY-TEXT", "GUEST-DAY-CAPTION", "GUEST-PHOTO-CAPTION", "PRIVATE-NOTE", "secret-contact@example.org", "+41 79 000 00 00",
    "COMMENT-FROM-ANNA", "geheimreise", "99.25", "12.3456", "77.7", "SIDE-TRIP-TEXT",
];

/// The example trip (public) with: a guest day (2), a guest photo inside public day 3, a guest side trip on the
/// date of day 3, private fields and contacts on a public day and on the trip, an unlisted file in a public day's
/// folder, a whole guest-only trip, a comment and a heart on a public day, GPS and live weather.
async fn stranger_fixture() -> (T, String) {
    let t = setup().await;
    let ep = |f: &str| format!("trips/{TRIP}/entries/{f}");
    let edit = |rel: &str, f: &dyn Fn(&mut Value)| {
        let p = t.app.content.join(rel);
        let mut v: Value = serde_json::from_slice(&std::fs::read(&p).unwrap()).unwrap();
        f(&mut v);
        std::fs::write(&p, v.to_string()).unwrap();
    };
    edit(&ep("2026-11-02-tag-2-am-see.json"), &|v| {
        v["content"] = json!("GUEST-DAY-TEXT");
        v["media"][0]["caption"] = json!("GUEST-DAY-CAPTION");
        v["coordinates"] = json!({"lat": 12.3456, "lng": 12.3456});
        v["weather"] = json!({"code": 1, "tempMax": 99.25});
    });
    edit(&ep("2026-11-03-tag-3-heimreise.json"), &|v| {
        v["media"][1]["visibility"] = json!("guest");
        v["media"][1]["caption"] = json!("GUEST-PHOTO-CAPTION");
    });
    edit(&ep("2026-11-01-tag-1-ankunft.json"), &|v| {
        v["private"] = json!("PRIVATE-NOTE");
        v["notes"] = json!("PRIVATE-NOTE");
        v["contacts"] = json!([{"name": "X", "email": "secret-contact@example.org", "phone": "+41 79 000 00 00"}]);
    });
    edit(&format!("trips/{TRIP}/trip.json"), &|v| {
        v["people"][0]["email"] = json!("secret-contact@example.org");
        v["people"][0]["phone"] = json!("+41 79 000 00 00");
        v["contacts"] = json!(["secret-contact@example.org"]);
        v["private"] = json!("PRIVATE-NOTE");
    });
    // a guest side trip on the same date as public day 3
    t.write(&ep("2026-11-03-z-side-trip.json"), &json!({"title": "Side", "date": "2026-11-03", "visibility": "guest", "content": "SIDE-TRIP-TEXT", "status": "published",
        "media": [{"src": format!("/media/{TRIP}/tag-3-heimreise/side.jpg"), "caption": "GUEST-PHOTO-CAPTION"}]}).to_string());
    let jpg = std::fs::read(t.app.content.join(format!("trips/{TRIP}/media/tag-3-heimreise/p0.jpg"))).unwrap();
    std::fs::write(t.app.content.join(format!("trips/{TRIP}/media/tag-3-heimreise/side.jpg")), &jpg).unwrap();
    // a file nobody listed, in a public day's folder (e.g. synced before the entry was written)
    std::fs::write(t.app.content.join(format!("trips/{TRIP}/media/tag-1-ankunft/unlisted.jpg")), &jpg).unwrap();
    // a whole guest-only trip
    t.write("trips/geheimreise/trip.json", &json!({"title": "geheimreise", "dates": {"from": "2026-12-01", "to": "2026-12-02"}, "cover": "/media/geheimreise/d1/a.jpg"}).to_string());
    t.write("trips/geheimreise/entries/2026-12-01-d1.json", &json!({"title": "geheimreise", "date": "2026-12-01", "visibility": "public", "status": "published", "media": [{"src": "/media/geheimreise/d1/a.jpg", "visibility": "public"}]}).to_string());
    std::fs::create_dir_all(t.app.content.join("trips/geheimreise/media/d1")).unwrap();
    std::fs::write(t.app.content.join("trips/geheimreise/media/d1/a.jpg"), &jpg).unwrap();
    // live weather and a recent GPS fix
    t.write("weather/now.json", &json!({"t": 1, "temp": 77.7}).to_string());
    t.write("weather/2026-10.jsonl", &format!("{}\n", json!({"t": 1_790_000_000, "lat": 12.3456, "lon": 12.3456, "temp": 77.7})));
    // a reader comments and hearts a public day
    let tok = t.sign_in("Anna", "anna@example.com").await;
    let c = cookie(&tok);
    let day1 = "2026-11-01-tag-1-ankunft";
    assert_eq!(t.post("/api/comments", &[("cookie", &c)], json!({"trip": TRIP, "day": day1, "text": "COMMENT-FROM-ANNA"})).await.status, 200);
    assert_eq!(t.post("/api/react", &[("cookie", &c)], json!({"trip": TRIP, "day": day1})).await.status, 200);
    (t, tok)
}

/// Every guest-only media URL of the fixture, plus guesses (unlisted file, other case, guest trip cover).
fn guest_media_urls() -> Vec<String> {
    let mut v: Vec<String> = ["tag-2-am-see/p0.jpg", "tag-2-am-see/p1.jpg", "tag-2-am-see/p2.jpg", "tag-3-heimreise/p1.jpg", "tag-3-heimreise/side.jpg", "tag-1-ankunft/unlisted.jpg", "tag-3-heimreise/P1.JPG"]
        .iter().map(|f| format!("/media/{TRIP}/{f}")).collect();
    v.push("/media/geheimreise/d1/a.jpg".into());
    v
}

fn no_secret(what: &str, body: &[u8]) {
    let s = String::from_utf8_lossy(body);
    for m in SECRETS {
        assert!(!s.contains(m), "{what} leaks {m:?}: {s}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn stranger_json_has_nothing_guest_only() {
    let (t, tok) = stranger_fixture().await;
    let idx = t.get("/api/index.json", &[]).await;
    assert_eq!(idx.status, 200);
    no_secret("index", &idx.body);
    let trips = idx.json()["trips"].as_array().unwrap().clone();
    // the example content has more public trips; the guest-only one must not be among them
    assert!(trips.iter().all(|r| r["id"] != "geheimreise"), "the guest-only trip is not listed");
    assert!(trips.iter().any(|r| r["id"] == TRIP));
    let p = t.get(&format!("/api/trips/{TRIP}.json"), &[]).await;
    assert_eq!(p.status, 200);
    no_secret("public trip", &p.body);
    let pj = p.json();
    let body = String::from_utf8_lossy(&p.body).to_string();
    // whole guest day, guest photo of a public day, guest side trip: absent
    assert!(!body.contains("2026-11-02") && !body.contains("tag-2-am-see") && !body.contains("tag-3-heimreise/p1.jpg") && !body.contains("side.jpg"));
    let ids: Vec<&str> = pj["entries"].as_array().unwrap().iter().map(|e| e["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["2026-11-01-tag-1-ankunft", "2026-11-03-tag-3-heimreise"]);
    // the route of a date that also has a guest entry stays hidden; the public-only date keeps it
    let days: Vec<&str> = pj["track"].as_array().unwrap().iter().map(|s| s["day"].as_str().unwrap()).collect();
    assert_eq!(days, ["2026-11-01"]);
    // no money, no comments or hearts inline
    for k in ["budget", "costTotalCHF", "comments", "reactions", "contacts", "private"] {
        assert!(pj.get(k).is_none(), "public trip has {k}");
    }
    for e in pj["entries"].as_array().unwrap() {
        for k in ["costs", "private", "notes", "contacts", "comments"] {
            assert!(e.get(k).is_none(), "public entry has {k}");
        }
        assert!(e["media"].as_array().unwrap().iter().all(|m| m["vis"] == "public"));
    }
    assert_eq!(pj["people"], json!(["Test"]), "only the nickname of a person");
    // index counts are counts of what a stranger can open, not of everything
    let row = trips.iter().find(|r| r["id"] == TRIP).unwrap();
    assert_eq!(row["days"], json!(2));
    let photos: usize = pj["entries"].as_array().unwrap().iter().map(|e| e["media"].as_array().unwrap().len()).sum();
    assert_eq!(row["photos"], json!(photos));
    assert!(row.get("budget").is_none() && row.get("costTotalCHF").is_none());
    // the guest-only trip looks like a missing one, with or without .json, also by guessing
    for u in ["/api/trips/geheimreise.json", "/api/trips/geheimreise", "/api/trips/GEHEIMREISE.json"] {
        let r = t.get(u, &[]).await;
        assert_eq!(r.status, 404, "{u}");
        assert_eq!(r.body, t.get("/api/trips/does-not-exist.json", &[]).await.body, "same answer as a missing trip");
        no_secret(u, &r.body);
    }
    // a reader sees all of it (the markers are really there)
    let g = t.get(&format!("/api/trips/{TRIP}.json"), &[("cookie", &cookie(&tok))]).await;
    let gb = String::from_utf8_lossy(&g.body);
    assert!(gb.contains("GUEST-DAY-TEXT") && gb.contains("GUEST-PHOTO-CAPTION") && gb.contains("SIDE-TRIP-TEXT"));
    assert!(!gb.contains("PRIVATE-NOTE") && !gb.contains("secret-contact@example.org"), "private fields and contacts reach nobody");
    assert_eq!(t.get("/api/trips/geheimreise.json", &[("cookie", &cookie(&tok))]).await.status, 200);
}

#[tokio::test(flavor = "multi_thread")]
async fn stranger_gets_no_guest_media_in_any_form() {
    let (t, tok) = stranger_fixture().await;
    let c = cookie(&tok);
    // a reader first fetches every size, so the resized copies sit in the cache
    for u in guest_media_urls().iter().filter(|u| !u.contains("unlisted") && !u.contains("P1.JPG")) {
        for w in ["", "?w=640", "?w=1280", "?w=2000"] {
            assert_eq!(t.get(&format!("{u}{w}"), &[("cookie", &c)]).await.status, 200, "reader {u}{w}");
        }
    }
    let etag = t.get(&format!("/media/{TRIP}/tag-2-am-see/p0.jpg?w=640"), &[("cookie", &c)]).await.h(header::ETAG);
    let missing = t.get(&format!("/media/{TRIP}/tag-2-am-see/nope.jpg"), &[]).await;
    assert_eq!(missing.status, 404);
    let bad_session = cookie(&crate::auth::sign_session(b"wrong-secret", "x", crate::util::now_secs() + 99));
    let bearer_sync = format!("Bearer {SYNC}");
    let tries: Vec<(&str, Vec<(&str, &str)>)> = vec![
        ("", vec![]), ("?w=640", vec![]), ("?w=1280", vec![]), ("?w=2000", vec![]), ("?v=0123456789", vec![]), ("?w=640&v=abc", vec![]),
        ("", vec![("range", "bytes=0-99")]), ("?w=640", vec![("range", "bytes=0-")]), ("?w=640", vec![("if-none-match", &etag)]),
        ("?g=garbage", vec![]), ("?g=s1.x.9999999999.00", vec![]), ("", vec![("cookie", &bad_session)]), ("", vec![("cookie", "mini_session=")]),
        ("", vec![("authorization", &bearer_sync)]), ("?w=999", vec![]),
    ];
    for u in guest_media_urls() {
        for (q, h) in &tries {
            let r = t.get(&format!("{u}{q}"), h).await;
            assert_eq!(r.status, 404, "stranger {u}{q} {h:?}");
            assert_eq!(r.body, missing.body, "{u}{q}: same answer as a missing file");
            assert!(r.h(header::CACHE_CONTROL).contains("no-store"), "{u}{q}: a 404 is never cached");
            assert!(r.h(header::CONTENT_RANGE).is_empty() && r.h(header::ETAG).is_empty());
        }
    }
    // path tricks around the check
    for u in [format!("/media/{TRIP}/tag-2-am-see/..%2fp0.jpg"), format!("/media/{TRIP}/tag-3-heimreise/%2e%2e%2ftag-2-am-see%2fp0.jpg"), format!("/media/{TRIP}/tag-2-am-see/p0.jpg%00.png"), format!("/media/{TRIP}/tag-2-am-see//p0.jpg"), "/media/geheimreise/d1/a.jpg/".into()] {
        assert_ne!(t.get(&u, &[]).await.status, 200, "{u}");
    }
    // public photos still work for strangers
    assert_eq!(t.get(&format!("/media/{TRIP}/tag-3-heimreise/p0.jpg?w=640"), &[]).await.status, 200);
    assert_eq!(t.get(&format!("/media/{TRIP}/tag-1-ankunft/cover.jpg"), &[("range", "bytes=0-9")]).await.status, 206);
}

#[tokio::test(flavor = "multi_thread")]
async fn stranger_gets_no_comments_gps_weather_live_or_owner_data() {
    let (t, _tok) = stranger_fixture().await;
    let urls = [
        format!("/api/comments?trip={TRIP}"), format!("/api/comments?trip={TRIP}&day=2026-11-01-tag-1-ankunft"), format!("/api/reactions?trip={TRIP}"),
        "/api/now".into(), "/api/sync/manifest".into(), "/api/sync/inbox".into(), "/api/readers".into(),
        "/api/sync/file/guests.json".into(), "/api/sync/file/config.json".into(), "/api/sync/file/gps/2026-10.jsonl".into(), "/api/sync/file/weather/now.json".into(),
        "/api/sync/file/weather/2026-10.jsonl".into(), format!("/api/sync/file/trips/{TRIP}/entries/2026-11-02-tag-2-am-see.json"), format!("/api/sync/file/trips/{TRIP}/media/tag-2-am-see/p0.jpg"),
        "/api/sync/file/figures/a.svg".into(), "/api/sync/manifest?t=wrong".into(), "/api/now?g=garbage".into(),
    ];
    for u in &urls {
        let r = t.get(u, &[]).await;
        assert!(r.status == 401 || r.status == 403, "{u}: {}", r.status);
        no_secret(u, &r.body);
        assert!(r.h(header::CACHE_CONTROL).contains("no-store"), "{u}");
    }
    // the owner's files are not reachable through the web folder either
    std::fs::create_dir_all(t.dir.join("web")).unwrap();
    std::fs::write(t.dir.join("web/index.html"), "<!doctype html><title>mini</title>").unwrap();
    for u in ["/content/config.json", "/content/guests.json", "/guests.json", "/mini.sqlite", "/secret.key", "/cache/", "/content/gps/2026-10.jsonl", "/../content/guests.json", "/..%2fcontent%2fguests.json", "/..%2fmini.sqlite", "/figures/a.svg", "/gps/2026-10.jsonl", "/weather/now.json", &format!("/content/trips/{TRIP}/media/tag-2-am-see/p0.jpg")] {
        let r = t.get(u, &[]).await;
        assert_ne!(r.status, 200, "{u}");
        no_secret(u, &r.body);
    }
    assert_eq!(t.get("/", &[]).await.status, 200, "the web page itself is served");
    // /api/me tells a stranger only how sign-in works
    let me = t.get("/api/me", &[]).await;
    assert_eq!(me.json(), json!({"signedIn": false, "allow": "invited"}));
}

#[tokio::test(flavor = "multi_thread")]
async fn ended_sessions_fall_back_to_the_public_view() {
    let (t, tok) = stranger_fixture().await;
    let c = cookie(&tok);
    let public = t.get(&format!("/api/trips/{TRIP}.json"), &[]).await.body;
    assert_ne!(t.get(&format!("/api/trips/{TRIP}.json"), &[("cookie", &c)]).await.body, public);
    // signed out: the same cookie is a stranger's again
    assert_eq!(t.post("/api/auth/signout", &[("cookie", &c)], json!({})).await.status, 200);
    let r = t.get(&format!("/api/trips/{TRIP}.json"), &[("cookie", &c)]).await;
    assert_eq!(r.body, public);
    assert_eq!(t.get(&format!("/media/{TRIP}/tag-2-am-see/p0.jpg?w=640"), &[("cookie", &c)]).await.status, 404);
    // removed reader: same
    let tok2 = t.sign_in("Ben", "ben@example.com").await;
    assert!(t.call("DELETE", "/api/readers/ben@example.com", &[("authorization", &format!("Bearer {SYNC}"))], Body::empty()).await.status.is_success());
    assert_eq!(t.get(&format!("/api/trips/{TRIP}.json"), &[("cookie", &cookie(&tok2))]).await.body, public);
    assert_eq!(t.get(&format!("/media/{TRIP}/tag-2-am-see/p0.jpg?g={tok2}"), &[]).await.status, 404);
    assert_eq!(t.get("/api/now", &[("cookie", &cookie(&tok2))]).await.status, 401);
}

#[tokio::test(flavor = "multi_thread")]
async fn guest_answers_are_private_and_vary_on_the_session() {
    let (t, tok) = stranger_fixture().await;
    let c = cookie(&tok);
    let guest_urls = [
        "/api/index.json".to_string(), format!("/api/trips/{TRIP}.json"), "/api/trips/geheimreise.json".into(),
        format!("/media/{TRIP}/tag-2-am-see/p0.jpg"), format!("/media/{TRIP}/tag-2-am-see/p0.jpg?w=640"), format!("/media/{TRIP}/tag-2-am-see/p0.jpg?w=2000&v=abc"),
        format!("/api/comments?trip={TRIP}"), format!("/api/reactions?trip={TRIP}"), "/api/now".into(), "/api/me".into(),
    ];
    for u in &guest_urls {
        let r = t.get(u, &[("cookie", &c)]).await;
        assert_eq!(r.status, 200, "{u}");
        let cc = r.h(header::CACHE_CONTROL);
        assert!(cc.starts_with("private"), "{u}: Cache-Control {cc:?}");
        assert!(!cc.contains("public"), "{u}");
    }
    // a Range request and a 304 for a guest-only photo stay private too
    let u = format!("/media/{TRIP}/tag-2-am-see/p0.jpg");
    let r = t.get(&u, &[("cookie", &c), ("range", "bytes=0-9")]).await;
    assert_eq!(r.status, 206);
    assert!(r.h(header::CACHE_CONTROL).starts_with("private"));
    let r = t.get(&format!("{u}?w=640"), &[("cookie", &c)]).await;
    let r2 = t.get(&format!("{u}?w=640"), &[("cookie", &c), ("if-none-match", &r.h(header::ETAG))]).await;
    assert_eq!(r2.status, 304);
    assert!(r2.h(header::CACHE_CONTROL).starts_with("private"));
    // answers that depend on the session say so, so a cache never hands one person's answer to another
    // (a stranger's 404 on a guest photo is no-store, so it needs no Vary; a public photo has one)
    for (u, stranger) in [("/api/index.json".to_string(), true), (format!("/api/trips/{TRIP}.json"), true), (format!("{u}?w=640"), false), (format!("/media/{TRIP}/tag-3-heimreise/p0.jpg?w=640"), true)] {
        for h in [vec![("cookie", c.as_str())]].into_iter().chain(stranger.then(Vec::new)) {
            let v = t.get(&u, &h).await.h(header::VARY);
            assert!(v.contains("Cookie") && v.contains("Authorization"), "{u}: Vary {v:?}");
        }
    }
    let e = t.get(&format!("/api/trips/{TRIP}.json"), &[("cookie", &c)]).await.h(header::ETAG);
    let r = t.get(&format!("/api/trips/{TRIP}.json"), &[("cookie", &c), ("if-none-match", &e)]).await;
    assert_eq!(r.status, 304);
    assert!(r.h(header::CACHE_CONTROL).starts_with("private") && r.h(header::VARY).contains("Cookie"));
    // a stranger sending the reader's ETag gets the public body, never a 304 on the reader's version
    let s = t.get(&format!("/api/trips/{TRIP}.json"), &[("if-none-match", &e)]).await;
    assert_eq!(s.status, 200);
    no_secret("stranger with reader etag", &s.body);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_trip_with_only_guest_days_shows_no_track_hint() {
    let t = setup().await;
    for f in ["2026-11-01-tag-1-ankunft.json", "2026-11-03-tag-3-heimreise.json"] {
        let p = t.app.content.join(format!("trips/{TRIP}/entries/{f}"));
        let mut v: Value = serde_json::from_slice(&std::fs::read(&p).unwrap()).unwrap();
        v["visibility"] = json!("guest");
        std::fs::write(&p, v.to_string()).unwrap();
    }
    let idx = t.get("/api/index.json", &[]).await.json();
    let row = idx["trips"].as_array().unwrap().iter().find(|r| r["id"] == TRIP).unwrap();
    assert_eq!(row["days"], json!(0));
    assert_eq!(row["photos"], json!(0));
    assert_eq!(row["hasTrack"], json!(false), "no hint that a route exists");
    assert!(row["center"].is_null(), "no centre point from guest days");
    let p = t.get(&format!("/api/trips/{TRIP}.json"), &[]).await.json();
    assert_eq!(p["track"], json!([]));
    assert!(p["cover"].is_null(), "no guest photo as cover");
}

// ---------- weekly teaser mail ----------

const DAY2: &str = "2026-11-02-tag-2-am-see";

fn tiny_png() -> String {
    use base64::Engine;
    let img = image::RgbImage::from_pixel(4, 2, image::Rgb([200, 210, 220]));
    let mut out = std::io::Cursor::new(vec![]);
    image::DynamicImage::ImageRgb8(img).write_to(&mut out, image::ImageFormat::Png).unwrap();
    base64::engine::general_purpose::STANDARD.encode(out.into_inner())
}

fn teaser(week: &str) -> Value {
    json!({
        "week": week,
        "mail": {"trip": TRIP, "day": DAY2, "photo": format!("media/{TRIP}/tag-2-am-see/p0.jpg"), "from": "2026-11-01", "to": "2026-11-03"},
        "texts": {
            "de": "subject: Woche 1: Am See\nheader: Woche 1 · 1.–3. Nov.\nbutton: Am See\ncaption: Der See\nstats: 3 Tage · 6 Fotos\nsignature: Test und Test\n---\nZwei Sätze vom See.",
            "en": "subject: Week 1: By the lake\nheader: Week 1 · 1–3 Nov\nbutton: By the lake\ncaption: The lake\nstats: 3 days · 6 photos\nsignature: Test and Test\n---\nTwo sentences from the lake."
        },
        "map": tiny_png(),
    })
}

impl T {
    async fn wait_job(&self) -> Value {
        let sync = format!("Bearer {SYNC}");
        for _ in 0..200 {
            let s = self.get("/api/mail/status", &[("authorization", &sync)]).await.json();
            if s["job"]["running"] == json!(false) {
                return s;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        panic!("send did not finish");
    }
    /// The readers for the teaser tests: Anna (signed in, German), Béla (English), Eve (no teasers).
    async fn readers_for_teaser(&self) -> String {
        let tok = self.sign_in("Anna", "anna@example.ch").await;
        let sync = format!("Bearer {SYNC}");
        let r = self
            .call("PUT", "/api/sync/contacts", &[("authorization", &sync), ("content-type", "application/json")],
                json!({"changes": [
                    {"email": "bela@example.ch", "name": "Béla", "lang": "en"},
                    {"email": "eve@example.ch", "name": "Eve", "mail": "off"}
                ]}).to_string())
            .await;
        assert_eq!(r.status, 200, "{}", String::from_utf8_lossy(&r.body));
        // Anna picks German on the site
        assert_eq!(self.post("/api/me/prefs", &[("cookie", &cookie(&tok))], json!({"lang": "de"})).await.status, 200);
        tok
    }
}

fn teaser_mails(t: &T) -> Vec<Mail> {
    // the sign-in mail has an HTML part too; every teaser (also a test one) links its settings page
    t.mails().into_iter().filter(|m| m.html.is_some() && m.body.contains("mail/prefs?u=")).collect()
}

fn key_of(m: &Mail) -> String {
    let i = m.body.find("mail/open?k=").unwrap() + 12;
    m.body[i..].split(|c: char| c.is_whitespace() || c == '&').next().unwrap().to_string()
}

fn unsub_of(m: &Mail) -> String {
    let h = &m.headers.iter().find(|(k, _)| k == "List-Unsubscribe").unwrap().1;
    let i = h.find("?u=").unwrap() + 3;
    h[i..].trim_end_matches('>').to_string()
}

#[tokio::test(flavor = "multi_thread")]
async fn teaser_goes_to_each_reader_once_in_their_language() {
    let t = setup_with(|s| s.mail_gap_ms = 0).await;
    t.readers_for_teaser().await;
    let sync = format!("Bearer {SYNC}");
    let r = t.post("/api/mail/send", &[("authorization", &sync)], teaser("2026-W45")).await;
    assert_eq!(r.status, 200, "{}", String::from_utf8_lossy(&r.body));
    assert_eq!(r.json()["total"], 2, "Eve said no to teasers: {}", r.json());
    assert_eq!(r.json()["languages"], json!({"de": 1, "en": 1}));
    let s = t.wait_job().await;
    assert_eq!(s["job"]["done"], 2);
    assert_eq!(s["log"].as_array().unwrap().iter().filter(|l| l["status"] == "sent").count(), 2);

    let ms = teaser_mails(&t);
    assert_eq!(ms.len(), 2);
    let anna = ms.iter().find(|m| m.to == "anna@example.ch").unwrap();
    let bela = ms.iter().find(|m| m.to == "bela@example.ch").unwrap();
    assert_eq!(anna.subject, "Woche 1: Am See");
    assert_eq!(bela.subject, "Week 1: By the lake");
    assert!(anna.html.as_ref().unwrap().contains("Hoi Anna,"));
    assert!(bela.html.as_ref().unwrap().contains("Hi Béla,") && bela.body.contains("Two sentences from the lake."));
    assert!(anna.headers.iter().any(|(k, v)| k == "List-Unsubscribe-Post" && v == "List-Unsubscribe=One-Click"));
    assert!(anna.headers.iter().any(|(k, v)| k == "List-Unsubscribe" && v.starts_with("<https://mini.test/a/travel/api/mail/unsubscribe?u=")));
    assert_ne!(key_of(anna), key_of(bela), "every person has an own key");

    // the photo and the map have public addresses that cannot be guessed; no other image (no tracking pixel)
    let html = anna.html.as_ref().unwrap();
    let imgs: Vec<&str> = html.match_indices("src=\"").map(|(i, _)| html[i + 5..].split('"').next().unwrap()).collect();
    assert_eq!(imgs.len(), 2);
    for u in &imgs {
        let path = u.strip_prefix("https://mini.test/a/travel").unwrap();
        let g = t.get(path, &[]).await;
        assert_eq!(g.status, 200, "{path}");
        assert!(g.h(header::CACHE_CONTROL).contains("public"));
    }
    assert_eq!(t.get("/api/mail/img/0000000000000000000000000000000000000000.jpg", &[]).await.status, 404);

    // sending the same draft again sends nobody twice
    let r = t.post("/api/mail/send", &[("authorization", &sync)], teaser("2026-W45")).await;
    assert_eq!((r.json()["total"].clone(), r.json()["alreadySent"].clone()), (json!(0), json!(2)));
    assert_eq!(teaser_mails(&t).len(), 2);
    // only the owner sends
    assert_eq!(t.post("/api/mail/send", &[], teaser("2026-W45")).await.status, 401);
    assert_eq!(t.get("/api/mail/status", &[]).await.status, 401);
}

#[tokio::test(flavor = "multi_thread")]
async fn teaser_refuses_private_photos_and_unpublished_days() {
    let t = setup_with(|s| s.mail_gap_ms = 0).await;
    let sync = format!("Bearer {SYNC}");
    let mut b = teaser("2026-W45");
    b["mail"]["photo"] = json!(format!("media/{TRIP}/tag-2-am-see/not-in-any-entry.jpg"));
    assert_eq!(t.post("/api/mail/send", &[("authorization", &sync)], b).await.status, 400);
    let mut b = teaser("2026-W45");
    b["mail"]["day"] = json!("2026-12-24-not-a-day");
    assert_eq!(t.post("/api/mail/send", &[("authorization", &sync)], b).await.status, 400);
    let mut b = teaser("../W45");
    b["week"] = json!("../W45");
    assert_eq!(t.post("/api/mail/send", &[("authorization", &sync)], b).await.status, 400);
}

#[tokio::test(flavor = "multi_thread")]
async fn teaser_link_signs_in_once_and_opens_the_day() {
    let t = setup_with(|s| s.mail_gap_ms = 0).await;
    t.readers_for_teaser().await;
    let sync = format!("Bearer {SYNC}");
    t.post("/api/mail/send", &[("authorization", &sync)], teaser("2026-W45")).await;
    t.wait_job().await;
    let ms = teaser_mails(&t);
    let bela = ms.iter().find(|m| m.to == "bela@example.ch").unwrap();
    let k = key_of(bela);

    // the button's page: opens exactly that day and takes the key out of the address
    let p = t.get(&format!("/mail/open?k={k}"), &[]).await;
    assert_eq!(p.status, 200);
    let page = String::from_utf8_lossy(&p.body).to_string();
    assert!(page.contains(&format!("https://mini.test/a/travel/?trip={TRIP}&day={DAY2}")), "{page}");
    assert!(page.contains("history.replaceState") && page.contains("no-referrer"));
    assert!(String::from_utf8_lossy(&t.get(&format!("/mail/open?k={k}&to=week"), &[]).await.body).contains("&from=2026-11-01"));

    // Béla never signed in: the key does it (a guest-only day is then readable)
    let r = t.post("/api/auth/mail-key", &[], json!({"key": k})).await;
    assert_eq!(r.status, 200, "{}", String::from_utf8_lossy(&r.body));
    assert!(r.h(header::SET_COOKIE).contains("Max-Age=31536000"), "365 days like a normal sign-in");
    let tok = r.json()["token"].as_str().unwrap().to_string();
    assert_eq!(r.json()["email"], "bela@example.ch");
    let g = t.get(&format!("/api/trips/{TRIP}.json"), &[("cookie", &cookie(&tok))]).await;
    assert_eq!(g.json()["entries"].as_array().unwrap().len(), 3);

    // a forwarded mail does not sign in a second person: the key works once
    assert_eq!(t.post("/api/auth/mail-key", &[], json!({"key": k})).await.status, 401);
    assert_eq!(t.post("/api/auth/mail-key", &[], json!({"key": "nope"})).await.status, 401);

    // a reader the owner blocks after the mail went out cannot use their key
    let anna = ms.iter().find(|m| m.to == "anna@example.ch").unwrap();
    assert_eq!(t.call("DELETE", "/api/readers/anna@example.ch", &[("authorization", &sync)], Body::empty()).await.status, 200);
    assert_eq!(t.post("/api/auth/mail-key", &[], json!({"key": key_of(anna)})).await.status, 401);
}

#[tokio::test(flavor = "multi_thread")]
async fn teaser_unsubscribe_one_click_and_settings_page() {
    let t = setup_with(|s| s.mail_gap_ms = 0).await;
    t.readers_for_teaser().await;
    let sync = format!("Bearer {SYNC}");
    t.post("/api/mail/send", &[("authorization", &sync)], teaser("2026-W45")).await;
    t.wait_job().await;
    let ms = teaser_mails(&t);
    let anna = ms.iter().find(|m| m.to == "anna@example.ch").unwrap();
    let u = unsub_of(anna);
    assert!(anna.body.contains(&format!("mail/prefs?u={u}")), "the footer link is the same person's");

    // the footer link's page shows the setting; opening it changes nothing
    let p = t.get(&format!("/mail/prefs?u={u}"), &[]).await;
    assert_eq!(p.status, 200);
    assert!(String::from_utf8_lossy(&p.body).contains("Keine Teaser mehr"));
    // RFC 8058 one click
    let r = t.call("POST", &format!("/api/mail/unsubscribe?u={u}"), &[("content-type", "application/x-www-form-urlencoded")], "List-Unsubscribe=One-Click").await;
    assert_eq!(r.status, 200);
    assert_eq!(t.call("POST", "/api/mail/unsubscribe?u=wrong", &[], Body::empty()).await.status, 404);
    let c = t.get("/api/sync/contacts", &[("authorization", &sync)]).await.json();
    let a = c["contacts"].as_array().unwrap().iter().find(|p| p["email"] == "anna@example.ch").unwrap().clone();
    assert_eq!(a["mail"], "off");
    assert!(a["updated"].as_i64().unwrap() > 0, "counts as a change for mini sync");

    // the next week's teaser leaves her out
    let r = t.post("/api/mail/send", &[("authorization", &sync)], teaser("2026-W46")).await;
    assert_eq!(r.json()["total"], 1);
    t.wait_job().await;
    assert!(!teaser_mails(&t).iter().skip(2).any(|m| m.to == "anna@example.ch"));

    // the settings page: teasers back on, language changed
    assert_eq!(t.post("/api/mail/prefs", &[], json!({"u": u, "mail": "weekly", "lang": "hu"})).await.json(), json!({"mail": "weekly", "lang": "hu"}));
    assert_eq!(t.post("/api/mail/prefs", &[], json!({"u": u, "mail": "daily"})).await.status, 400);
    assert_eq!(t.post("/api/mail/prefs", &[], json!({"u": "test", "mail": "off"})).await.status, 404);
    // a settings change never lets anyone in: Dora (invited, never signed in) unsubscribes, then the owner
    // takes her off the invite list; she can no longer sign in
    t.write("guests.json", &json!(["anna@example.ch", "dora@example.ch"]).to_string());
    let r = t.post("/api/mail/send", &[("authorization", &sync)], teaser("2026-W48")).await;
    assert_eq!(r.json()["total"], 3, "{}", r.json());
    t.wait_job().await;
    let dora = teaser_mails(&t).into_iter().find(|m| m.to == "dora@example.ch").unwrap();
    assert_eq!(t.call("POST", &format!("/api/mail/unsubscribe?u={}", unsub_of(&dora)), &[], Body::empty()).await.status, 200);
    t.write("guests.json", &json!(["anna@example.ch"]).to_string());
    let n = t.mails().len();
    t.post("/api/auth/start", &[], json!({"name": "Dora", "email": "dora@example.ch"})).await;
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(t.mails().len(), n, "no code for an address that is no longer invited");
    // the draft has no Hungarian: she gets English
    let r = t.post("/api/mail/send", &[("authorization", &sync)], teaser("2026-W47")).await;
    assert_eq!(r.json()["languages"], json!({"en": 2}));
}

#[tokio::test(flavor = "multi_thread")]
async fn teaser_test_mail_sends_every_language_to_the_owner_only() {
    let t = setup_with(|s| s.mail_gap_ms = 0).await;
    t.readers_for_teaser().await;
    let sync = format!("Bearer {SYNC}");
    let mut b = teaser("2026-W45");
    b["test"] = json!(true);
    b["to"] = json!(["owner@example.ch"]);
    let r = t.post("/api/mail/send", &[("authorization", &sync)], b.clone()).await;
    assert_eq!(r.status, 200, "{}", String::from_utf8_lossy(&r.body));
    assert_eq!(r.json()["total"], 2);
    t.wait_job().await;
    let ms = teaser_mails(&t);
    assert_eq!(ms.len(), 2);
    assert!(ms.iter().all(|m| m.to == "owner@example.ch" && m.subject.starts_with("[Test ") && m.headers.is_empty()));
    assert!(ms[0].body.contains(&format!("?trip={TRIP}&day={DAY2}")), "a test link opens the day but signs nobody in");
    // a test is not a send: the readers still get it afterwards
    let s = t.get("/api/mail/status?week=2026-W45", &[("authorization", &sync)]).await.json();
    assert_eq!(s["log"], json!([]));
    b["to"] = json!([]);
    assert_eq!(t.post("/api/mail/send", &[("authorization", &sync)], b).await.status, 400);
}

#[tokio::test(flavor = "multi_thread")]
async fn sign_in_keeps_the_readers_language() {
    let t = setup().await;
    t.write("guests.json", &json!(["cleo@example.ch"]).to_string());
    t.post("/api/auth/start", &[], json!({"name": "Cleo", "email": "cleo@example.ch", "lang": "hu"})).await;
    let m = t.mail(0).await.unwrap();
    assert_eq!(t.post("/api/auth/verify", &[], json!({"email": "cleo@example.ch", "code": m.subject.rsplit(' ').next().unwrap()})).await.status, 200);
    let c = t.get("/api/sync/contacts", &[("authorization", &format!("Bearer {SYNC}"))]).await.json();
    let p = c["contacts"].as_array().unwrap().iter().find(|p| p["email"] == "cleo@example.ch").unwrap().clone();
    assert_eq!((p["lang"].as_str(), p["mail"].as_str()), (Some("hu"), Some("weekly")));
    // the reader changes it on the site
    let tok = t.sign_in("Cleo", "cleo@example.ch").await;
    let r = t.post("/api/me/prefs", &[("cookie", &cookie(&tok))], json!({"lang": "en"})).await;
    assert_eq!(r.status, 200);
    assert_eq!(t.post("/api/me/prefs", &[], json!({"lang": "en"})).await.status, 401);
}

#[tokio::test(flavor = "multi_thread")]
async fn teaser_in_log_mode_writes_eml_files() {
    static N: AtomicUsize = AtomicUsize::new(0);
    let dir = std::env::temp_dir().join(format!("mini-teaser-log-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    let _ = std::fs::remove_dir_all(&dir);
    copy_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../example/content"), &dir.join("content"));
    std::fs::write(dir.join("content/guests.json"), json!([{"email": "dora@example.ch", "name": "Dora"}]).to_string()).unwrap();
    let s = Settings { sync_token: Some(SYNC.into()), secret: Some("test-secret".into()), mail_gap_ms: 0, ..Settings::default() };
    let db = rusqlite::Connection::open_in_memory().unwrap();
    let app = Arc::new(App::with_db(dir.clone(), dir.join("web"), dir.join("content"), dir.join("cache"), db, s, Mailer::Log).unwrap());
    let t = T { r: router(app.clone()), app, dir: dir.clone() };
    let sync = format!("Bearer {SYNC}");
    let r = t.post("/api/mail/send", &[("authorization", &sync), ("host", "127.0.0.1:8780")], teaser("2026-W45")).await;
    assert_eq!(r.status, 200, "{}", String::from_utf8_lossy(&r.body));
    assert_eq!(r.json()["logMode"], true);
    let s = t.wait_job().await;
    assert_eq!(s["job"]["done"], 1, "{s}");
    let out: Vec<PathBuf> = std::fs::read_dir(dir.join("outbox/2026-W45")).unwrap().flatten().map(|e| e.path()).collect();
    assert_eq!(out.len(), 1);
    let eml = String::from_utf8(std::fs::read(&out[0]).unwrap()).unwrap();
    assert!(out[0].file_name().unwrap().to_string_lossy().contains("-en-dora"), "no language known: English");
    assert!(eml.contains("To: dora@example.ch") && eml.contains("List-Unsubscribe-Post: List-Unsubscribe=One-Click"));
    assert!(eml.contains("multipart/alternative") && eml.contains("text/plain") && eml.contains("text/html"));
    assert!(eml.contains("http://127.0.0.1:8780/mail/open?k="), "log mode: links point at the local server");
}

// ---------- trip pin on the map of all trips (PER-54) ----------

#[test]
fn trip_center_ignores_one_photo_from_the_home_airport() {
    use crate::content::center_of;
    let zrh = (47.45, 8.56);
    // seven days in Vemdalen and one at Zurich airport: the pin is in Vemdalen, not halfway in Denmark
    let mut v = vec![zrh];
    v.extend([(62.42, 13.95); 7]);
    assert_eq!(center_of(&v), Some((62.42, 13.95)));
    // Åland: a Zurich day 1415 km from the first stop stays out; the pin is among the islands
    let aland = [zrh, (58.901, 17.952), (58.919, 18.192), (59.478, 18.811), (60.099, 19.937), (59.985, 20.096), (59.654, 18.835), (59.401, 18.351), (59.402, 18.355)];
    let (lat, lng) = center_of(&aland).unwrap();
    assert!((58.9..=60.1).contains(&lat) && (17.9..=20.1).contains(&lng), "pin at {lat},{lng}");
    // London: Zurich is only 780 km away, still not part of the trip
    assert_eq!(center_of(&[zrh, (51.5, -0.13), (51.5, -0.13)]), Some((51.5, -0.13)));
    // a round trip with stops far apart keeps its own middle, and no days give no pin
    assert_eq!(center_of(&[(46.0, 8.0), (46.0, 10.0)]), Some((46.0, 9.0)));
    assert_eq!(center_of(&[]), None);
}
