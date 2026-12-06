//! Contacts for `mini sync` (docs/api.md, "Contacts"): the readers kept in SQLite plus the addresses in
//! guests.json, for the owner's private list on the laptop (`private/contacts.json`).
//!
//! `GET api/sync/contacts` reads the list; `PUT api/sync/contacts` sends changes made on the laptop: add an
//! invited person, rename, set the group (`group`, "" for none), block (`status: "removed"`) or let in again
//! (`status: "active"`). A reader who signed up through a group invite link has that group. Every change carries
//! the time it was made; the newer of it and the server's last change to that person wins, except that a block
//! from the owner always holds.
use crate::api::{json, need};
use crate::auth::{allow_mode, clean_name, guests, norm_email};
use crate::invites::norm_group;
use crate::util::now_secs;
use crate::{err, Res, Q, S};
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::Json;
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub const MAX_CHANGES: usize = 1000;

/// Every contact, sorted by e-mail. Addresses only in guests.json (never signed in) come with `"from": "guests.json"`.
pub fn list(db: &rusqlite::Connection, guests: &[(String, String)]) -> Result<Vec<Value>, String> {
    let mut out: BTreeMap<String, Value> = BTreeMap::new();
    let mut st = db
        .prepare("SELECT email, name, status, invited_by, first_signin, last_signin, last_seen, created, updated, grp, lang, mail FROM readers")
        .map_err(|e| e.to_string())?;
    let rows = st
        .query_map([], |r| {
            Ok(json!({
                "email": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?, "status": r.get::<_, String>(2)?,
                "invitedBy": r.get::<_, String>(3)?, "firstSignIn": r.get::<_, Option<i64>>(4)?, "lastSignIn": r.get::<_, Option<i64>>(5)?,
                "lastSeen": r.get::<_, Option<i64>>(6)?, "created": r.get::<_, i64>(7)?, "updated": r.get::<_, i64>(8)?,
                "group": r.get::<_, Option<String>>(9)?.filter(|g| !g.is_empty()),
                "lang": r.get::<_, Option<String>>(10)?, "mail": r.get::<_, String>(11)?,
            }))
        })
        .map_err(|e| e.to_string())?;
    for r in rows {
        let r = r.map_err(|e| e.to_string())?;
        out.insert(r["email"].as_str().unwrap_or("").to_string(), r);
    }
    for (email, name) in guests {
        match out.get_mut(email) {
            // on the owner's invite list: invited by the owner, whoever signed in first
            Some(r) => r["invitedBy"] = json!("owner"),
            None => {
                out.insert(
                    email.clone(),
                    json!({"email": email, "name": name, "status": "active", "invitedBy": "owner", "firstSignIn": null, "lastSignIn": null,
                           "lastSeen": null, "created": null, "updated": 0, "group": null, "lang": null, "mail": "weekly", "from": "guests.json"}),
                );
            }
        }
    }
    Ok(out.into_values().collect())
}

/// GET api/sync/contacts (sync token)
pub async fn get(State(app): S, headers: HeaderMap, Query(q): Q) -> Res {
    need(&app.sync_token, &headers, &q)?;
    let g = guests(&app);
    let db = app.db.lock().unwrap();
    let contacts = list(&db, &g).map_err(|e| err(500, &e))?;
    Ok(json(json!({"allow": allow_mode(&app), "contacts": contacts, "now": now_secs()})))
}

/// One change from the laptop. Ok(None) = applied; Ok(Some(reason)) = not applied; Err = bad input.
fn apply(db: &rusqlite::Connection, c: &Value, now: i64) -> Result<(String, Option<&'static str>), String> {
    let email = norm_email(&c["email"]).ok_or("not a valid e-mail address")?;
    let name = c.get("name").filter(|v| v.is_string()).map(clean_name);
    // Some(None): take the group away; a group is the same kind of name as in an invite link
    let group: Option<Option<String>> = match c.get("group") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(g)) if g.trim().is_empty() => Some(None),
        Some(Value::String(g)) => Some(Some(norm_group(g).ok_or("group: 1-30 letters a-z, digits and -, e.g. family")?)),
        Some(_) => return Err("group must be a text".into()),
    };
    let status = match c["status"].as_str() {
        None | Some("pending") => None, // pending is the reader's own request; only the server sets it
        Some(s @ ("active" | "removed")) => Some(s),
        Some(_) => return Err("status must be active or removed".into()),
    };
    // the weekly teaser: language and on/off (docs/api.md, "Weekly teaser mail")
    let lang = match c.get("lang") {
        None | Some(Value::Null) => None,
        Some(v) => Some(crate::teaser::clean_lang(v).ok_or("lang must be a two-letter code such as de")?),
    };
    let mail = match c["mail"].as_str() {
        None => None,
        Some(m @ ("weekly" | "off")) => Some(m),
        Some(_) => return Err("mail must be weekly or off".into()),
    };
    // a change from the future counts as now (a laptop clock that runs ahead must not win every conflict)
    let when = c["updated"].as_i64().unwrap_or(now).clamp(1, now);
    let row: Option<(i64, i64)> = match db.query_row("SELECT id, updated FROM readers WHERE email = ?1", [&email], |r| Ok((r.get(0)?, r.get(1)?))) {
        Ok(r) => Some(r),
        Err(rusqlite::Error::QueryReturnedNoRows) => None,
        Err(e) => return Err(e.to_string()),
    };
    let e = |x: rusqlite::Error| x.to_string();
    match row {
        // a block from the owner always holds: a reader signing in again (which counts as a change) must
        // never undo it by being newer
        Some((_, upd)) if upd >= when && status != Some("removed") => return Ok((email, Some("changed on the server since"))),
        Some((id, upd)) => {
            let older = upd >= when; // an older rename, group or language next to a block is dropped
            let (name, group) = if older { (None, None) } else { (name, group) };
            if let Some(n) = name.as_ref().filter(|n| !n.is_empty()) {
                db.execute("UPDATE readers SET name = ?1 WHERE id = ?2", rusqlite::params![n, id]).map_err(e)?;
            }
            if let Some(g) = &group {
                db.execute("UPDATE readers SET grp = ?1 WHERE id = ?2", rusqlite::params![g, id]).map_err(e)?;
            }
            if !older {
                db.execute("UPDATE readers SET lang = COALESCE(?1, lang), mail = COALESCE(?2, mail) WHERE id = ?3", rusqlite::params![lang, mail, id]).map_err(e)?;
            }
            match status {
                Some("active") => {
                    db.execute("UPDATE readers SET status = 'active', approved = 1, invited_by = 'owner' WHERE id = ?1", [id]).map_err(e)?;
                }
                Some("removed") => {
                    db.execute("UPDATE readers SET status = 'removed', approved = 0 WHERE id = ?1", [id]).map_err(e)?;
                    db.execute("DELETE FROM sessions WHERE reader_id = ?1", [id]).map_err(e)?;
                    db.execute("UPDATE signin_codes SET used = 1 WHERE email = ?1", [&email]).map_err(e)?;
                }
                _ => {}
            }
            db.execute("UPDATE readers SET updated = MAX(updated, ?1) WHERE id = ?2", rusqlite::params![when, id]).map_err(e)?;
        }
        None => {
            // a new person from the owner: invited (may sign in), or blocked straight away
            let (st, approved) = if status == Some("removed") { ("removed", 0) } else { ("active", 1) };
            db.execute(
                "INSERT INTO readers(email, name, status, approved, invited_by, created, updated, grp, lang, mail) VALUES (?1, ?2, ?3, ?4, 'owner', ?5, ?6, ?7, ?8, COALESCE(?9, 'weekly'))",
                rusqlite::params![email, name.unwrap_or_default(), st, approved, now, when, group.flatten(), lang, mail],
            )
            .map_err(e)?;
        }
    }
    Ok((email, None))
}

/// PUT api/sync/contacts (sync token): {"changes": [{"email", "name"?, "group"?, "status"?: "active"|"removed", "lang"?, "mail"?: "weekly"|"off", "updated"}]}
pub async fn put(State(app): S, headers: HeaderMap, Query(q): Q, Json(b): Json<Value>) -> Res {
    need(&app.sync_token, &headers, &q)?;
    let changes = b["changes"].as_array().ok_or_else(|| err(400, "changes: a list is required"))?;
    if changes.len() > MAX_CHANGES {
        return Err(err(413, &format!("at most {MAX_CHANGES} changes per call")));
    }
    let g = guests(&app);
    let now = now_secs();
    let db = app.db.lock().unwrap();
    let mut results = vec![];
    for c in changes {
        results.push(match apply(&db, c, now) {
            Ok((email, None)) => json!({"email": email, "applied": true}),
            Ok((email, Some(why))) => json!({"email": email, "applied": false, "reason": why}),
            Err(why) => json!({"email": c["email"], "applied": false, "error": why}),
        });
    }
    let contacts = list(&db, &g).map_err(|e| err(500, &e))?;
    Ok(json(json!({"results": results, "contacts": contacts, "now": now})))
}
