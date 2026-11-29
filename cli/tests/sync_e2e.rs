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

fn start_server() -> Srv {
    let data = scratch("server");
    let s = Settings { sync_token: Some(SYNC.into()), gps_token: Some(GPS.into()), secret: Some("test".into()), weather_url: "http://127.0.0.1:9/{lat}/{lon}".into(), weather_min_secs: 100000, ..Settings::default() };
    let app = Arc::new(App::new(data.clone(), web(), s).unwrap());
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
    assert!(line.starts_with("1 neue Reise, 3 neue Tage, 6 Fotos, 1 Route, Einstellungen geändert, GPS und Wetter · 14 Dateien · "), "{line}");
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
    // figures/ gone here (unmounted, renamed): only one file, but still asked
    std::fs::remove_dir_all(dir.join("figures")).unwrap();
    let asked = AtomicBool::new(false);
    let r = sync::run(&c, &opts(&dir), &Shared::default(), &|_| { asked.store(true, Ordering::SeqCst); false }).unwrap();
    assert!(asked.load(Ordering::SeqCst));
    assert_eq!(r.delete_skipped, 1);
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
