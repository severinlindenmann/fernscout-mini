//! mini: fernscout-mini on the laptop. `mini help` lists the commands.
use mini::{config, keychain, local, mail, mail_preview, preview, remote::Client, remote::NetError, summary, sync};
use std::io::{BufRead, IsTerminal, Write};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

const HELP: &str = "mini: fernscout-mini on the laptop

  mini login <url>     save the sync token for this server in the macOS Keychain
                       (asks for it, or reads it from stdin: pass-cli ... | mini login <url>)
  mini logout          remove the token from the Keychain
  mini preview         show this content folder with the site's own server and pages on 127.0.0.1
  mini sync            send new and changed files, delete removed ones, bring GPS, weather and comments back
  mini sync --dry-run  only show what would be sent
  mini sync --contacts-up
                       also send the changes in private/contacts.json (new people, names, groups, blocks)
  mini invite new <group>
                       make an invite link for a group, e.g. <site>/family/k7m2qx9p: whoever opens it may sign
                       in and is saved in that group (mini sync shows it in private/contacts.json)
  mini invite list     every link with its group, how many signed up through it, active or stopped
  mini invite stop <group/code | code | group>
                       stop a link (a bare group: all its links); who signed up through it stays in

  mini mail draft      write this week's teaser draft: mail/<week>/{mail.json, <lang>.md, map.jpg}
                       (the mini-mail skill then writes the two sentences per language)
  mini mail preview [<week>]
                       the draft as every reader gets it, who gets which language, test mail and Send
  mini mail test [<week>] [--to you@example.ch]
                       every language to you (config.json mail.testTo); the links sign nobody in
  mini mail send [<week>] [--yes]
                       the server sends it: one mail per second, each person once, in their language
  mini mail status [<week>]
                       what the server sent; writes mail/<week>/sent.jsonl

Options
  --dir <folder>       the content folder (default: this folder)
  --url <url>          the server (default: the one from mini login)
  --lang de|en         language of the summary (default: $MINI_LANG, else en)
  --yes                sync: delete more than 10 files without asking
  --json               sync: print the result as JSON
  --rehash             sync: read every file again (after copying files with their old dates)
  --contacts-up        sync: send contact changes; without it they go up only with
                       \"contacts\": {\"syncUp\": true} in config.json, and blocks never do
  --port <n>           preview: port (default 8780, the next free one above it)
  --web <folder>       preview: the web pages (default: server/web of this repo)
  --open               preview: open it in the browser
  --code <code>        invite new: your own code instead of a random one (8-40 of a-z, 0-9, -; a letter and a digit)
  --week <YYYY-Www>    mail draft: that ISO week (default: the days since the last teaser)
  --trip <id>          mail draft: that trip (default: the one with the newest day)
  --force              mail draft: write new texts over the ones there
  --offline            mail draft: draw the map without map tiles
  --only <a,b>         mail send: only these addresses

The token is never written to a file; MINI_TOKEN in the environment is used instead of the Keychain when set.";

struct Args {
    cmd: String,
    pos: Vec<String>,
    flags: std::collections::HashMap<String, String>,
}

const VALUE_FLAGS: [&str; 10] = ["dir", "url", "lang", "port", "web", "code", "week", "trip", "to", "only"];

fn parse() -> Result<Args, String> {
    let mut it = std::env::args().skip(1);
    let mut a = Args { cmd: String::new(), pos: vec![], flags: Default::default() };
    while let Some(x) = it.next() {
        if let Some(f) = x.strip_prefix("--") {
            let (k, v) = match f.split_once('=') {
                Some((k, v)) => (k.to_string(), Some(v.to_string())),
                None => (f.to_string(), None),
            };
            if VALUE_FLAGS.contains(&k.as_str()) {
                let v = match v {
                    Some(v) => v,
                    None => it.next().ok_or(format!("--{k} needs a value"))?,
                };
                a.flags.insert(k, v);
            } else if ["dry-run", "yes", "json", "open", "help", "version", "rehash", "contacts-up", "force", "offline"].contains(&k.as_str()) {
                a.flags.insert(k, "1".into());
            } else {
                return Err(format!("unknown option --{k} (mini help)"));
            }
        } else if x == "-h" {
            a.flags.insert("help".into(), "1".into());
        } else if a.cmd.is_empty() {
            a.cmd = x;
        } else {
            a.pos.push(x);
        }
    }
    Ok(a)
}

fn main() {
    let a = match parse() {
        Ok(a) => a,
        Err(e) => fail(&e),
    };
    if a.flags.contains_key("version") || a.cmd == "version" {
        println!("mini {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    let code = match a.cmd.as_str() {
        "" | "help" => {
            println!("{HELP}");
            0
        }
        _ if a.flags.contains_key("help") => {
            println!("{HELP}");
            0
        }
        "login" => login(&a),
        "logout" => logout(&a),
        "preview" => run_preview(&a),
        "sync" => run_sync(&a),
        "invite" | "invites" => run_invite(&a),
        "mail" => run_mail(&a),
        c => fail(&format!("unknown command {c} (mini help)")),
    };
    std::process::exit(code);
}

fn fail(m: &str) -> ! {
    eprintln!("mini: {m}");
    std::process::exit(1)
}

fn de(a: &Args) -> bool {
    let l = a.flags.get("lang").cloned().or_else(|| std::env::var("MINI_LANG").ok()).unwrap_or_default();
    l.starts_with("de")
}

fn content_dir(a: &Args) -> PathBuf {
    PathBuf::from(a.flags.get("dir").cloned().unwrap_or_else(|| ".".into()))
}

fn server_url(a: &Args) -> Option<String> {
    a.flags.get("url").cloned().or_else(|| std::env::var("MINI_URL").ok().filter(|v| !v.is_empty())).or_else(config::url).map(|u| config::normalize_url(&u).unwrap_or_else(|e| fail(&e)))
}

/// Read the token without showing it (terminal), or the first line of stdin (pipe).
fn read_token() -> Result<String, String> {
    let stdin = std::io::stdin();
    if !stdin.is_terminal() {
        let mut l = String::new();
        stdin.lock().read_line(&mut l).map_err(|e| e.to_string())?;
        return Ok(l.trim().to_string());
    }
    eprint!("Sync token (MINI_SYNC_TOKEN of the server, not shown): ");
    let _ = std::io::stderr().flush();
    let mut t: libc::termios = unsafe { std::mem::zeroed() };
    let fd = libc::STDIN_FILENO;
    let have = unsafe { libc::tcgetattr(fd, &mut t) } == 0;
    let old = t;
    if have {
        t.c_lflag &= !libc::ECHO;
        t.c_lflag |= libc::ECHONL;
        unsafe { libc::tcsetattr(fd, libc::TCSANOW, &t) };
    }
    let mut l = String::new();
    let r = stdin.lock().read_line(&mut l);
    if have {
        unsafe { libc::tcsetattr(fd, libc::TCSANOW, &old) };
    }
    r.map_err(|e| e.to_string())?;
    Ok(l.trim().to_string())
}

fn login(a: &Args) -> i32 {
    let Some(raw) = a.pos.first().cloned().or_else(|| a.flags.get("url").cloned()) else { fail("which server? mini login https://publish.example.org/a/travel") };
    let url = config::normalize_url(&raw).unwrap_or_else(|e| fail(&e));
    if config::is_plain_http_remote(&url) {
        eprintln!("mini: warning: {url} is plain http; the token travels unencrypted. Use https for a server on the internet.");
    }
    let tok = read_token().unwrap_or_else(|e| fail(&e));
    if !keychain::valid_token(&tok) {
        fail("that does not look like a sync token (empty, or spaces or quotes in it)");
    }
    match Client::new(&url, &tok).manifest() {
        Ok(m) => {
            keychain::set(&url, &tok).unwrap_or_else(|e| fail(&e));
            config::set_url(&url).unwrap_or_else(|e| fail(&e));
            println!("Signed in to {url} ({} files on the server). The token is in the Keychain (service {}).", m.len(), keychain::service());
            0
        }
        Err(NetError::Auth(m)) => fail(&format!("not saved: {m}")),
        Err(e) => fail(&format!("not saved: cannot reach {url}: {e}")),
    }
}

fn logout(a: &Args) -> i32 {
    let Some(url) = a.pos.first().map(|u| config::normalize_url(u).unwrap_or_else(|e| fail(&e))).or_else(|| server_url(a)) else { fail("not signed in to any server") };
    let had = keychain::delete(&url);
    if config::url().as_deref() == Some(url.as_str()) {
        config::clear_url();
    }
    println!("{}", if had { format!("Signed out of {url}; the token is gone from the Keychain.") } else { format!("No token for {url} in the Keychain.") });
    0
}

fn client_for(a: &Args) -> Client {
    let Some(url) = server_url(a) else { fail("not signed in: mini login <url> first") };
    let Some(tok) = keychain::get(&url) else { fail(&format!("no sync token for {url} in the Keychain: mini login {url}")) };
    Client::new(&url, &tok)
}

fn run_sync(a: &Args) -> i32 {
    let dir = content_dir(a);
    let client = client_for(a);
    let (lang_de, json_out) = (de(a), a.flags.contains_key("json"));
    let mut o = sync::Options::new(&dir);
    o.dry_run = a.flags.contains_key("dry-run");
    o.yes = a.flags.contains_key("yes");
    o.rehash = a.flags.contains_key("rehash");
    o.contacts_up = a.flags.contains_key("contacts-up");
    if let Some(s) = std::env::var("MINI_RETRY_SECS").ok().and_then(|v| v.parse::<u64>().ok()) {
        o.retry = vec![Duration::from_secs(s); 3]; // tests
    }
    let prog: sync::Shared = Arc::new(Mutex::new(sync::Progress::default()));
    let tty = std::io::stderr().is_terminal() && !json_out;
    let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let ticker = tty.then(|| {
        let (p, d) = (prog.clone(), done.clone());
        std::thread::spawn(move || {
            while !d.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(200));
                let s = p.lock().unwrap();
                if s.phase == "upload" && s.files_total > 0 {
                    eprint!("\r\x1b[2K{} / {} · {} / {}", s.files_done, s.files_total, summary::size(s.bytes_done.load(Ordering::Relaxed), false), summary::size(s.bytes_total, false));
                } else if !s.phase.is_empty() {
                    eprint!("\r\x1b[2K{} …", s.phase);
                }
            }
            eprint!("\r\x1b[2K");
        })
    });
    let confirm = |files: &[mini::remote::RemoteFile]| -> bool {
        done.store(true, Ordering::Relaxed);
        if !std::io::stdin().is_terminal() || json_out {
            return false;
        }
        eprintln!("\r\x1b[2K{} files are on the server but no longer in this folder:", files.len());
        for f in files.iter().take(20) {
            eprintln!("  - {}", f.path);
        }
        if files.len() > 20 {
            eprintln!("  … and {} more", files.len() - 20);
        }
        eprint!("Delete them on the server? [y/N] ");
        let _ = std::io::stderr().flush();
        let mut l = String::new();
        let _ = std::io::stdin().lock().read_line(&mut l);
        matches!(l.trim(), "y" | "Y" | "yes" | "j" | "J" | "ja")
    };
    let r = sync::run(&client, &o, &prog, &confirm);
    done.store(true, Ordering::Relaxed);
    if let Some(t) = ticker {
        let _ = t.join();
    }
    let rep = r.unwrap_or_else(|e| fail(&e));
    if json_out {
        println!("{}", serde_json::to_string_pretty(&rep.to_json(lang_de)).unwrap());
    } else {
        if rep.dry_run {
            let p = &rep.plan;
            for i in &p.upload {
                println!("  {} {}  {}", if i.new { "+" } else { "~" }, i.path, summary::size(i.size, lang_de));
            }
            for i in &p.logs {
                println!("  ⇅ {}", i.path);
            }
            for r in &p.pull {
                println!("  ↓ {}", r.path);
            }
            for r in &p.delete {
                println!("  - {}", r.path);
            }
        }
        for l in rep.lines(lang_de) {
            println!("{l}");
        }
    }
    if rep.interrupted.is_some() || !rep.failed.is_empty() {
        2
    } else {
        0
    }
}

fn run_invite(a: &Args) -> i32 {
    let lang_de = de(a);
    let sub = a.pos.first().map(String::as_str).unwrap_or("list");
    let arg = a.pos.get(1).map(String::as_str);
    let r = match (sub, arg) {
        ("new" | "add", Some(g)) => mini::invites::new(&client_for(a), g, a.flags.get("code").map(String::as_str), lang_de),
        ("new" | "add", None) => fail("which group? mini invite new family"),
        ("list" | "ls", _) => mini::invites::list(&client_for(a), lang_de),
        ("stop", Some(w)) => mini::invites::stop(&client_for(a), w, lang_de),
        ("stop", None) => fail("which link? mini invite stop family/<code> (mini invite list shows them)"),
        (s, _) => fail(&format!("unknown: mini invite {s} (new, list, stop)")),
    };
    match r {
        Ok(lines) => {
            for l in lines {
                println!("{l}");
            }
            0
        }
        Err(e) => fail(&e),
    }
}

fn run_preview(a: &Args) -> i32 {
    let dir = content_dir(a);
    if !local::looks_like_content(&dir) {
        fail(&format!("{} has no config.json and no trips/ folder; run mini in your content folder or pass --dir", dir.display()));
    }
    let web = preview::find_web(a.flags.get("web").map(|s| s.as_str())).unwrap_or_else(|e| fail(&e));
    let remote = server_url(a).map(|u| {
        let t = keychain::get(&u);
        (u, t)
    });
    let want: u16 = a.flags.get("port").map(|p| p.parse().unwrap_or_else(|_| fail("--port needs a number"))).unwrap_or(8780);
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
    rt.block_on(async move {
        let mut bound = None;
        for port in want..want.saturating_add(if a.flags.contains_key("port") { 1 } else { 20 }) {
            if let Ok(l) = tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
                bound = Some((l, port));
                break;
            }
        }
        let Some((l, port)) = bound else { fail(&format!("port {want} is taken")) };
        let p = preview::Preview::new(&dir, web.clone(), port, remote).unwrap_or_else(|e| fail(&e));
        let url = format!("http://127.0.0.1:{port}/");
        println!("Preview of {} on {url}", p.content.display());
        println!("  pages from {}", web.display());
        match &p.remote {
            Some((u, Some(_))) => println!("  Sync button syncs to {u}"),
            Some((u, None)) => println!("  no token for {u}: mini login {u} to use the Sync button"),
            None => println!("  not signed in to a server: the Sync button needs mini login <url>"),
        }
        println!("  Ctrl-C stops it.");
        if a.flags.contains_key("open") {
            let _ = std::process::Command::new("open").arg(&url).status();
        }
        let shutdown = async {
            let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
            tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = term.recv() => {} }
        };
        axum::serve(l, preview::router(p).into_make_service_with_connect_info::<std::net::SocketAddr>()).with_graceful_shutdown(shutdown).await.unwrap();
    });
    0
}

fn mail_week(a: &Args, dir: &std::path::Path, i: usize) -> String {
    a.pos.get(i).cloned().or_else(|| mail::newest_week(dir)).unwrap_or_else(|| fail("no draft in mail/: mini mail draft (or the mini-mail skill) writes one"))
}

/// The server client for mail commands: like sync, but optional for the preview.
fn mail_client(a: &Args) -> Option<Client> {
    let url = server_url(a)?;
    keychain::get(&url).map(|t| Client::new(&url, &t))
}

fn run_mail(a: &Args) -> i32 {
    let dir = content_dir(a);
    if !local::looks_like_content(&dir) {
        fail(&format!("{} has no config.json and no trips/ folder; run mini in your content folder or pass --dir", dir.display()));
    }
    let sub = a.pos.first().map(|s| s.as_str()).unwrap_or("");
    match sub {
        "draft" => {
            let o = mail::DraftOptions { week: a.flags.get("week").cloned(), trip: a.flags.get("trip").cloned(), force: a.flags.contains_key("force"), offline: a.flags.contains_key("offline"), ..Default::default() };
            let r = mail::draft(&dir, &o).unwrap_or_else(|e| fail(&e));
            println!("Draft mail/{} ({} days, languages {})", r.week, r.days, r.langs.join(", "));
            println!("  photo: {}", r.photo.as_deref().unwrap_or("none (no photo in these days)"));
            match &r.map {
                Ok(()) => println!("  map:   mail/{}/map.jpg", r.week),
                Err(e) => println!("  map:   not drawn: {e}"),
            }
            if !r.kept.is_empty() {
                println!("  kept the texts already there: {} (--force writes new ones)", r.kept.join(", "));
            }
            println!("Next: write the two sentences in each mail/{}/<lang>.md (lines with TODO), then mini mail preview", r.week);
            0
        }
        "preview" => {
            let week = mail_week(a, &dir, 1);
            mail::load(&dir, &week).unwrap_or_else(|e| fail(&e));
            let p = Arc::new(mail_preview::MailPreview { content: dir.canonicalize().unwrap_or(dir.clone()), week: week.clone(), client: mail_client(a), test_to: mail::test_to(&dir, a.flags.get("to").map(|s| s.as_str())) });
            let want: u16 = a.flags.get("port").map(|p| p.parse().unwrap_or_else(|_| fail("--port needs a number"))).unwrap_or(8790);
            let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
            rt.block_on(async move {
                let mut bound = None;
                for port in want..want.saturating_add(if a.flags.contains_key("port") { 1 } else { 20 }) {
                    if let Ok(l) = tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
                        bound = Some((l, port));
                        break;
                    }
                }
                let Some((l, port)) = bound else { fail(&format!("port {want} is taken")) };
                let url = format!("http://127.0.0.1:{port}/");
                println!("Mail preview of mail/{week} on {url}");
                match &p.client {
                    Some(c) => println!("  Test mail and Send go through {}", c.base),
                    None => println!("  not signed in to a server: preview only (mini login <url>)"),
                }
                println!("  Ctrl-C stops it.");
                if a.flags.contains_key("open") {
                    let _ = std::process::Command::new("open").arg(&url).status();
                }
                let shutdown = async {
                    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
                    tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = term.recv() => {} }
                };
                axum::serve(l, mail_preview::router(p)).with_graceful_shutdown(shutdown).await.unwrap();
            });
            0
        }
        "test" | "send" | "status" => {
            let week = mail_week(a, &dir, 1);
            let d = mail::load(&dir, &week).unwrap_or_else(|e| fail(&e));
            let client = client_for(a);
            if sub == "status" {
                let s = mail::follow(&client, &d, |_| {}).unwrap_or_else(|e| fail(&e));
                print_mail_status(&s);
                return 0;
            }
            let test = sub == "test";
            let body = if test {
                let to = mail::test_to(&dir, a.flags.get("to").map(|s| s.as_str()));
                if to.is_empty() {
                    fail("no address for the test mail: --to you@example.ch, or \"mail\": {\"testTo\": \"you@example.ch\"} in config.json");
                }
                mail::send_body(&d, true, &to, None, &Default::default())
            } else {
                let todo: Vec<&String> = d.texts.iter().filter(|(_, t)| t.contains("TODO")).map(|(l, _)| l).collect();
                if !todo.is_empty() {
                    fail(&format!("mail/{week}: the text for {} still says TODO", todo.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")));
                }
                let langs: Vec<String> = d.texts.keys().cloned().collect();
                let ppl: Vec<mail::Person> = mail::people(&dir, &langs).into_iter().filter(|p| p.gets_it()).collect();
                let only: Option<Vec<String>> = a.flags.get("only").map(|o| o.split(',').filter_map(|e| server::auth::norm_email(&serde_json::json!(e.trim()))).collect());
                if !a.flags.contains_key("yes") {
                    let n = only.as_ref().map(|o| o.len()).unwrap_or(ppl.len());
                    let mut by: std::collections::BTreeMap<&str, usize> = Default::default();
                    for p in ppl.iter().filter(|p| only.as_ref().map(|o| o.contains(&p.email)).unwrap_or(true)) {
                        *by.entry(p.lang.as_str()).or_default() += 1;
                    }
                    eprintln!("Send mail/{week} to {n} people ({}) through {}? The server sends one per second, each person once.", by.iter().map(|(l, n)| format!("{n} {l}")).collect::<Vec<_>>().join(", "), client.base);
                    if !std::io::stdin().is_terminal() {
                        fail("not sent: pass --yes to send without asking");
                    }
                    eprint!("[y/N] ");
                    let _ = std::io::stderr().flush();
                    let mut l = String::new();
                    let _ = std::io::stdin().lock().read_line(&mut l);
                    if !matches!(l.trim(), "y" | "Y" | "yes" | "j" | "J" | "ja") {
                        println!("Not sent.");
                        return 1;
                    }
                }
                mail::send_body(&d, false, &[], only.as_deref(), &Default::default())
            }
            .unwrap_or_else(|e| fail(&e));
            let r = client.mail_send(&body).unwrap_or_else(|e| fail(&format!("not sent: {e}")));
            println!(
                "{} {} mails ({}){}",
                if r["logMode"] == true { "Log mode: the server writes" } else { "The server sends" },
                r["total"],
                r["languages"].as_object().map(|o| o.iter().map(|(l, n)| format!("{n} {l}")).collect::<Vec<_>>().join(", ")).unwrap_or_default(),
                if r["alreadySent"].as_u64().unwrap_or(0) > 0 { format!("; {} have it already", r["alreadySent"]) } else { String::new() }
            );
            let tty = std::io::stderr().is_terminal();
            let s = mail::follow(&client, &d, |s| {
                if tty {
                    eprint!("\r\x1b[2K{} / {}", s["job"]["done"], s["job"]["total"]);
                }
            })
            .unwrap_or_else(|e| fail(&e));
            if tty {
                eprint!("\r\x1b[2K");
            }
            print_mail_status(&s);
            if s["job"]["failed"].as_u64().unwrap_or(0) > 0 { 2 } else { 0 }
        }
        "" => fail("mini mail draft | preview | test | send | status (mini help)"),
        x => fail(&format!("unknown: mini mail {x} (mini help)")),
    }
}

fn print_mail_status(s: &serde_json::Value) {
    let j = &s["job"];
    if j.is_object() {
        println!(
            "{}{}: {} of {} {}{}{}",
            if j["test"] == true { "Test mail " } else { "" },
            s["week"].as_str().unwrap_or(""),
            j["done"],
            j["total"],
            if s["logMode"] == true { "written to the server's outbox folder (log mode, nothing sent)" } else { "sent" },
            if j["failed"].as_u64().unwrap_or(0) > 0 { format!(", {} failed", j["failed"]) } else { String::new() },
            if j["cancelled"] == true { ", stopped" } else { "" },
        );
    }
    let log = s["log"].as_array().cloned().unwrap_or_default();
    if !log.is_empty() {
        let sent = log.iter().filter(|l| l["status"] == "sent").count();
        println!("Log of {}: {sent} sent, {} not (mail/{}/sent.jsonl)", s["week"].as_str().unwrap_or(""), log.len() - sent, s["week"].as_str().unwrap_or(""));
        for l in log.iter().filter(|l| l["status"] != "sent") {
            println!("  {} {}: {}", l["email"].as_str().unwrap_or(""), l["status"].as_str().unwrap_or(""), l["error"].as_str().unwrap_or(""));
        }
    }
}
