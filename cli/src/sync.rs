//! `mini sync`: plan section "What one sync does".
//!
//! 1. scan the folder (sha256, cached)   2. GET the server's manifest   3. diff
//! 4. PUT new and changed files, 4 at a time, each with its sha256      5. DELETE what was removed here
//! 6. GPS and weather logs: the server merges them by timestamp; pull its copy so both sides are equal
//! 7. comments and reactions -> .mini/inbox.json (read-only copy)       8. check the manifest again, summary
//! 9. contacts -> private/contacts.json; local changes go up with --contacts-up (see contacts.rs)
//!
//! A sync that breaks off (network gone, laptop closed) is picked up by the next one: every file the server
//! already has with the right hash is skipped, so only the rest goes. Single files are retried with a pause
//! (about two minutes in all) before the run gives up.
use crate::local::{self, HashCache, LocalFile};
use crate::remote::{Client, NetError, RemoteFile};
use crate::summary::{self, Counts};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

/// More deletions than this need a yes (a renamed folder or the wrong folder must not empty the site).
pub const ASK_DELETE_OVER: usize = 10;

pub struct Options {
    pub content: PathBuf,
    pub dry_run: bool,
    /// delete more than ASK_DELETE_OVER files without asking
    pub yes: bool,
    pub jobs: usize,
    /// pauses between tries of one request (network errors, 5xx, 429)
    pub retry: Vec<Duration>,
    /// read every file again instead of trusting the size + mtime cache
    pub rehash: bool,
    /// `--contacts-up`: send the changes in private/contacts.json, removals too
    pub contacts_up: bool,
}

impl Options {
    pub fn new(content: &Path) -> Options {
        Options { content: content.to_path_buf(), dry_run: false, yes: false, rehash: false, contacts_up: false, jobs: 4, retry: [1, 2, 4, 8, 15, 30, 30, 30].iter().map(|s| Duration::from_secs(*s)).collect() }
    }
}

/// Live progress, read by the terminal line and by the preview's sync sheet.
#[derive(Default, Debug)]
pub struct Progress {
    pub phase: String,
    pub files_done: usize,
    pub files_total: usize,
    pub bytes_total: u64,
    pub bytes_done: Arc<AtomicU64>,
}

pub type Shared = Arc<Mutex<Progress>>;

#[derive(Clone, Debug)]
pub struct Item {
    pub path: String,
    pub size: u64,
    pub sha256: String,
    /// the server does not have it yet
    pub new: bool,
}

#[derive(Default, Debug)]
pub struct Plan {
    /// content files that are new or changed here
    pub upload: Vec<Item>,
    /// GPS / weather logs that differ (or exist only here): merged on the server, then pulled
    pub logs: Vec<Item>,
    /// logs only the server has (the phone sent them): pulled
    pub pull: Vec<RemoteFile>,
    /// content files the server has and this folder no longer has
    pub delete: Vec<RemoteFile>,
}

pub fn is_log(p: &str) -> bool {
    p.starts_with("gps/") || p.starts_with("weather/")
}

/// The files the server merges instead of overwriting (docs/api.md, "Log files merge instead of overwrite").
pub fn mergeable(p: &str) -> bool {
    let name = p.rsplit('/').next().unwrap_or("");
    (p.starts_with("gps/") && name.ends_with(".jsonl")) || (p.starts_with("weather/") && (name.ends_with(".jsonl") || latest_wins(p)))
}

/// One record whose newer `t` wins: the current weather and the readers' forecast.
fn latest_wins(p: &str) -> bool {
    p == "weather/now.json" || p == "weather/forecast.json"
}

pub fn make_plan(local: &BTreeMap<String, LocalFile>, remote: &BTreeMap<String, RemoteFile>) -> Plan {
    let mut p = Plan::default();
    for (path, l) in local {
        let r = remote.get(path);
        if r.map(|r| r.sha256 == l.sha256).unwrap_or(false) {
            continue;
        }
        let it = Item { path: path.clone(), size: l.size, sha256: l.sha256.clone(), new: r.is_none() };
        if mergeable(path) { p.logs.push(it) } else { p.upload.push(it) }
    }
    for (path, r) in remote {
        if !local.contains_key(path) {
            if is_log(path) { p.pull.push(r.clone()) } else { p.delete.push(r.clone()) }
        }
    }
    p
}

impl Plan {
    pub fn is_empty(&self) -> bool {
        self.upload.is_empty() && self.logs.is_empty() && self.pull.is_empty() && self.delete.is_empty()
    }

    pub fn bytes_up(&self) -> u64 {
        self.upload.iter().map(|i| i.size).sum()
    }

    pub fn counts(&self) -> Counts {
        let mut c = Counts::default();
        for i in &self.upload {
            c.add(&i.path, i.new);
        }
        c
    }

    pub fn to_json(&self) -> Value {
        let it = |i: &Item| json!({"path": i.path, "size": i.size, "new": i.new});
        json!({
            "upload": self.upload.iter().map(it).collect::<Vec<_>>(),
            "logs": self.logs.iter().map(it).collect::<Vec<_>>(),
            "pull": self.pull.iter().map(|r| json!({"path": r.path, "size": r.size})).collect::<Vec<_>>(),
            "delete": self.delete.iter().map(|r| json!({"path": r.path, "size": r.size})).collect::<Vec<_>>(),
            "counts": self.counts().to_json(),
            "files": self.upload.len(),
            "bytes": self.bytes_up(),
        })
    }
}

#[derive(Default, Debug)]
pub struct Report {
    pub dry_run: bool,
    pub plan: Plan,
    pub private_trips: Vec<String>,
    pub bad_names: Vec<String>,
    /// the run before this one did not finish: (files sent then, files planned then)
    pub resumed: Option<(u64, u64)>,
    pub sent: Vec<Item>,
    pub deleted: Vec<String>,
    /// logs brought down (server-only, or the server's merged copy)
    pub pulled: Vec<String>,
    /// logs that had lines the server did not have, so they went up first
    pub logs_sent: Vec<String>,
    pub delete_skipped: usize,
    pub failed: Vec<(String, String)>,
    pub warnings: Vec<String>,
    pub new_comments: usize,
    pub comments: usize,
    pub reactions: usize,
    pub bytes_sent: u64,
    pub secs: f64,
    /// stopped before the end; the next `mini sync` sends the rest
    pub interrupted: Option<String>,
    /// the contacts round (None when it did not run: the sync stopped before it)
    pub contacts: Option<crate::contacts::Report>,
    /// (contact e-mail, file about to be uploaded that contains it)
    pub contact_leaks: Vec<(String, String)>,
}

impl Report {
    pub fn counts(&self) -> Counts {
        let mut c = Counts::default();
        for i in &self.sent {
            c.add(&i.path, i.new);
        }
        for p in &self.logs_sent {
            c.add(p, false);
        }
        c
    }

    /// Requests that changed something on the server (PUT and DELETE).
    pub fn requests_sent(&self) -> usize {
        self.sent.len() + self.logs_sent.len() + self.deleted.len()
    }

    /// The lines the terminal and the preview show.
    pub fn lines(&self, de: bool) -> Vec<String> {
        let mut out = vec![];
        if let Some((s, n)) = self.resumed {
            out.push(if de { format!("Die letzte Synchronisierung wurde unterbrochen ({s} von {n}); es geht weiter.") } else { format!("The last sync broke off ({s} of {n}); carrying on.") });
        }
        if self.dry_run {
            let c = self.plan.counts();
            let mut l = if c.is_empty() { String::new() } else { c.words(de) };
            if !self.plan.upload.is_empty() {
                l = format!("{l} · {} · {}", summary::files(self.plan.upload.len(), de), summary::size(self.plan.bytes_up(), de));
            }
            if !self.plan.delete.is_empty() {
                l = format!("{}{}{}", l, if l.is_empty() { "" } else { " · " }, if de { format!("{} löschen", summary::files(self.plan.delete.len(), de)) } else { format!("delete {}", summary::files(self.plan.delete.len(), de)) });
            }
            let back = self.plan.pull.len() + self.plan.logs.len();
            if back > 0 {
                l = format!("{}{}{}", l, if l.is_empty() { "" } else { " · " }, if de { format!("GPS und Wetter abgleichen ({})", summary::files(back, de)) } else { format!("GPS and weather to match ({})", summary::files(back, de)) });
            }
            out.push(if l.is_empty() { if de { "Alles synchronisiert, nichts zu senden.".into() } else { "Everything in sync, nothing to send.".into() } } else { format!("{}{l}", if de { "Würde senden: " } else { "Would send: " }) });
            self.contact_lines(de, &mut out);
            return out;
        }
        let c = self.counts();
        let n = self.sent.len() + self.logs_sent.len();
        if n == 0 && self.deleted.is_empty() {
            out.push(if de { "Alles synchronisiert, nichts gesendet".into() } else { "Everything in sync, nothing sent".into() });
        } else {
            let mut l = c.words(de);
            if !self.deleted.is_empty() {
                let d = if de { format!("{} gelöscht", self.deleted.len()) } else { format!("{} deleted", self.deleted.len()) };
                l = if l.is_empty() { d } else { format!("{l}, {d}") };
            }
            out.push(format!("{l} · {} · {} · {}", summary::files(n, de), summary::size(self.bytes_sent, de), summary::duration(self.secs)));
        }
        let mut back = vec![];
        if !self.pulled.is_empty() {
            back.push(if de { format!("GPS und Wetter ({})", summary::files(self.pulled.len(), de)) } else { format!("GPS and weather ({})", summary::files(self.pulled.len(), de)) });
        }
        if self.new_comments > 0 {
            back.push(if de { format!("{} {}", self.new_comments, if self.new_comments == 1 { "neuer Kommentar" } else { "neue Kommentare" }) } else { format!("{} new comment{}", self.new_comments, if self.new_comments == 1 { "" } else { "s" }) });
        }
        if !back.is_empty() {
            out.push(format!("{} {}", if de { "Zurück:" } else { "Back:" }, back.join(", ")));
        }
        if self.delete_skipped > 0 {
            out.push(if de { format!("{} nicht gelöscht: mit `mini sync --yes` bestätigen.", summary::files(self.delete_skipped, de)) } else { format!("{} not deleted: confirm with `mini sync --yes`.", summary::files(self.delete_skipped, de)) });
        }
        for (p, e) in &self.failed {
            out.push(if de { format!("Nicht gesendet: {p} ({e})") } else { format!("Not sent: {p} ({e})") });
        }
        for w in &self.warnings {
            out.push(w.clone());
        }
        if !self.private_trips.is_empty() {
            out.push(if de { format!("Privat, nicht synchronisiert: {}", self.private_trips.join(", ")) } else { format!("Private, not synced: {}", self.private_trips.join(", ")) });
        }
        if !self.bad_names.is_empty() {
            out.push(if de { format!("Dateinamen mit \\ oder : ausgelassen: {}", self.bad_names.join(", ")) } else { format!("Left out (\\ or : in the name): {}", self.bad_names.join(", ")) });
        }
        self.contact_lines(de, &mut out);
        if let Some(e) = &self.interrupted {
            out.push(if de { format!("Unterbrochen: {e}. `mini sync` nochmals ausführen, es macht dort weiter.") } else { format!("Interrupted: {e}. Run `mini sync` again; it carries on from there.") });
        }
        out
    }

    fn contact_lines(&self, de: bool, out: &mut Vec<String>) {
        for (e, p) in &self.contact_leaks {
            out.push(if de { format!("Achtung: {e} aus deinen Kontakten steht in {p}, das auf die Seite geht.") } else { format!("Careful: {e} from your contacts is in {p}, which goes to the site.") });
        }
        if let Some(c) = &self.contacts {
            out.extend(c.lines(de));
        }
    }

    pub fn to_json(&self, de: bool) -> Value {
        json!({
            "contacts": self.contacts.as_ref().map(|c| c.to_json()),
            "contactLeaks": self.contact_leaks.iter().map(|(e, p)| json!({"email": e, "path": p})).collect::<Vec<_>>(),
            "dryRun": self.dry_run,
            "ok": self.interrupted.is_none() && self.failed.is_empty(),
            "interrupted": self.interrupted,
            "resumed": self.resumed.map(|(s, n)| json!({"sent": s, "planned": n})),
            "plan": self.plan.to_json(),
            "counts": self.counts().to_json(),
            "sent": self.sent.iter().map(|i| json!({"path": i.path, "size": i.size, "new": i.new})).collect::<Vec<_>>(),
            "logsSent": self.logs_sent, "pulled": self.pulled, "deleted": self.deleted,
            "deleteSkipped": self.delete_skipped,
            "failed": self.failed.iter().map(|(p, e)| json!({"path": p, "error": e})).collect::<Vec<_>>(),
            "warnings": self.warnings, "privateTrips": self.private_trips,
            "newComments": self.new_comments, "comments": self.comments, "reactions": self.reactions,
            "bytes": self.bytes_sent, "secs": (self.secs * 10.0).round() / 10.0,
            "text": self.lines(de),
        })
    }
}

fn retry<T>(delays: &[Duration], stop: &AtomicBool, mut f: impl FnMut() -> Result<T, NetError>) -> Result<T, NetError> {
    let mut i = 0;
    loop {
        match f() {
            Err(NetError::Retry(m)) if i < delays.len() && !stop.load(Ordering::Relaxed) => {
                let until = Instant::now() + delays[i];
                while Instant::now() < until && !stop.load(Ordering::Relaxed) {
                    std::thread::sleep(Duration::from_millis(50).min(delays[i]));
                }
                i += 1;
                if stop.load(Ordering::Relaxed) {
                    return Err(NetError::Retry(m));
                }
            }
            r => return r,
        }
    }
}

// ---------- the state of the last run (.mini/sync-state.json) ----------

fn state_file(content: &Path) -> PathBuf {
    local::mini_dir(content).join("sync-state.json")
}

fn write_state(content: &Path, v: Value) {
    let _ = server::util::atomic_write(&state_file(content), v.to_string().as_bytes());
}

fn read_state(content: &Path) -> Value {
    std::fs::read(state_file(content)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null)
}

/// newer `t` wins (the server's rule for weather/now.json and weather/forecast.json)
fn merge_now(server: &str, local: &str) -> String {
    let t = |s: &str| serde_json::from_str::<Value>(s).ok().and_then(|v| v["t"].as_i64());
    match (t(server), t(local)) {
        (Some(a), Some(b)) if a >= b => server.to_string(),
        (_, Some(_)) => local.to_string(),
        _ => server.to_string(),
    }
}

/// Would the server's copy change if the laptop's lines were merged into it?
fn server_has_all(path: &str, server: &[u8], local: &[u8]) -> bool {
    let (s, l) = (String::from_utf8_lossy(server), String::from_utf8_lossy(local));
    if latest_wins(path) {
        return merge_now(&s, &l) == s;
    }
    // the same result with and without the laptop's lines (new keys and longer lines both change it)
    server::util::merge_jsonl(&s, &l).0 == server::util::merge_jsonl(&s, "").0
}

/// The whole sync. `confirm(n)` is asked when more than ASK_DELETE_OVER files would be deleted.
pub fn run(client: &Client, opts: &Options, progress: &Shared, confirm: &dyn Fn(&[RemoteFile]) -> bool) -> Result<Report, String> {
    let t0 = Instant::now();
    let content = opts.content.as_path();
    if !local::looks_like_content(content) {
        return Err(format!("{} has no config.json and no trips/ folder; run mini in your content folder or pass --dir", content.display()));
    }
    let stop = Arc::new(AtomicBool::new(false));
    let mut rep = Report { dry_run: opts.dry_run, ..Default::default() };
    let prev = read_state(content);
    if prev["finished"] == json!(false) && prev["url"].as_str() == Some(client.base.as_str()) {
        rep.resumed = Some((prev["sent"].as_u64().unwrap_or(0), prev["planned"].as_u64().unwrap_or(0)));
    }

    progress.lock().unwrap().phase = "scan".into();
    let mut cache = if opts.rehash { HashCache::empty(content) } else { HashCache::load(content) };
    let scan = local::scan(content, &mut cache)?;
    cache.save();
    rep.private_trips = scan.private_trips.clone();
    rep.bad_names = scan.bad_names.clone();

    progress.lock().unwrap().phase = "manifest".into();
    let remote = retry(&opts.retry, &stop, || client.manifest()).map_err(|e| e.to_string())?;
    let plan = make_plan(&scan.files, &remote);
    // contact addresses in what goes to the site (private/contacts.json itself never does)
    rep.contact_leaks = crate::contacts::leaks(content, &plan.upload.iter().map(|i| i.path.clone()).collect::<Vec<_>>());
    if opts.dry_run {
        contacts_round(client, opts, &mut rep);
        rep.plan = plan;
        rep.secs = t0.elapsed().as_secs_f64();
        return Ok(rep);
    }

    let planned = plan.upload.len() + plan.logs.len() + plan.delete.len() + plan.pull.len();
    if planned > 0 {
        write_state(content, json!({"url": client.base, "started": server::util::now_secs(), "finished": false, "planned": planned, "sent": 0}));
    }
    {
        let mut p = progress.lock().unwrap();
        p.phase = "upload".into();
        p.files_total = plan.upload.len();
        p.bytes_total = plan.bytes_up();
        p.files_done = 0;
        p.bytes_done.store(0, Ordering::Relaxed);
    }

    // 5. uploads, `jobs` at a time
    // the queue pops from the end: reversed, so files go up in path order (trip.json and days before photos)
    let queue = Arc::new(Mutex::new(plan.upload.iter().rev().cloned().collect::<Vec<_>>()));
    let (tx, rx) = mpsc::channel::<(Item, Result<Value, NetError>)>();
    let bytes_done = progress.lock().unwrap().bytes_done.clone();
    let mut workers = vec![];
    for _ in 0..opts.jobs.max(1).min(plan.upload.len().max(1)) {
        let (q, tx, stop, client, delays, bytes) = (queue.clone(), tx.clone(), stop.clone(), client.clone(), opts.retry.clone(), bytes_done.clone());
        let content = content.to_path_buf();
        workers.push(std::thread::spawn(move || loop {
            if stop.load(Ordering::Relaxed) {
                break;
            }
            let Some(it) = q.lock().unwrap().pop() else { break };
            let full = content.join(&it.path);
            let r = retry(&delays, &stop, || {
                let mine = Arc::new(AtomicU64::new(0));
                let r = client.put(&it.path, &full, it.size, &it.sha256, Some(mine.clone()));
                let n = mine.load(Ordering::Relaxed);
                bytes.fetch_add(n, Ordering::Relaxed);
                if r.is_err() {
                    bytes.fetch_sub(n, Ordering::Relaxed); // the next try sends it again
                }
                r
            });
            if tx.send((it, r)).is_err() {
                break;
            }
        }));
    }
    drop(tx);
    let mut sent_count = 0u64;
    for (it, r) in rx {
        match r {
            Ok(_) => {
                rep.bytes_sent += it.size;
                rep.sent.push(it);
                sent_count += 1;
                if sent_count % 10 == 0 {
                    write_state(content, json!({"url": client.base, "started": server::util::now_secs(), "finished": false, "planned": planned, "sent": sent_count}));
                }
            }
            Err(NetError::Refused(422, _)) => rep.failed.push((it.path, "changed while sending; sync again".into())),
            Err(NetError::Refused(413, m)) => rep.failed.push((it.path, m)),
            Err(NetError::Refused(c, m)) => rep.failed.push((it.path, format!("{c} {m}"))),
            Err(e @ NetError::Auth(_)) | Err(e @ NetError::Retry(_)) => {
                if rep.interrupted.is_none() {
                    rep.interrupted = Some(e.to_string());
                }
                stop.store(true, Ordering::Relaxed);
            }
        }
        progress.lock().unwrap().files_done += 1;
    }
    for w in workers {
        let _ = w.join();
    }
    rep.sent.sort_by(|a, b| a.path.cmp(&b.path));
    if rep.interrupted.is_some() {
        return Ok(finish(rep, content, client, planned, sent_count, t0));
    }

    // 6. deletions (ask first when there are many)
    progress.lock().unwrap().phase = "delete".into();
    // a top folder (trips/, figures/, config.json) with nothing in it here but files on the server looks like
    // a wrong or half-mounted folder: always ask then, however few files it is
    let root = |p: &str| p.split('/').next().unwrap_or("").to_string();
    let local_roots: BTreeSet<String> = scan.files.keys().map(|p| root(p)).collect();
    let risky = plan.delete.iter().any(|r| !local_roots.contains(&root(&r.path)));
    let allow = plan.delete.is_empty() || opts.yes || ((plan.delete.len() <= ASK_DELETE_OVER && !risky) || confirm(&plan.delete));
    if allow {
        for r in &plan.delete {
            match retry(&opts.retry, &stop, || client.delete(&r.path)) {
                Ok(()) => {
                    rep.deleted.push(r.path.clone());
                    sent_count += 1;
                }
                Err(NetError::Refused(c, m)) => rep.failed.push((r.path.clone(), format!("delete: {c} {m}"))),
                Err(e) => {
                    rep.interrupted = Some(e.to_string());
                    return Ok(finish(rep, content, client, planned, sent_count, t0));
                }
            }
        }
    } else {
        rep.delete_skipped = plan.delete.len();
    }

    // 7. GPS and weather: both sides end with the server's merged copy
    progress.lock().unwrap().phase = "logs".into();
    // Write the server's copy of a log, but only over the file this sync read (`expect`: its sha256, or None
    // when there was no file): if the logger appended meanwhile, leave it for the next sync. The old file is
    // kept in .mini/backup/ first, so lines the merge drops (no timestamp, cut off) are never lost.
    let write_local = |cache: &mut HashCache, rel: &str, b: &[u8], expect: Option<&str>| -> Result<(), String> {
        let full = local::safe_target(content, rel)?;
        let now = std::fs::read(&full).ok();
        if now.as_deref().map(server::util::sha_hex).as_deref() != expect {
            return Err("changed on this computer during the sync; the next sync takes it".into());
        }
        if let Some(old) = now {
            let bak = local::mini_dir(content).join("backup").join(rel);
            server::util::atomic_write(&bak, &old).map_err(|e| format!("cannot keep a backup of {rel}: {e}"))?;
        }
        server::util::atomic_write(&full, b).map_err(|e| format!("cannot write {rel}: {e}"))?;
        cache.note(rel, &full, &server::util::sha_hex(b));
        Ok(())
    };
    let mut logs_err: Option<NetError> = None;
    for it in &plan.logs {
        let full = content.join(&it.path);
        let mine = match std::fs::read(&full) {
            Ok(b) => b,
            Err(e) => {
                rep.failed.push((it.path.clone(), format!("cannot read: {e}")));
                continue;
            }
        };
        let step = || -> Result<(bool, Vec<u8>), NetError> {
            if !it.new {
                let theirs = retry(&opts.retry, &stop, || client.get(&it.path))?;
                if server_has_all(&it.path, &theirs, &mine) {
                    return Ok((false, theirs)); // nothing new here: just take the server's copy
                }
            }
            let ans = retry(&opts.retry, &stop, || client.put(&it.path, &full, it.size, &it.sha256, None))?;
            if ans["sha256"].as_str() == Some(it.sha256.as_str()) {
                return Ok((true, mine.clone()));
            }
            Ok((true, retry(&opts.retry, &stop, || client.get(&it.path))?))
        };
        match step() {
            Ok((up, b)) => {
                if up {
                    rep.logs_sent.push(it.path.clone());
                    rep.bytes_sent += it.size;
                    sent_count += 1;
                }
                if b != mine {
                    match write_local(&mut cache, &it.path, &b, Some(&it.sha256)) {
                        Ok(()) => rep.pulled.push(it.path.clone()),
                        Err(m) => rep.failed.push((it.path.clone(), m)),
                    }
                }
            }
            Err(NetError::Refused(c, m)) => rep.failed.push((it.path.clone(), format!("{c} {m}"))),
            Err(e) => {
                logs_err = Some(e);
                break;
            }
        }
    }
    if logs_err.is_none() {
        for r in &plan.pull {
            match retry(&opts.retry, &stop, || client.get(&r.path)) {
                Ok(b) => match write_local(&mut cache, &r.path, &b, None) {
                    Ok(()) => rep.pulled.push(r.path.clone()),
                    Err(m) => rep.failed.push((r.path.clone(), m)),
                },
                Err(NetError::Refused(404, _)) => {}
                Err(NetError::Refused(c, m)) => rep.failed.push((r.path.clone(), format!("pull: {c} {m}"))),
                Err(e) => {
                    logs_err = Some(e);
                    break;
                }
            }
        }
    }
    cache.save();
    if let Some(e) = logs_err {
        rep.interrupted = Some(e.to_string());
        return Ok(finish(rep, content, client, planned, sent_count, t0));
    }

    // 8. comments and reactions, read-only copy for the preview
    progress.lock().unwrap().phase = "inbox".into();
    match retry(&opts.retry[..opts.retry.len().min(3)], &stop, || client.inbox()) {
        Ok(v) => {
            let f = local::mini_dir(content).join("inbox.json");
            let old: BTreeSet<i64> = std::fs::read(&f)
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .and_then(|v| v["comments"].as_array().map(|a| a.iter().filter_map(|c| c["id"].as_i64()).collect()))
                .unwrap_or_default();
            let comments = v["comments"].as_array().cloned().unwrap_or_default();
            rep.comments = comments.len();
            rep.reactions = v["reactions"].as_array().map(|a| a.len()).unwrap_or(0);
            let had_inbox = f.is_file();
            rep.new_comments = if had_inbox { comments.iter().filter(|c| c["id"].as_i64().map(|i| !old.contains(&i)).unwrap_or(false)).count() } else { comments.len() };
            if let Err(e) = server::util::atomic_write(&f, serde_json::to_string_pretty(&v).unwrap().as_bytes()) {
                rep.warnings.push(format!("cannot write .mini/inbox.json: {e}"));
            }
        }
        Err(e) => rep.warnings.push(format!("comments not fetched: {e}")),
    }

    // 9. check what the server has now
    if !rep.sent.is_empty() || !rep.deleted.is_empty() {
        progress.lock().unwrap().phase = "check".into();
        match retry(&opts.retry[..opts.retry.len().min(3)], &stop, || client.manifest()) {
            Ok(now) => {
                for it in &rep.sent {
                    if now.get(&it.path).map(|r| r.sha256 != it.sha256).unwrap_or(true) {
                        rep.warnings.push(format!("{} is not on the server as sent (changed by someone else?)", it.path));
                    }
                }
                for p in &rep.deleted {
                    if now.contains_key(p) {
                        rep.warnings.push(format!("{p} is still on the server"));
                    }
                }
            }
            Err(e) => rep.warnings.push(format!("final check skipped: {e}")),
        }
    }
    // 10. contacts
    progress.lock().unwrap().phase = "contacts".into();
    contacts_round(client, opts, &mut rep);
    rep.plan = plan;
    Ok(finish(rep, content, client, planned, sent_count, t0))
}

/// The contacts step never stops a sync: a problem becomes a warning line.
fn contacts_round(client: &Client, opts: &Options, rep: &mut Report) {
    let co = crate::contacts::Options { up: opts.contacts_up, sync_up: crate::contacts::sync_up_setting(&opts.content), dry_run: opts.dry_run };
    match crate::contacts::sync(client, &opts.content, &co) {
        Ok(c) => rep.contacts = Some(c),
        Err(e) => rep.warnings.push(e),
    }
}

fn finish(mut rep: Report, content: &Path, client: &Client, planned: usize, sent: u64, t0: Instant) -> Report {
    rep.secs = t0.elapsed().as_secs_f64();
    if planned > 0 || rep.resumed.is_some() {
        write_state(content, json!({"url": client.base, "started": server::util::now_secs(), "finished": rep.interrupted.is_none(), "planned": planned, "sent": sent}));
    }
    rep
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lf(p: &str, sha: &str) -> (String, LocalFile) {
        (p.into(), LocalFile { path: p.into(), size: 1, sha256: sha.into() })
    }
    fn rf(p: &str, sha: &str) -> (String, RemoteFile) {
        (p.into(), RemoteFile { path: p.into(), size: 1, sha256: sha.into() })
    }

    #[test]
    fn diff() {
        let local: BTreeMap<_, _> = [lf("config.json", "a"), lf("trips/t/trip.json", "b"), lf("trips/t/entries/new.json", "c"), lf("gps/2026-11.jsonl", "g1"), lf("gps/2026-12.jsonl", "g2")].into();
        let remote: BTreeMap<_, _> = [rf("config.json", "a"), rf("trips/t/trip.json", "OLD"), rf("trips/t/media/d/gone.jpg", "x"), rf("gps/2026-11.jsonl", "phone"), rf("weather/now.json", "w")].into();
        let p = make_plan(&local, &remote);
        assert_eq!(p.upload.iter().map(|i| (i.path.as_str(), i.new)).collect::<Vec<_>>(), [("trips/t/entries/new.json", true), ("trips/t/trip.json", false)]);
        assert_eq!(p.logs.iter().map(|i| (i.path.as_str(), i.new)).collect::<Vec<_>>(), [("gps/2026-11.jsonl", false), ("gps/2026-12.jsonl", true)]);
        assert_eq!(p.pull.iter().map(|r| r.path.as_str()).collect::<Vec<_>>(), ["weather/now.json"]);
        assert_eq!(p.delete.iter().map(|r| r.path.as_str()).collect::<Vec<_>>(), ["trips/t/media/d/gone.jpg"]);
        // same on both sides: nothing to do
        let same = make_plan(&local, &local.iter().map(|(k, v)| (k.clone(), RemoteFile { path: k.clone(), size: v.size, sha256: v.sha256.clone() })).collect());
        assert!(same.is_empty());
    }

    #[test]
    fn log_rules() {
        assert!(mergeable("gps/2026-11.jsonl"));
        assert!(mergeable("weather/now.json"));
        assert!(mergeable("weather/forecast.json"));
        assert!(mergeable("weather/2026-11.jsonl"));
        assert!(!mergeable("weather/notes.json"));
        assert!(is_log("weather/notes.json"));
        assert!(!is_log("trips/gps/x.jsonl"));
        let s = b"[1, 46.9, 7.4]\n[2, 46.9, 7.4]\n";
        assert!(server_has_all("gps/a.jsonl", s, b"[1, 46.9, 7.4]\n"));
        assert!(!server_has_all("gps/a.jsonl", s, b"[3, 46.9, 7.4]\n"));
        assert!(!server_has_all("gps/a.jsonl", s, b"[1, 46.9, 7.4, \"car\", 400]\n")); // richer line replaces
        assert!(server_has_all("weather/now.json", br#"{"t": 5}"#, br#"{"t": 4}"#));
        assert!(!server_has_all("weather/now.json", br#"{"t": 5}"#, br#"{"t": 6}"#));
        assert!(server_has_all("weather/forecast.json", br#"{"t": 5, "forecast": {}}"#, br#"{"t": 4, "forecast": {}}"#));
        assert!(!server_has_all("weather/forecast.json", br#"{"t": 5, "forecast": {}}"#, br#"{"t": 6, "forecast": {}}"#));
    }
}
