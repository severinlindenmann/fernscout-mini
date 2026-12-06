//! `mini sync` and `mini preview` against the real server (the `server` crate) on a local port, with a
//! scratch copy of example/content on the "laptop" side and an empty server. Run: cargo test -p mini
use mini::preview::Preview;
use mini::remote::Client;
use mini::sync::{self, Options, Shared};
use serde_json::{json, Value};
use server::{App, Settings};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

const SYNC: &str = "sync-test-token";
const GPS: &str = "gps-test-token";
const TRIP: &str = "beispielreise-2026";

fn example() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../example/content")
}

fn web() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../server/web")
}

fn copy_dir(a: &Path, b: &Path) {
    std::fs::create_dir_all(b).unwrap();
    for e in std::fs::read_dir(a).unwrap().flatten() {
        let to = b.join(e.file_name());
        if e.path().is_dir() { copy_dir(&e.path(), &to) } else { std::fs::copy(e.path(), to).unwrap(); }
    }
}

fn scratch(tag: &str) -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    let d = std::env::temp_dir().join(format!("mini-e2e-{tag}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// A running server on 127.0.0.1:<port>. `fail_puts_after`: answer 503 to every PUT after that many (a
/// network that drops in the middle of a sync); set it back to usize::MAX to "reconnect".
struct Srv {
    app: Arc<App>,
    url: String,
    data: PathBuf,
    fail_after: Arc<AtomicUsize>,
    puts: Arc<AtomicUsize>,
}

fn settings() -> Settings {
    Settings { sync_token: Some(SYNC.into()), gps_token: Some(GPS.into()), secret: Some("test".into()), weather_url: "http://127.0.0.1:9/{lat}/{lon}".into(), weather_min_secs: 100000, ..Settings::default() }
}

fn start_server() -> Srv {
    let data = scratch("server");
    let app = Arc::new(App::new(data.clone(), web(), settings()).unwrap());
    serve(app, data)
}

/// The same, with sign-in mails kept in memory (the tests read the code from them).
fn start_server_with_mail() -> Srv {
    let data = scratch("server");
    let (content, cache) = (data.join("content"), data.join("cache"));
    std::fs::create_dir_all(&content).unwrap();
    let db = rusqlite::Connection::open(data.join("mini.sqlite")).unwrap();
    let app = Arc::new(App::with_db(data.clone(), web(), content, cache, db, settings(), server::mail::Mailer::Memory(std::sync::Mutex::new(vec![]))).unwrap());
    serve(app, data)
}

fn serve(app: Arc<App>, data: PathBuf) -> Srv {
    let (fail_after, puts) = (Arc::new(AtomicUsize::new(usize::MAX)), Arc::new(AtomicUsize::new(0)));
    let (tx, rx) = std::sync::mpsc::channel();
    let (a2, f2, p2) = (app.clone(), fail_after.clone(), puts.clone());
    std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
        rt.block_on(async move {
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            tx.send(l.local_addr().unwrap().port()).unwrap();
            let flaky = axum::middleware::from_fn(move |req: axum::extract::Request, next: axum::middleware::Next| {
                let (f, p) = (f2.clone(), p2.clone());
                async move {
                    if req.method() == axum::http::Method::PUT && req.uri().path().starts_with("/api/sync/file/") {
                        let n = p.fetch_add(1, Ordering::SeqCst);
                        if n >= f.load(Ordering::SeqCst) {
                            use axum::response::IntoResponse;
                            return (axum::http::StatusCode::BAD_GATEWAY, "{\"error\":\"proxy: upstream gone\"}").into_response();
                        }
                    }
                    next.run(req).await
                }
            });
            let r = server::router(a2).layer(flaky);
            axum::serve(l, r.into_make_service_with_connect_info::<std::net::SocketAddr>()).await.unwrap();
        });
    });
    let port = rx.recv().unwrap();
    Srv { app, url: format!("http://127.0.0.1:{port}/"), data, fail_after, puts }
}

fn opts(dir: &Path) -> Options {
    let mut o = Options::new(dir);
    o.retry = vec![Duration::from_millis(10); 2];
    o
}

fn run(c: &Client, dir: &Path) -> sync::Report {
    sync::run(c, &opts(dir), &Shared::default(), &|_| false).unwrap()
}

/// Every content file of the server equals the laptop's (logs included), and nothing else is there.
fn assert_same(srv: &Srv, dir: &Path) {
    let c = Client::new(&srv.url, SYNC);
    let remote = c.manifest().unwrap();
    let mut cache = mini::local::HashCache::load(dir);
    let local = mini::local::scan(dir, &mut cache).unwrap().files;
    let r: Vec<(&String, &String)> = remote.iter().map(|(k, v)| (k, &v.sha256)).collect();
    let l: Vec<(&String, &String)> = local.iter().map(|(k, v)| (k, &v.sha256)).collect();
    assert_eq!(r, l, "server and laptop differ");
}

fn post_gps(srv: &Srv, body: Value) -> Value {
    ureq::post(&format!("{}api/gps", srv.url)).set("Authorization", &format!("Bearer {GPS}")).send_json(body).unwrap().into_json().unwrap()
}

#[test]
fn first_sync_sends_everything_second_sends_nothing() {
    let srv = start_server();
    let dir = scratch("laptop");
    copy_dir(&example(), &dir);
    let c = Client::new(&srv.url, SYNC);

    let r1 = run(&c, &dir);
    assert!(r1.interrupted.is_none() && r1.failed.is_empty(), "{:?}", r1.lines(false));
    let n_content = mini::local::scan(&dir, &mut mini::local::HashCache::load(&dir)).unwrap().files.keys().filter(|p| !sync::is_log(p)).count();
    assert_eq!(r1.sent.len(), n_content);
    assert_eq!(r1.logs_sent.len(), 2, "gps and weather logs go up once");
    let line = &r1.lines(true)[0];
    assert!(line.starts_with("2 neue Reisen, 7 neue Tage, 6 Fotos, 1 Route, Einstellungen geändert, Reiseplan geändert, 3 Figuren, GPS und Wetter · 23 Dateien · "), "{line}");
    assert_same(&srv, &dir);
    assert!(dir.join(".mini/inbox.json").is_file());

    // the summary of a sync with no change, and no PUT or DELETE reached the server
    let puts = srv.puts.load(Ordering::SeqCst);
    let r2 = run(&c, &dir);
    assert_eq!(r2.requests_sent(), 0);
    assert!(r2.plan.is_empty());
    assert_eq!(srv.puts.load(Ordering::SeqCst), puts);
    assert_eq!(r2.lines(false), ["Everything in sync, nothing sent"]);

    // edit a day, add a photo, remove a photo
    let day = dir.join(format!("trips/{TRIP}/entries/2026-11-02-tag-2-am-see.json"));
    let mut v: Value = serde_json::from_slice(&std::fs::read(&day).unwrap()).unwrap();
    v["text"] = json!("Neuer Text");
    std::fs::write(&day, serde_json::to_vec_pretty(&v).unwrap()).unwrap();
    std::fs::copy(dir.join(format!("trips/{TRIP}/media/tag-2-am-see/p0.jpg")), dir.join(format!("trips/{TRIP}/media/tag-2-am-see/p9.jpg"))).unwrap();
    std::fs::remove_file(dir.join(format!("trips/{TRIP}/media/tag-3-heimreise/p1.jpg"))).unwrap();
    let dry = sync::run(&c, &Options { dry_run: true, ..opts(&dir) }, &Shared::default(), &|_| false).unwrap();
    assert_eq!(dry.plan.upload.len(), 2);
    assert_eq!(dry.plan.delete.len(), 1);
    assert_eq!(srv.puts.load(Ordering::SeqCst), puts, "a dry run sends nothing");
    let r3 = run(&c, &dir);
    assert_eq!(r3.sent.iter().map(|i| (i.path.rsplit('/').next().unwrap(), i.new)).collect::<Vec<_>>(), [("2026-11-02-tag-2-am-see.json", false), ("p9.jpg", true)]);
    assert_eq!(r3.deleted, [format!("trips/{TRIP}/media/tag-3-heimreise/p1.jpg")]);
    assert!(r3.lines(false)[0].starts_with("1 day changed, 1 photo, 1 deleted · 2 files · "), "{:?}", r3.lines(false));
    assert_same(&srv, &dir);
    assert_eq!(run(&c, &dir).requests_sent(), 0);
}

#[test]
fn gps_and_weather_come_back_and_merge() {
    let srv = start_server();
    let dir = scratch("laptop");
    copy_dir(&example(), &dir);
    let c = Client::new(&srv.url, SYNC);
    run(&c, &dir);

    // the phone sends two points: one into the month the laptop has, one into a new month
    let ans = post_gps(&srv, json!([[1793003300, 46.97, 7.47, "on_foot", 540], [1795939594, 47.0, 7.5]]));
    assert_eq!(ans["added"], 2);
    let puts = srv.puts.load(Ordering::SeqCst);
    let r = run(&c, &dir);
    assert_eq!(r.requests_sent(), 0, "only the phone has news: nothing goes up");
    assert_eq!(srv.puts.load(Ordering::SeqCst), puts);
    assert!(r.pulled.contains(&"gps/2026-10.jsonl".to_string()), "{:?}", r.pulled);
    assert!(r.pulled.iter().any(|p| p.starts_with("gps/") && p != "gps/2026-10.jsonl"), "{:?}", r.pulled);
    assert!(std::fs::read_to_string(dir.join("gps/2026-10.jsonl")).unwrap().contains("1793003300"));
    assert!(r.lines(false).iter().any(|l| l.starts_with("Back: GPS and weather (")), "{:?}", r.lines(false));
    assert_same(&srv, &dir);

    // the laptop fixes a point by hand and adds one; the phone adds one meanwhile: both survive
    let f = dir.join("gps/2026-10.jsonl");
    let mut s = std::fs::read_to_string(&f).unwrap();
    s.push_str("[1793004100, 46.98, 7.48, \"bike\"]\n");
    std::fs::write(&f, s).unwrap();
    post_gps(&srv, json!([[1793005100, 46.99, 7.49]]));
    let r = run(&c, &dir);
    assert_eq!(r.logs_sent, ["gps/2026-10.jsonl"]);
    let merged = std::fs::read_to_string(&f).unwrap();
    assert!(merged.contains("1793004100") && merged.contains("1793005100"), "{merged}");
    assert_same(&srv, &dir);
    assert_eq!(run(&c, &dir).requests_sent(), 0);

    // a log deleted on the laptop comes back (logs are never deleted by a sync)
    std::fs::remove_file(&f).unwrap();
    let r = run(&c, &dir);
    assert!(r.deleted.is_empty());
    assert!(f.is_file());
}

#[test]
fn the_readers_forecast_syncs_newer_wins() {
    let srv = start_server();
    let dir = scratch("laptop");
    copy_dir(&example(), &dir);
    let c = Client::new(&srv.url, SYNC);
    run(&c, &dir);
    let fc = |t: i64, temp: f64| json!({"t": t, "lat": 46.95, "lon": 7.45, "from": "diary", "forecast": {"current": {"temperature_2m": temp}, "daily": {}}}).to_string();
    let (on_srv, on_laptop) = (srv.app.content.join("weather/forecast.json"), dir.join("weather/forecast.json"));
    let temp = |p: &std::path::Path| serde_json::from_str::<Value>(&std::fs::read_to_string(p).unwrap()).unwrap()["forecast"]["current"]["temperature_2m"].as_f64();

    // a reader asked, the server fetched a forecast: it comes down to the laptop
    server::util::atomic_write(&on_srv, fc(2000, 5.0).as_bytes()).unwrap();
    let r = run(&c, &dir);
    assert_eq!(r.requests_sent(), 0);
    assert!(r.pulled.contains(&"weather/forecast.json".to_string()), "{:?}", r.pulled);
    assert_eq!(temp(&on_laptop), Some(5.0));
    assert_same(&srv, &dir);

    // an older copy on the laptop does not replace the server's
    std::fs::write(&on_laptop, fc(1000, 1.0)).unwrap();
    run(&c, &dir);
    assert_eq!((temp(&on_srv), temp(&on_laptop)), (Some(5.0), Some(5.0)));
    // a newer one does
    std::fs::write(&on_laptop, fc(3000, 9.0)).unwrap();
    run(&c, &dir);
    assert_eq!((temp(&on_srv), temp(&on_laptop)), (Some(9.0), Some(9.0)));
    assert_same(&srv, &dir);
    assert_eq!(run(&c, &dir).requests_sent(), 0);
}

#[test]
fn a_broken_sync_carries_on() {
    let srv = start_server();
    let dir = scratch("laptop");
    copy_dir(&example(), &dir);
    let c = Client::new(&srv.url, SYNC);
    srv.fail_after.store(4, Ordering::SeqCst); // the line drops after 4 files
    let r1 = run(&c, &dir);
    assert!(r1.interrupted.is_some(), "{:?}", r1.lines(false));
    assert!(r1.sent.len() >= 1 && r1.sent.len() <= 4, "{}", r1.sent.len());
    assert!(r1.lines(false).last().unwrap().starts_with("Interrupted: "));

    srv.fail_after.store(usize::MAX, Ordering::SeqCst); // back online
    let r2 = run(&c, &dir);
    assert!(r2.interrupted.is_none(), "{:?}", r2.lines(false));
    assert_eq!(r2.resumed.map(|r| r.0), Some(r1.sent.len() as u64));
    assert!(r2.lines(false)[0].starts_with("The last sync broke off ("));
    // nothing that already arrived is sent again
    for it in &r2.sent {
        assert!(!r1.sent.iter().any(|a| a.path == it.path), "{} went twice", it.path);
    }
    assert_same(&srv, &dir);
    let r3 = run(&c, &dir);
    assert!(r3.resumed.is_none());
    assert_eq!(r3.requests_sent(), 0);
}

#[test]
fn many_deletions_need_a_yes_and_logins_are_checked() {
    let srv = start_server();
    let dir = scratch("laptop");
    copy_dir(&example(), &dir);
    let c = Client::new(&srv.url, SYNC);
    for i in 0..12 {
        std::fs::write(dir.join(format!("trips/{TRIP}/media/tag-2-am-see/x{i}.jpg")), format!("{i}")).unwrap();
    }
    run(&c, &dir);
    for i in 0..12 {
        std::fs::remove_file(dir.join(format!("trips/{TRIP}/media/tag-2-am-see/x{i}.jpg"))).unwrap();
    }
    let asked = AtomicBool::new(false);
    let r = sync::run(&c, &opts(&dir), &Shared::default(), &|f| {
        asked.store(f.len() == 12, Ordering::SeqCst);
        false
    }).unwrap();
    assert!(asked.load(Ordering::SeqCst));
    assert_eq!((r.deleted.len(), r.delete_skipped), (0, 12));
    let r = sync::run(&c, &Options { yes: true, ..opts(&dir) }, &Shared::default(), &|_| panic!("no question with --yes")).unwrap();
    assert_eq!(r.deleted.len(), 12);
    assert_same(&srv, &dir);

    // a wrong token is refused before anything happens; the wrong folder too
    let bad = Client::new(&srv.url, "wrong");
    assert!(sync::run(&bad, &opts(&dir), &Shared::default(), &|_| false).unwrap_err().contains("401"));
    let empty = scratch("empty");
    assert!(sync::run(&c, &opts(&empty), &Shared::default(), &|_| false).unwrap_err().contains("no config.json"));
}

#[test]
fn private_trips_stay_home() {
    let srv = start_server();
    let dir = scratch("laptop");
    copy_dir(&example(), &dir);
    std::fs::create_dir_all(dir.join("trips/geheim")).unwrap();
    std::fs::write(dir.join("trips/geheim/trip.json"), r#"{"id":"geheim","title":"x","visibility":"private"}"#).unwrap();
    let r = run(&Client::new(&srv.url, SYNC), &dir);
    assert_eq!(r.private_trips, ["geheim"]);
    assert!(!srv.data.join("content/trips/geheim").exists());
}

// ---------- preview ----------

fn http(port: u16, method: &str, path: &str, host: &str, extra: &str, body: &str) -> (u16, String) {
    let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    write!(s, "{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{extra}\r\n{body}", body.len()).unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    let code = out.split(' ').nth(1).unwrap_or("0").parse().unwrap_or(0);
    let body = out.split_once("\r\n\r\n").map(|x| x.1.to_string()).unwrap_or_default();
    // chunked bodies: good enough to search in
    (code, body)
}

fn start_preview(dir: &Path, remote: Option<(String, Option<String>)>) -> (Arc<Preview>, u16) {
    let (tx, rx) = std::sync::mpsc::channel();
    let dir = dir.to_path_buf();
    std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
        rt.block_on(async move {
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = l.local_addr().unwrap().port();
            let p = Preview::new(&dir, web(), port, remote).unwrap();
            tx.send((p.clone(), port)).unwrap();
            axum::serve(l, mini::preview::router(p).into_make_service_with_connect_info::<std::net::SocketAddr>()).await.unwrap();
        });
    });
    rx.recv().unwrap()
}

#[test]
fn preview_serves_the_folder_with_the_site_server() {
    let srv = start_server();
    let dir = scratch("laptop");
    copy_dir(&example(), &dir);
    let c = Client::new(&srv.url, SYNC);
    run(&c, &dir);
    // a reader comments on the site; the sync brings it down; the preview shows it
    {
        let db = srv.app.db.lock().unwrap();
        db.execute("INSERT INTO comments(trip, day, reader_id, name, text, ts) VALUES (?1, '2026-11-02-tag-2-am-see', 99, 'Anna', 'Schön!', 1795939700)", [TRIP]).unwrap();
    }
    let r = run(&c, &dir);
    assert_eq!(r.new_comments, 1);
    assert!(r.lines(false).iter().any(|l| l == "Back: 1 new comment"), "{:?}", r.lines(false));

    let (_p, port) = start_preview(&dir, Some((srv.url.clone(), Some(SYNC.into()))));
    let h = format!("127.0.0.1:{port}");
    let (code, page) = http(port, "GET", "/", &h, "", "");
    assert_eq!(code, 200);
    assert_eq!(page, std::fs::read_to_string(web().join("index.html")).unwrap(), "the site's own page");

    // as guest (default): the reader view, with costs and the comment from the site
    let (code, body) = http(port, "GET", &format!("/api/trips/{TRIP}"), &h, "", "");
    assert_eq!(code, 200);
    assert!(body.contains("costTotalCHF"), "guest sees costs");
    let (_, cm) = http(port, "GET", &format!("/api/comments?trip={TRIP}&day=2026-11-02-tag-2-am-see"), &h, "", "");
    assert!(cm.contains("Schön!"), "{cm}");
    let (_, me) = http(port, "GET", "/api/me", &h, "", "");
    assert!(me.contains("\"signedIn\":true") && me.contains("Vorschau"), "{me}");

    // as stranger: the public view
    assert_eq!(http(port, "POST", "/api/preview/as", &h, "", r#"{"as":"stranger"}"#).0, 403, "needs the X-Mini-Preview header");
    assert_eq!(http(port, "POST", "/api/preview/as", &h, "X-Mini-Preview: 1\r\n", r#"{"as":"stranger"}"#).0, 200);
    let (_, body) = http(port, "GET", &format!("/api/trips/{TRIP}"), &h, "", "");
    assert!(!body.contains("costTotalCHF"), "a stranger sees no costs");
    let (_, me) = http(port, "GET", "/api/me", &h, "", "");
    assert!(me.contains("\"signedIn\":false"), "{me}");
    http(port, "POST", "/api/preview/as", &h, "X-Mini-Preview: 1\r\n", r#"{"as":"guest"}"#);

    // other pages cannot write, nor sign the preview reader out; ?g= in any spelling is refused
    assert_eq!(http(port, "POST", "/api/auth/signout", &h, "Origin: https://evil.example\r\n", "").0, 403);
    assert_eq!(http(port, "POST", "/api/react", &h, "Sec-Fetch-Site: cross-site\r\n", "{}").0, 403);
    assert_eq!(http(port, "POST", "/api/auth/signout", &h, &format!("Origin: http://{h}\r\n"), "").0, 200);
    let (_, me) = http(port, "GET", "/api/me", &h, "", "");
    assert!(me.contains("\"signedIn\":true"), "the preview reader survives a sign-out: {me}");
    assert_eq!(http(port, "GET", "/api/me?%67=s1.x", &h, "", "").0, 403);
    // a stray Authorization header does not turn the guest view into a stranger's
    let (_, body) = http(port, "GET", &format!("/api/trips/{TRIP}"), &h, "Authorization: Bearer junk\r\n", "");
    assert!(body.contains("costTotalCHF"));

    // only under its own name (no DNS rebinding)
    assert_eq!(http(port, "GET", "/api/index.json", "evil.example:80", "", "").0, 403);

    // an edit shows at once, and the sync sheet lists it
    let day = dir.join(format!("trips/{TRIP}/entries/2026-11-03-tag-3-heimreise.json"));
    let mut v: Value = serde_json::from_slice(&std::fs::read(&day).unwrap()).unwrap();
    v["title"] = json!("Heimreise, neu");
    std::fs::write(&day, serde_json::to_vec_pretty(&v).unwrap()).unwrap();
    let (_, body) = http(port, "GET", &format!("/api/trips/{TRIP}"), &h, "", "");
    assert!(body.contains("Heimreise, neu"));
    let (code, ch) = http(port, "GET", "/api/preview/changes?lang=de", &h, "", "");
    assert_eq!(code, 200, "{ch}");
    assert!(ch.contains("Würde senden: 1 Tag geändert · 1 Datei"), "{ch}");
    let (_, st) = http(port, "GET", "/api/preview", &h, "", "");
    assert!(st.contains("\"local\":true") && st.contains("\"signedIn\":true"), "{st}");

    // the Sync button
    assert_eq!(http(port, "POST", "/api/preview/sync", &h, "X-Mini-Preview: 1\r\n", "").0, 202);
    let mut result = String::new();
    for _ in 0..100 {
        let (_, s) = http(port, "GET", "/api/preview/sync", &h, "", "");
        if s.contains("\"running\":false") && s.contains("\"result\":{") {
            result = s;
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(result.contains("\"ok\":true") && result.contains("1 Tag geändert · 1 Datei"), "{result}");
    assert_same(&srv, &dir);
}

#[test]
fn preview_without_login_still_previews() {
    let dir = scratch("laptop");
    copy_dir(&example(), &dir);
    let (_p, port) = start_preview(&dir, None);
    let h = format!("127.0.0.1:{port}");
    assert_eq!(http(port, "GET", "/api/index.json", &h, "", "").0, 200);
    let (code, b) = http(port, "GET", "/api/preview/changes", &h, "", "");
    assert_eq!(code, 409);
    assert!(b.contains("mini login"));
    // the preview's own files stay in .mini, which no sync ever sends
    assert!(dir.join(".mini/preview/mini.sqlite").is_file());
}

#[test]
fn an_empty_top_folder_is_never_deleted_without_asking() {
    let srv = start_server();
    let dir = scratch("laptop");
    copy_dir(&example(), &dir);
    let c = Client::new(&srv.url, SYNC);
    std::fs::create_dir_all(dir.join("figures")).unwrap();
    std::fs::write(dir.join("figures/a.json"), "{}").unwrap();
    run(&c, &dir);
    // the example content has figures of its own: every file of the folder counts
    let n = std::fs::read_dir(dir.join("figures")).unwrap().count();
    // figures/ gone here (unmounted, renamed): only a few files, but still asked
    std::fs::remove_dir_all(dir.join("figures")).unwrap();
    let asked = AtomicBool::new(false);
    let r = sync::run(&c, &opts(&dir), &Shared::default(), &|_| { asked.store(true, Ordering::SeqCst); false }).unwrap();
    assert!(asked.load(Ordering::SeqCst));
    assert_eq!(r.delete_skipped, n);
    assert!(srv.data.join("content/figures/a.json").is_file());
}

#[test]
fn an_unreadable_folder_stops_the_sync() {
    use std::os::unix::fs::PermissionsExt;
    let srv = start_server();
    let dir = scratch("laptop");
    copy_dir(&example(), &dir);
    let c = Client::new(&srv.url, SYNC);
    run(&c, &dir);
    let media = dir.join(format!("trips/{TRIP}/media/tag-2-am-see"));
    std::fs::set_permissions(&media, std::fs::Permissions::from_mode(0o000)).unwrap();
    let r = sync::run(&c, &opts(&dir), &Shared::default(), &|_| true);
    std::fs::set_permissions(&media, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(r.unwrap_err().contains("cannot read the folder"));
    assert!(srv.data.join(format!("content/trips/{TRIP}/media/tag-2-am-see/p0.jpg")).is_file(), "nothing deleted");
}

#[test]
fn lines_the_merge_drops_are_kept_in_a_backup() {
    let srv = start_server();
    let dir = scratch("laptop");
    copy_dir(&example(), &dir);
    let c = Client::new(&srv.url, SYNC);
    run(&c, &dir);
    let f = dir.join("gps/2026-10.jsonl");
    let mut s = std::fs::read_to_string(&f).unwrap();
    s.push_str("not json, typed by hand\n");
    std::fs::write(&f, &s).unwrap();
    run(&c, &dir);
    assert!(!std::fs::read_to_string(&f).unwrap().contains("typed by hand"), "the server's copy");
    assert!(std::fs::read_to_string(dir.join(".mini/backup/gps/2026-10.jsonl")).unwrap().contains("typed by hand"));
}

// ---------- contacts ----------

fn contacts_file(dir: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(dir.join("private/contacts.json")).unwrap()).unwrap()
}

fn people(dir: &Path) -> Vec<Value> {
    contacts_file(dir)["contacts"].as_array().unwrap().clone()
}

fn find(dir: &Path, email: &str) -> Value {
    people(dir).into_iter().find(|p| p["email"] == email).unwrap_or(Value::Null)
}

fn save_people(dir: &Path, list: Vec<Value>) {
    let mut v = contacts_file(dir);
    v["contacts"] = json!(list);
    std::fs::write(dir.join("private/contacts.json"), serde_json::to_string_pretty(&v).unwrap()).unwrap();
}

fn srv_contacts(srv: &Srv) -> Vec<Value> {
    Client::new(&srv.url, SYNC).contacts().unwrap()
}

fn srv_find(srv: &Srv, email: &str) -> Value {
    srv_contacts(srv).into_iter().find(|p| p["email"] == email).unwrap_or(Value::Null)
}

/// The server's changes so far count as older than anything the laptop does next (both clocks tick in seconds).
fn age_server(srv: &Srv) {
    srv.app.db.lock().unwrap().execute("UPDATE readers SET updated = updated - 100", []).unwrap();
}

fn approve(srv: &Srv, email: &str, name: &str) {
    ureq::post(&format!("{}api/readers/approve", srv.url)).set("Authorization", &format!("Bearer {SYNC}")).send_json(json!({"email": email, "name": name})).unwrap();
}

fn run_with(c: &Client, dir: &Path, up: bool) -> sync::Report {
    let mut o = opts(dir);
    o.contacts_up = up;
    let r = sync::run(c, &o, &Shared::default(), &|_| false).unwrap();
    assert!(r.interrupted.is_none() && r.failed.is_empty(), "{:?}", r.lines(false));
    r
}

#[test]
fn contacts_come_down_and_go_up_with_contacts_up() {
    let srv = start_server();
    let dir = scratch("laptop");
    copy_dir(&example(), &dir);
    let c = Client::new(&srv.url, SYNC);
    // no readers yet: no file
    let r = run(&c, &dir);
    assert_eq!(r.contacts.as_ref().unwrap().total, 0);
    assert!(!dir.join("private/contacts.json").exists());

    // readers on the server: an approved one, an access request, and one on the invite list
    approve(&srv, "bela@example.ch", "Béla");
    ureq::post(&format!("{}api/auth/start", srv.url)).send_json(json!({"name": "Eve", "email": "eve@example.ch"})).unwrap();
    std::fs::write(dir.join("guests.json"), json!([{"email": "anna@example.ch", "name": "Anna"}]).to_string()).unwrap();
    let r = run(&c, &dir);
    let cr = r.contacts.as_ref().unwrap();
    assert_eq!((cr.total, cr.new_from_server, cr.written), (3, 3, true), "{:?}", r.lines(false));
    let list = people(&dir);
    let rows: Vec<(&str, &str, &str)> = list.iter().map(|p| (p["email"].as_str().unwrap(), p["status"].as_str().unwrap(), p["source"].as_str().unwrap())).collect();
    assert_eq!(rows, [("anna@example.ch", "active", "guests.json"), ("bela@example.ch", "active", "server"), ("eve@example.ch", "pending", "server")]);
    assert_eq!(list[1]["invitedBy"], "owner");
    assert_eq!(list[2]["invitedBy"], "self");
    assert!(r.lines(false).iter().any(|l| l == "Contacts: 3 in private/contacts.json (3 new from the server)"), "{:?}", r.lines(false));
    // stable: a second sync with nothing new writes nothing
    let before = std::fs::read(dir.join("private/contacts.json")).unwrap();
    let r = run(&c, &dir);
    assert!(!r.contacts.as_ref().unwrap().written);
    assert_eq!(std::fs::read(dir.join("private/contacts.json")).unwrap(), before);
    // kept out of git and never on the server
    assert_eq!(std::fs::read_to_string(dir.join("private/.gitignore")).unwrap().lines().last(), Some("*"));
    assert!(c.manifest().unwrap().keys().all(|p| !p.starts_with("private")));

    // local changes: a new person, a rename with an own field, a block, an approval
    age_server(&srv);
    let mut list = people(&dir);
    list.push(json!({"email": "Carla@Example.ch", "name": "Carla", "group": "family"}));
    list[1]["name"] = json!("Béla K.");
    list[1]["group"] = json!("friends");
    list[2]["status"] = json!("active"); // let Eve in
    list[0]["status"] = json!("removed"); // block Anna
    save_people(&dir, list);

    // plain sync: nothing goes up, the changes stay in the file
    let r = run(&c, &dir);
    let cr = r.contacts.as_ref().unwrap();
    assert_eq!((cr.unsent, cr.unsent_removals, cr.added_up.len()), (3, 1, 0), "{:?}", r.lines(false));
    assert!(srv_find(&srv, "carla@example.ch").is_null());
    assert_eq!(srv_find(&srv, "bela@example.ch")["name"], "Béla");
    assert_eq!((find(&dir, "carla@example.ch")["source"].as_str(), find(&dir, "carla@example.ch")["group"].as_str()), (Some("local"), Some("family")));
    assert_eq!((find(&dir, "bela@example.ch")["source"].as_str(), find(&dir, "bela@example.ch")["name"].as_str()), (Some("edited"), Some("Béla K.")));
    assert_eq!(find(&dir, "anna@example.ch")["status"], "removed");
    assert!(r.lines(false).iter().any(|l| l.contains("--contacts-up` sends them")));

    // --contacts-up: all of it goes up
    let r = run_with(&c, &dir, true);
    let cr = r.contacts.as_ref().unwrap();
    assert_eq!((cr.added_up.clone(), cr.changed_up.len(), cr.blocked_up.clone(), cr.unsent + cr.unsent_removals), (vec!["carla@example.ch".to_string()], 2, vec!["anna@example.ch".to_string()], 0), "{:?}", r.lines(false));
    let carla = srv_find(&srv, "carla@example.ch");
    assert_eq!((carla["status"].as_str(), carla["invitedBy"].as_str(), carla["name"].as_str()), (Some("active"), Some("owner"), Some("Carla")));
    assert_eq!(srv_find(&srv, "bela@example.ch")["name"], "Béla K.");
    assert_eq!(srv_find(&srv, "eve@example.ch")["status"], "active");
    assert_eq!(srv_find(&srv, "anna@example.ch")["status"], "removed");
    // the file now matches the server, own fields kept
    let rows: Vec<(String, String)> = people(&dir).iter().map(|p| (p["email"].as_str().unwrap().into(), p["source"].as_str().unwrap().into())).collect();
    assert!(rows.iter().all(|(_, s)| s == "server"), "{rows:?}");
    assert_eq!(find(&dir, "bela@example.ch")["group"], "friends");
    // an added person may sign in now
    ureq::post(&format!("{}api/auth/start", srv.url)).send_json(json!({"name": "Carla", "email": "carla@example.ch"})).unwrap();
    assert!(srv.app.db.lock().unwrap().query_row("SELECT mailed FROM signin_codes WHERE email = 'carla@example.ch'", [], |r| r.get::<_, i64>(0)).unwrap() == 1);
}

#[test]
fn contacts_sync_up_setting_newest_wins_and_removals_need_the_flag() {
    let srv = start_server();
    let dir = scratch("laptop");
    copy_dir(&example(), &dir);
    let mut cfg: Value = serde_json::from_slice(&std::fs::read(dir.join("config.json")).unwrap()).unwrap();
    cfg["contacts"] = json!({"syncUp": true});
    std::fs::write(dir.join("config.json"), cfg.to_string()).unwrap();
    let c = Client::new(&srv.url, SYNC);
    approve(&srv, "dora@example.ch", "Dora");
    approve(&srv, "emil@example.ch", "Emil");
    approve(&srv, "fritz@example.ch", "Fritz");
    run(&c, &dir);
    age_server(&srv);

    // syncUp sends a new person without the flag; taking someone out of the file does not go up
    let mut list = people(&dir);
    list.retain(|p| p["email"] != "emil@example.ch");
    list.push(json!({"email": "gina@example.ch", "name": "Gina"}));
    // renamed here, but renamed on the server later: the server's is newer and wins
    let i = list.iter().position(|p| p["email"] == "fritz@example.ch").unwrap();
    list[i]["name"] = json!("Fritz (here)");
    save_people(&dir, list);
    let old = std::time::SystemTime::now() - Duration::from_secs(50);
    std::fs::File::options().write(true).open(dir.join("private/contacts.json")).unwrap().set_modified(old).unwrap();
    srv.app.db.lock().unwrap().execute("UPDATE readers SET name = 'Fritz (server)', updated = strftime('%s','now') - 10 WHERE email = 'fritz@example.ch'", []).unwrap();

    let r = run(&c, &dir);
    let cr = r.contacts.as_ref().unwrap();
    assert_eq!(cr.added_up, ["gina@example.ch"], "{:?}", r.lines(false));
    assert_eq!(cr.server_won, ["fritz@example.ch"]);
    assert_eq!(cr.unsent_removals, 1);
    assert_eq!(srv_find(&srv, "gina@example.ch")["status"], "active");
    assert_eq!(srv_find(&srv, "emil@example.ch")["status"], "active", "removal waits for --contacts-up");
    assert!(find(&dir, "emil@example.ch").is_null(), "stays out of the file");
    assert_eq!(find(&dir, "fritz@example.ch")["name"], "Fritz (server)");
    assert!(r.lines(false).iter().any(|l| l.contains("blocks them on the server")));
    // the removal is still pending next time, then goes up with the flag
    assert_eq!(run(&c, &dir).contacts.unwrap().unsent_removals, 1);
    let r = run_with(&c, &dir, true);
    assert_eq!(r.contacts.as_ref().unwrap().blocked_up, ["emil@example.ch"]);
    assert_eq!(srv_find(&srv, "emil@example.ch")["status"], "removed");
    assert_eq!(find(&dir, "emil@example.ch")["status"], "removed", "back in the file as blocked");

    // dry run: says what would go up, sends and writes nothing
    let mut list = people(&dir);
    list.push(json!({"email": "hans@example.ch", "name": "Hans"}));
    save_people(&dir, list);
    let before = std::fs::read(dir.join("private/contacts.json")).unwrap();
    let mut o = opts(&dir);
    o.dry_run = true;
    let r = sync::run(&c, &o, &Shared::default(), &|_| false).unwrap();
    assert_eq!(r.contacts.as_ref().unwrap().added_up, ["hans@example.ch"]);
    assert!(srv_find(&srv, "hans@example.ch").is_null());
    assert_eq!(std::fs::read(dir.join("private/contacts.json")).unwrap(), before);

    // a broken file is left alone and the sync still runs
    std::fs::write(dir.join("private/contacts.json"), "{ not json").unwrap();
    let r = run(&c, &dir);
    assert!(r.contacts.is_none());
    assert!(r.warnings.iter().any(|w| w.contains("not valid JSON")), "{:?}", r.warnings);
    assert_eq!(std::fs::read_to_string(dir.join("private/contacts.json")).unwrap(), "{ not json");
}

#[test]
fn private_folder_is_not_uploaded_or_previewed_and_leaks_are_flagged() {
    let srv = start_server();
    let dir = scratch("laptop");
    copy_dir(&example(), &dir);
    approve(&srv, "ida@example.ch", "Ida");
    let c = Client::new(&srv.url, SYNC);
    run(&c, &dir);
    assert!(dir.join("private/contacts.json").is_file());
    // the address of a contact typed into a day: the sync says so before it goes up
    let day = std::fs::read_dir(dir.join(format!("trips/{TRIP}/entries"))).unwrap().flatten().next().unwrap().path();
    let mut v: Value = serde_json::from_slice(&std::fs::read(&day).unwrap()).unwrap();
    v["text"] = json!("Write to ida@example.ch");
    std::fs::write(&day, v.to_string()).unwrap();
    let r = run(&c, &dir);
    assert_eq!(r.contact_leaks.len(), 1, "{:?}", r.lines(false));
    assert!(r.lines(false).iter().any(|l| l.starts_with("Careful: ida@example.ch from your contacts is in trips/")));
    // nothing under private/ ever reaches the server
    let remote = c.manifest().unwrap();
    assert!(remote.keys().all(|p| !p.starts_with("private")), "{:?}", remote.keys());
    assert!(!srv.data.join("content/private").exists());
    // the preview does not show it
    let (_p, port) = start_preview(&dir, None);
    for path in ["private/contacts.json", "private/.gitignore", "api/sync/file/private/contacts.json", "media/private/x/contacts.json", "api/preview/changes"] {
        let (code, body) = match ureq::get(&format!("http://127.0.0.1:{port}/{path}")).call() {
            Ok(r) => (r.status(), r.into_string().unwrap_or_default()),
            Err(ureq::Error::Status(c, r)) => (c, r.into_string().unwrap_or_default()),
            Err(e) => panic!("{e}"),
        };
        assert!(!body.contains("ida@example.ch") && !body.contains("contacts.json"), "{path} ({code}) shows it");
        if path.starts_with("private") || path.starts_with("media") {
            assert_ne!(code, 200, "{path}");
        }
    }
}

#[test]
fn contacts_rename_never_approves_or_unblocks_and_typos_are_not_sent() {
    let srv = start_server();
    let dir = scratch("laptop");
    copy_dir(&example(), &dir);
    let c = Client::new(&srv.url, SYNC);
    ureq::post(&format!("{}api/auth/start", srv.url)).send_json(json!({"name": "Jan", "email": "jan@example.ch"})).unwrap();
    approve(&srv, "kim@example.ch", "Kim");
    run(&c, &dir);
    assert!(dir.join("private/.contacts-state.json").is_file() && !dir.join(".mini/contacts-state.json").exists());
    // Kim is blocked on the server after the file was written (another laptop, DELETE api/readers)
    ureq::delete(&format!("{}api/readers/kim@example.ch", srv.url)).set("Authorization", &format!("Bearer {SYNC}")).call().unwrap();
    age_server(&srv);
    let mut list = people(&dir);
    for p in list.iter_mut() {
        if p["email"] == "jan@example.ch" { p["name"] = json!("Jan K."); } // rename a pending request
        if p["email"] == "kim@example.ch" { p["name"] = json!("Kim L."); } // rename in the stale file
    }
    list.push(json!({"email": "lea@example.ch", "name": "Lea", "status": "blocked"})); // typo
    list.push(json!({"email": "Kim@example.ch", "name": "Twice"})); // the same address again
    save_people(&dir, list);
    let r = run_with(&c, &dir, true);
    let jan = srv_find(&srv, "jan@example.ch");
    assert_eq!((jan["name"].as_str(), jan["status"].as_str()), (Some("Jan K."), Some("pending")), "renamed, not approved");
    let kim = srv_find(&srv, "kim@example.ch");
    assert_eq!((kim["name"].as_str(), kim["status"].as_str()), (Some("Kim L."), Some("removed")), "renamed, still blocked");
    assert!(srv_find(&srv, "lea@example.ch").is_null(), "a typo never invites anyone");
    let w = r.contacts.as_ref().unwrap().warnings.join(" | ");
    assert!(w.contains("lea@example.ch has status \"blocked\"") && w.contains("in the list twice"), "{w}");
    // both odd entries stay in the file as they were
    let raw = std::fs::read_to_string(dir.join("private/contacts.json")).unwrap();
    assert!(raw.contains("\"blocked\"") && raw.contains("Twice"));
}

// ---------- group invite links ----------

/// The sign-in code of mail number `n` (sending runs in the background).
fn mailed_code(srv: &Srv, n: usize) -> Option<String> {
    for _ in 0..100 {
        if let server::mail::Mailer::Memory(v) = &srv.app.mailer {
            if let Some(m) = v.lock().unwrap().get(n) {
                return Some(m.subject.rsplit(' ').next().unwrap().to_string());
            }
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    None
}

/// A stranger opens the invite link in a browser and signs up: returns the invite cookie the link set.
fn sign_up_through(srv: &Srv, link: &str, name: &str, email: &str, mail_no: usize) -> Option<String> {
    let agent = ureq::AgentBuilder::new().redirects(0).build();
    let r = agent.get(link).call().unwrap();
    assert_eq!(r.status(), 303);
    let cookie = r.header("set-cookie").unwrap().split(';').next().unwrap().to_string();
    // back to the site (the link may also pass its code as ?invite=, for pages that send no cookies)
    assert!(r.header("location").unwrap().starts_with("../"), "{:?}", r.header("location"));
    agent.post(&format!("{}api/auth/start", srv.url)).set("cookie", &cookie).send_json(json!({"name": name, "email": email})).unwrap();
    let code = mailed_code(srv, mail_no)?;
    let ok = agent.post(&format!("{}api/auth/verify", srv.url)).send_json(json!({"email": email, "code": code})).unwrap();
    assert_eq!(ok.status(), 200);
    Some(cookie)
}

#[test]
fn a_group_link_from_the_cli_puts_the_new_reader_in_that_group_in_the_next_sync() {
    let srv = start_server_with_mail();
    let dir = scratch("laptop");
    copy_dir(&example(), &dir);
    let c = Client::new(&srv.url, SYNC);
    // guest.allow stays "invited": only the link lets a stranger in
    assert_eq!(c.contacts().unwrap().len(), 0);

    // the owner: mini invite new family
    let out = mini::invites::new(&c, "family", None, false).unwrap();
    assert_eq!(out[0], "New invite link for family:");
    let link = out[1].trim().to_string();
    assert!(link.starts_with(&format!("{}family/", srv.url)), "{link}");
    let out = mini::invites::new(&c, "altyca", Some("altyca-2027"), false).unwrap();
    assert_eq!(out[1].trim(), format!("{}altyca/altyca-2027", srv.url));
    assert!(mini::invites::new(&c, "api", None, false).unwrap_err().contains("path of the site"));

    // a new reader signs up through it
    sign_up_through(&srv, &link, "Dora", "dora@example.ch", 0).expect("the link lets her in");

    // the next contact sync shows her e-mail under that group
    let r = run(&c, &dir);
    assert!(r.contacts.as_ref().unwrap().written, "{:?}", r.lines(false));
    let dora = find(&dir, "dora@example.ch");
    assert_eq!((dora["group"].as_str(), dora["invitedBy"].as_str(), dora["status"].as_str(), dora["name"].as_str()), (Some("family"), Some("link"), Some("active"), Some("Dora")));
    let list = mini::invites::list(&c, false).unwrap();
    assert!(list.iter().any(|l| l.starts_with("family  1 signed up") && l.contains("active")), "{list:?}");

    // the owner moves her to another group in the file; --contacts-up sends it
    age_server(&srv);
    let mut people_now = people(&dir);
    people_now.iter_mut().find(|p| p["email"] == "dora@example.ch").unwrap()["group"] = json!("altyca");
    save_people(&dir, people_now);
    let r = run(&c, &dir);
    assert_eq!(r.contacts.as_ref().unwrap().unsent, 1, "a group change waits for --contacts-up");
    assert_eq!(srv_find(&srv, "dora@example.ch")["group"], "family");
    let r = run_with(&c, &dir, true);
    assert_eq!(r.contacts.as_ref().unwrap().changed_up, ["dora@example.ch"]);
    assert_eq!(srv_find(&srv, "dora@example.ch")["group"], "altyca");
    assert_eq!(find(&dir, "dora@example.ch")["group"], "altyca");

    // mini invite stop family: nobody new gets in through it
    let out = mini::invites::stop(&c, "family", false).unwrap();
    assert!(out[0].starts_with("Stopped: family/") && out[0].contains("1 signed up"), "{out:?}");
    assert!(mini::invites::list(&c, false).unwrap().iter().any(|l| l.starts_with("family") && l.contains("stopped")));
    assert!(sign_up_through(&srv, &link, "Eve", "eve@example.ch", 1).is_none(), "no mail through a stopped link");
    run(&c, &dir);
    let eve = find(&dir, "eve@example.ch");
    assert_eq!((eve["status"].as_str(), eve["group"].is_null()), (Some("pending"), true));
    assert_eq!(mini::invites::stop(&c, "family/zzzzzzzzzz", false).unwrap_err(), "no such link");
}
