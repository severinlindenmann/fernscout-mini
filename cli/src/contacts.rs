//! The readers of the site as a private contact list on the laptop: `<content>/private/contacts.json`.
//!
//! Every `mini sync` brings the server's list down (docs/api.md, "Contacts"). Changes made in the file (a new
//! person, a new name, a group, `"status": "removed"` to block, `"active"` to let in again, or a person taken out) go up
//! only with `mini sync --contacts-up`, or with `"contacts": {"syncUp": true}` in config.json; blocking and
//! taking out always need `--contacts-up`. For one person the newer change wins: the server's last change to
//! them (a sign-in under another name, an access request) against the time the file was saved; a block always
//! holds.
//!
//! `group` is the reader's group: set by the invite link they signed up through (`mini invite`), or by you
//! (a-z, 0-9 and -, e.g. "family"; "" or null for none). The file is one JSON object, sorted by e-mail, the
//! same bytes for the same list. Fields you add to a person (`"phone": "..."`) are kept. `private/` is never uploaded, never served and never shown in the preview;
//! mini writes `private/.gitignore` so it stays out of git too.
//!
//! What the last sync saw on the server is kept in `private/.contacts-state.json`, so a change in the file can be
//! told from a change on the server.

use crate::remote::{Client, NetError};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

pub const FILE: &str = "private/contacts.json";
const ABOUT: &str = "Private: the readers of your site, kept up to date by mini sync. Never uploaded or shown. Edit a name, set status to removed (block) or active, or add a person; `mini sync --contacts-up` sends it.";
/// Fields mini writes from the server; every other field of a person is the owner's own and is kept.
const SERVER_FIELDS: [&str; 7] = ["status", "invitedBy", "firstSignIn", "lastSignIn", "lastSeen", "created", "source"];

pub fn file(content: &Path) -> PathBuf {
    content.join(FILE)
}

/// Inside private/ (it holds every address too): covered by the same .gitignore, never synced.
fn state_file(content: &Path) -> PathBuf {
    content.join("private").join(".contacts-state.json")
}

#[derive(Default, Debug, Clone)]
pub struct Options {
    /// `--contacts-up`: send every change, removals too
    pub up: bool,
    /// config.json `contacts.syncUp`: send additions and edits on every sync (removals still need `up`)
    pub sync_up: bool,
    pub dry_run: bool,
}

/// config.json `"contacts": {"syncUp": true}`
pub fn sync_up_setting(content: &Path) -> bool {
    std::fs::read(content.join("config.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).map(|v| v["contacts"]["syncUp"] == json!(true)).unwrap_or(false)
}

#[derive(Default, Debug)]
pub struct Report {
    /// people in the file after the sync
    pub total: usize,
    /// people the server has that the last sync did not
    pub new_from_server: usize,
    pub added_up: Vec<String>,
    pub changed_up: Vec<String>,
    pub blocked_up: Vec<String>,
    /// changes in the file that were not sent (no --contacts-up / syncUp)
    pub unsent: usize,
    /// removals and blocks in the file that need --contacts-up
    pub unsent_removals: usize,
    /// changed here and on the server; the server's was newer, so the file now has the server's
    pub server_won: Vec<String>,
    pub written: bool,
    pub warnings: Vec<String>,
}

impl Report {
    pub fn lines(&self, de: bool) -> Vec<String> {
        let mut out = vec![];
        let mut l = if de { format!("Kontakte: {} in {FILE}", self.total) } else { format!("Contacts: {} in {FILE}", self.total) };
        if self.new_from_server > 0 {
            l += &if de { format!(" ({} neu vom Server)", self.new_from_server) } else { format!(" ({} new from the server)", self.new_from_server) };
        }
        if self.total > 0 || self.written {
            out.push(l); // no readers and no file: nothing to say
        }
        let mut up = vec![];
        for (v, de_w, en_w) in [(&self.added_up, "hinzugefügt", "added"), (&self.changed_up, "geändert", "changed"), (&self.blocked_up, "gesperrt", "blocked")] {
            if !v.is_empty() {
                up.push(format!("{} {}", v.len(), if de { de_w } else { en_w }));
            }
        }
        if !up.is_empty() {
            out.push(format!("{} {}", if de { "Kontakte gesendet:" } else { "Contacts sent:" }, up.join(", ")));
        }
        if self.unsent > 0 {
            out.push(if de { format!("{} Kontakt-Änderungen nicht gesendet: `mini sync --contacts-up` sendet sie.", self.unsent) } else { format!("{} contact change(s) not sent: `mini sync --contacts-up` sends them.", self.unsent) });
        }
        if self.unsent_removals > 0 {
            out.push(if de { format!("{} Kontakte nur hier entfernt oder gesperrt: `mini sync --contacts-up` sperrt sie auf dem Server.", self.unsent_removals) } else { format!("{} contact(s) removed or blocked here only: `mini sync --contacts-up` blocks them on the server.", self.unsent_removals) });
        }
        if !self.server_won.is_empty() {
            out.push(if de { format!("Auf dem Server neuer, die Änderung hier wurde ersetzt: {}", self.server_won.join(", ")) } else { format!("Newer on the server, the change here was replaced: {}", self.server_won.join(", ")) });
        }
        out.extend(self.warnings.iter().cloned());
        out
    }

    pub fn to_json(&self) -> Value {
        json!({
            "total": self.total, "newFromServer": self.new_from_server,
            "added": self.added_up, "changed": self.changed_up, "blocked": self.blocked_up,
            "unsent": self.unsent, "unsentRemovals": self.unsent_removals, "serverWon": self.server_won,
            "written": self.written, "warnings": self.warnings,
        })
    }
}

/// What the owner can change about a person: name, status, group ("" = no group), and for the weekly teaser
/// the language (`"lang": "de"`, empty = not known) and `"mail": "weekly" | "off"` (empty = not set in the file).
#[derive(Clone, Debug, PartialEq)]
struct Editable {
    name: String,
    status: String,
    group: String,
    lang: String,
    mail: String,
}

fn editable(v: &Value) -> Editable {
    Editable {
        name: v["name"].as_str().unwrap_or("").trim().to_string(),
        status: v["status"].as_str().unwrap_or("active").to_string(),
        group: v["group"].as_str().unwrap_or("").trim().to_lowercase(),
        lang: v["lang"].as_str().unwrap_or("").trim().to_lowercase(),
        mail: v["mail"].as_str().unwrap_or("").trim().to_lowercase(),
    }
}

#[derive(Clone, Debug)]
struct Change {
    email: String,
    /// None: the person was taken out of the file
    to: Option<Editable>,
    /// what the server had at the last sync (None: a new person)
    before: Option<Editable>,
    ts: i64,
    /// the server does not know them yet
    new: bool,
}

impl Change {
    /// The status to send: only when the owner changed it (a rename alone never approves or unblocks anyone).
    fn status_change(&self) -> Option<&str> {
        let to = self.to.as_ref()?;
        match &self.before {
            Some(b) if b.status == to.status => None,
            _ => Some(to.status.as_str()),
        }
    }
    fn blocks(&self) -> bool {
        self.to.is_none() || self.status_change() == Some("removed")
    }
    fn body(&self) -> Value {
        let mut v = json!({"email": self.email, "updated": self.ts});
        match &self.to {
            None => v["status"] = json!("removed"),
            Some(e) => {
                if !e.name.is_empty() && self.before.as_ref().map(|b| b.name != e.name).unwrap_or(true) {
                    v["name"] = json!(e.name);
                }
                if let Some(st) = self.status_change() {
                    v["status"] = json!(st);
                }
                if self.before.as_ref().map(|b| b.group != e.group).unwrap_or(!e.group.is_empty()) {
                    v["group"] = json!(e.group);
                }
                if !e.lang.is_empty() && self.before.as_ref().map(|b| b.lang != e.lang).unwrap_or(true) {
                    v["lang"] = json!(e.lang);
                }
                if !e.mail.is_empty() && self.before.as_ref().map(|b| b.mail != e.mail).unwrap_or(true) {
                    v["mail"] = json!(e.mail);
                }
            }
        }
        v
    }
}

const STATUSES: [&str; 3] = ["active", "pending", "removed"];

fn norm(e: &str) -> Option<String> {
    server::auth::norm_email(&json!(e))
}

/// The file as read.
#[derive(Default)]
struct Local {
    /// e-mail -> person
    people: BTreeMap<String, Value>,
    /// when the file was saved: the time of every change found in it
    mtime: i64,
    /// entries that cannot be used (no valid address, the same address twice, an unknown status for a new
    /// person): kept in the file as they are, never sent
    bad: Vec<Value>,
    warnings: Vec<String>,
    /// the bytes read, to see whether the file changed while the sync ran
    raw: Vec<u8>,
}

/// None when there is no file. Err when it is there but cannot be used (it is never overwritten then).
fn read_file(content: &Path) -> Result<Option<Local>, String> {
    let f = file(content);
    let b = match std::fs::read(&f) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("cannot read {FILE}: {e}")),
    };
    let v: Value = serde_json::from_slice(&b).map_err(|e| format!("{FILE} is not valid JSON ({e}); fix it, mini leaves it alone until then"))?;
    let list = v.get("contacts").and_then(|c| c.as_array()).or_else(|| v.as_array()).ok_or(format!("{FILE} has no \"contacts\" list; mini leaves it alone"))?;
    let mtime = std::fs::metadata(&f).ok().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or_else(server::util::now_secs);
    let mut l = Local { mtime, ..Default::default() };
    for p in list {
        let shown = p["email"].as_str().unwrap_or("?").to_string();
        match p["email"].as_str().and_then(norm) {
            Some(e) if l.people.contains_key(&e) => {
                l.warnings.push(format!("{FILE}: {e} is in the list twice; the second one is left as it is, not sent"));
                l.bad.push(p.clone());
            }
            Some(e) => {
                l.people.insert(e, p.clone());
            }
            None => {
                l.warnings.push(format!("{FILE}: \"{shown}\" is not an e-mail address; left as it is, not sent"));
                l.bad.push(p.clone());
            }
        }
    }
    l.raw = b;
    Ok(Some(l))
}

struct State {
    /// what the server had after the last sync
    base: BTreeMap<String, Editable>,
    /// changes in the file not sent yet: e-mail -> (what it was changed to, when)
    pending: BTreeMap<String, (Option<Editable>, i64)>,
}

fn read_state(content: &Path, url: &str) -> State {
    let v: Value = std::fs::read(state_file(content)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    let mut s = State { base: BTreeMap::new(), pending: BTreeMap::new() };
    if v["url"].as_str() != Some(url) {
        return s; // another server: nothing in common
    }
    for (k, e) in v["base"].as_object().into_iter().flatten() {
        s.base.insert(k.clone(), editable(e));
    }
    for (k, p) in v["pending"].as_object().into_iter().flatten() {
        let to = if p["removed"] == json!(true) { None } else { Some(editable(p)) };
        s.pending.insert(k.clone(), (to, p["ts"].as_i64().unwrap_or(0)));
    }
    s
}

fn write_state(content: &Path, url: &str, s: &State) -> Result<(), String> {
    let base: Map<String, Value> = s.base.iter().map(|(k, e)| (k.clone(), json!({"name": e.name, "status": e.status, "group": e.group, "lang": e.lang, "mail": e.mail}))).collect();
    let pending: Map<String, Value> = s
        .pending
        .iter()
        .map(|(k, (to, ts))| (k.clone(), match to { Some(e) => json!({"name": e.name, "status": e.status, "group": e.group, "lang": e.lang, "mail": e.mail, "ts": ts}), None => json!({"removed": true, "ts": ts}) }))
        .collect();
    let v = json!({"url": url, "base": base, "pending": pending});
    let f = state_file(content);
    server::util::atomic_write(&f, serde_json::to_string_pretty(&v).unwrap().as_bytes()).map_err(|e| format!("cannot write private/.contacts-state.json: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// The person as the file shows them: the owner's own fields, then the server's.
fn person(server: Option<&Value>, mine: Option<&Value>, show: Option<&Editable>, source: &str) -> Value {
    let mut o = Map::new();
    if let Some(Value::Object(m)) = mine {
        for (k, v) in m {
            if !SERVER_FIELDS.contains(&k.as_str()) {
                o.insert(k.clone(), v.clone());
            }
        }
    }
    if let Some(s) = server {
        o.insert("email".into(), s["email"].clone());
        for k in ["invitedBy", "firstSignIn", "lastSignIn", "lastSeen"] {
            o.insert(k.into(), s[k].clone());
        }
        o.insert("name".into(), s["name"].clone());
        o.insert("status".into(), s["status"].clone());
        o.insert("group".into(), s["group"].as_str().filter(|g| !g.is_empty()).map(|g| json!(g)).unwrap_or(Value::Null));
        if let Some(l) = s["lang"].as_str() {
            o.insert("lang".into(), json!(l));
        }
        o.insert("mail".into(), json!(s["mail"].as_str().unwrap_or("weekly")));
    } else {
        o.insert("invitedBy".into(), json!("owner"));
    }
    if let Some(e) = show {
        o.insert("name".into(), json!(e.name));
        o.insert("status".into(), json!(e.status));
        o.insert("group".into(), if e.group.is_empty() { Value::Null } else { json!(e.group) });
        if !e.lang.is_empty() {
            o.insert("lang".into(), json!(e.lang));
        }
        if !e.mail.is_empty() {
            o.insert("mail".into(), json!(e.mail));
        }
    }
    o.insert("source".into(), json!(source));
    Value::Object(o)
}

fn render(people: &BTreeMap<String, Value>, bad: &[Value]) -> Vec<u8> {
    let mut list: Vec<Value> = people.values().cloned().collect();
    list.extend(bad.iter().cloned());
    let v = json!({"about": ABOUT, "contacts": list});
    let mut s = serde_json::to_string_pretty(&v).unwrap();
    s.push('\n');
    s.into_bytes()
}

/// Makes sure `private/` stays out of any git repository the content folder is in.
pub fn guard_folder(content: &Path) -> Result<(), String> {
    let dir = content.join("private");
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create private/: {e}"))?;
    let real = dir.canonicalize().map_err(|e| e.to_string())?;
    if !real.starts_with(content.canonicalize().map_err(|e| e.to_string())?) || std::fs::symlink_metadata(&dir).map(|m| m.file_type().is_symlink()).unwrap_or(false) {
        return Err("private/ is a link to somewhere else; mini does not write contacts there".into());
    }
    let gi = dir.join(".gitignore");
    if !gi.exists() {
        std::fs::write(&gi, "# contacts and other private files: never in git, never synced\n*\n").map_err(|e| format!("cannot write private/.gitignore: {e}"))?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

/// One contacts round: GET the server's list, send what may go up, write the file.
pub fn sync(client: &Client, content: &Path, o: &Options) -> Result<Report, String> {
    let mut rep = Report::default();
    let netmsg = |e: NetError| match e {
        NetError::Refused(404, _) => "contacts not synced: this server is older and has no contacts yet".to_string(),
        e => format!("contacts not synced: {e}"),
    };
    let server_list = client.contacts().map_err(netmsg)?;
    let srv: BTreeMap<String, Value> = server_list.into_iter().filter_map(|c| Some((norm(c["email"].as_str()?)?, c))).collect();
    let mut st = read_state(content, &client.base);
    let local = read_file(content)?;
    let had_file = local.is_some();
    let Local { people: mut mine, mtime, bad: mut bad_people, warnings, raw } = local.unwrap_or_default();
    rep.warnings.extend(warnings);

    // 1. what changed in the file since the last sync
    let when = |email: &str, to: &Option<Editable>| match st.pending.get(email) {
        Some((p, ts)) if p == to => *ts,
        _ => mtime,
    };
    let mut changes: Vec<Change> = vec![];
    if had_file {
        let mut unusable = vec![];
        for (email, p) in &mine {
            let mut e = editable(p);
            e.status = e.status.trim().to_lowercase();
            let before = st.base.get(email).cloned().or_else(|| srv.get(email).map(editable));
            let known = STATUSES.contains(&e.status.as_str());
            match &before {
                // a typo must never let anyone in: a new person with an unknown status stays as it is
                None if !known || e.status == "pending" => {
                    rep.warnings.push(format!("{FILE}: {email} has status \"{}\"; use active or removed. Left as it is, not sent", e.status));
                    unusable.push(email.clone());
                    continue;
                }
                // only the reader can ask (pending); an unknown word changes nothing
                Some(b) if !known || (e.status == "pending" && b.status != "pending") => {
                    rep.warnings.push(format!("{FILE}: {email} has status \"{}\"; use active or removed. The status was not changed", e.status));
                    e.status = b.status.clone();
                }
                _ => {}
            }
            // an empty name is no rename; a language or teaser setting left out is no change either
            if let Some(b) = &before {
                if e.name.is_empty() {
                    e.name = b.name.clone();
                }
                if e.lang.is_empty() {
                    e.lang = b.lang.clone();
                }
                if e.mail.is_empty() {
                    e.mail = b.mail.clone();
                }
            }
            let bad_lang = !e.lang.is_empty() && !(e.lang.len() == 2 && e.lang.chars().all(|c| c.is_ascii_lowercase()));
            let bad_mail = !["", "weekly", "off"].contains(&e.mail.as_str());
            if bad_lang || bad_mail {
                rep.warnings.push(format!("{FILE}: {email}: use \"lang\": \"de\" (two letters) and \"mail\": \"weekly\" or \"off\". Not sent"));
                let b = before.clone().unwrap_or(Editable { name: String::new(), status: String::new(), group: String::new(), lang: String::new(), mail: String::new() });
                if bad_lang {
                    e.lang = b.lang;
                }
                if bad_mail {
                    e.mail = b.mail;
                }
            }
            // no change, or the server has it already (an earlier answer got lost)
            if before.as_ref() == Some(&e) || srv.get(email).map(editable).as_ref() == Some(&e) {
                continue;
            }
            let to = Some(e);
            changes.push(Change { email: email.clone(), ts: when(email, &to), to, before, new: !srv.contains_key(email) });
        }
        for email in unusable {
            if let Some(p) = mine.remove(&email) {
                bad_people.push(p);
            }
        }
        for email in st.base.keys() {
            if !mine.contains_key(email) && srv.get(email).map(|s| s["status"] != "removed").unwrap_or(false) {
                changes.push(Change { email: email.clone(), to: None, before: st.base.get(email).cloned(), ts: when(email, &None), new: false });
            }
        }
    }

    // 2. newest wins: a change the server has overtaken is dropped here already
    let srv_updated = |email: &str| srv.get(email).and_then(|s| s["updated"].as_i64()).unwrap_or(0);
    // (a block always holds, like on the server)
    let (live, lost): (Vec<Change>, Vec<Change>) = changes.into_iter().partition(|c| c.new || c.blocks() || srv_updated(&c.email) < c.ts);
    rep.server_won = lost.iter().map(|c| c.email.clone()).collect();

    // 3. send what may go up
    let may_send = |c: &Change| if c.blocks() { o.up } else { o.up || o.sync_up };
    let (send, keep): (Vec<Change>, Vec<Change>) = live.into_iter().partition(|c| may_send(c));
    let mut srv = srv;
    let mut kept: Vec<Change> = keep;
    if !send.is_empty() && !o.dry_run {
        let body: Vec<Value> = send.iter().map(Change::body).collect();
        let ans = client.contacts_put(&body).map_err(netmsg)?;
        let results: BTreeMap<String, Value> = ans["results"].as_array().into_iter().flatten().filter_map(|r| Some((r["email"].as_str()?.to_string(), r.clone()))).collect();
        for c in &send {
            match results.get(&c.email) {
                Some(r) if r["applied"] == json!(true) => {
                    if c.blocks() {
                        rep.blocked_up.push(c.email.clone())
                    } else if c.new {
                        rep.added_up.push(c.email.clone())
                    } else {
                        rep.changed_up.push(c.email.clone())
                    }
                }
                Some(r) if r["reason"].is_string() => rep.server_won.push(c.email.clone()),
                Some(r) => {
                    rep.warnings.push(format!("contact {} not sent: {}", c.email, r["error"].as_str().unwrap_or("refused")));
                    kept.push(c.clone());
                }
                None => kept.push(c.clone()),
            }
        }
        srv = ans["contacts"].as_array().into_iter().flatten().filter_map(|c| Some((norm(c["email"].as_str()?)?, c.clone()))).collect();
    } else if o.dry_run {
        for c in &send {
            if c.blocks() { rep.blocked_up.push(c.email.clone()) } else if c.new { rep.added_up.push(c.email.clone()) } else { rep.changed_up.push(c.email.clone()) }
        }
    }
    rep.server_won.sort();
    // taken out here but gone from the server anyway (dropped from guests.json): nothing left to do
    kept.retain(|c| c.to.is_some() || srv.contains_key(&c.email));
    rep.unsent = kept.iter().filter(|c| !c.blocks()).count();
    rep.unsent_removals = kept.iter().filter(|c| c.blocks()).count();
    rep.new_from_server = srv.keys().filter(|e| !st.base.contains_key(*e) && !mine.contains_key(*e)).count();

    // 4. the new file: the server's list with the changes that stay here on top
    let kept_by: BTreeMap<&str, &Change> = kept.iter().map(|c| (c.email.as_str(), c)).collect();
    let mut people: BTreeMap<String, Value> = BTreeMap::new();
    for (email, s) in &srv {
        let source = if s["from"] == "guests.json" { "guests.json" } else { "server" };
        match kept_by.get(email.as_str()) {
            Some(c) if c.to.is_none() => {} // taken out here; stays out until it is sent
            Some(c) => {
                people.insert(email.clone(), person(Some(s), mine.get(email), c.to.as_ref(), "edited"));
            }
            None => {
                people.insert(email.clone(), person(Some(s), mine.get(email), None, source));
            }
        }
    }
    for c in &kept {
        // added here, or edited here while the server stopped listing them: stays as a local entry
        if !srv.contains_key(&c.email) {
            if let Some(e) = &c.to {
                let mut p = person(None, mine.get(&c.email), Some(e), "local");
                p["email"] = json!(c.email);
                people.insert(c.email.clone(), p);
            }
        }
    }
    rep.total = people.len();
    if o.dry_run {
        return Ok(rep);
    }
    let bytes = render(&people, &bad_people);
    let f = file(content);
    let now = std::fs::read(&f).ok();
    // saved in an editor while the sync ran: keep that, the next sync takes it
    if now.as_deref().unwrap_or(&[]) != raw.as_slice() {
        rep.warnings.push(format!("{FILE} changed during the sync; left as it is, the next mini sync takes it"));
        return Ok(rep);
    }
    if !people.is_empty() || had_file {
        guard_folder(content)?;
    }
    if now.as_deref() != Some(bytes.as_slice()) && (had_file || !people.is_empty()) {
        server::util::atomic_write(&f, &bytes).map_err(|e| format!("cannot write {FILE}: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o600));
        }
        rep.written = true;
    }

    // 5. remember what the server has and what is still to send
    st.base = srv.iter().map(|(k, v)| (k.clone(), editable(v))).collect();
    st.pending = kept.iter().map(|c| (c.email.clone(), (c.to.clone(), c.ts))).collect();
    if had_file || !people.is_empty() {
        write_state(content, &client.base, &st)?;
    }
    Ok(rep)
}

/// Contact e-mail addresses that appear in files about to be uploaded: (address, path). guests.json is the
/// invite list and never reaches readers, so it does not count.
pub fn leaks(content: &Path, paths: &[String]) -> Vec<(String, String)> {
    let Ok(Some(mine)) = read_file(content) else { return vec![] };
    let emails: BTreeSet<&String> = mine.people.keys().collect();
    if emails.is_empty() {
        return vec![];
    }
    let text = |p: &str| [".json", ".jsonl", ".md", ".txt", ".html", ".csv", ".yaml", ".yml", ".geojson", ".gpx", ".svg"].iter().any(|x| p.to_lowercase().ends_with(x));
    let mut out = vec![];
    for p in paths.iter().filter(|p| p.as_str() != "guests.json" && text(p)) {
        let full = content.join(p);
        if std::fs::metadata(&full).map(|m| m.len() > 8 << 20).unwrap_or(true) {
            continue;
        }
        let Ok(b) = std::fs::read(&full) else { continue };
        let s = String::from_utf8_lossy(&b).to_lowercase();
        for e in &emails {
            if s.contains(e.as_str()) {
                out.push(((*e).clone(), p.clone()));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn person_keeps_own_fields_and_takes_server_ones() {
        let s = json!({"email": "anna@example.ch", "name": "Anna", "status": "active", "invitedBy": "owner", "firstSignIn": 1, "lastSignIn": 2, "lastSeen": 3, "updated": 2});
        let mine = json!({"email": "anna@example.ch", "name": "Anna", "phone": "x", "group": "family", "status": "active", "lastSeen": 0});
        let p = person(Some(&s), Some(&mine), None, "server");
        assert_eq!(p["phone"], "x");
        assert!(p["group"].is_null(), "the group is the server's");
        assert_eq!(p["lastSeen"], 3);
        assert_eq!(p["source"], "server");
        assert!(p.get("updated").is_none());
    }

    #[test]
    fn render_is_stable_and_sorted() {
        let mut m = BTreeMap::new();
        m.insert("b@example.ch".to_string(), json!({"email": "b@example.ch", "name": "B"}));
        m.insert("a@example.ch".to_string(), json!({"name": "A", "email": "a@example.ch"}));
        let a = render(&m, &[]);
        assert_eq!(a, render(&m.clone(), &[]));
        let s = String::from_utf8(a).unwrap();
        assert!(s.find("a@example.ch").unwrap() < s.find("b@example.ch").unwrap());
    }
}
