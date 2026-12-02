//! Group invite links (docs/api.md, "Invite links"): the owner makes a link per group, for example
//! `<site>/family/k7m2qx9p`. Opening it keeps the code in a cookie for a week and sends the visitor to the site;
//! signing in from there works even when `guest.allow` is "invited", and the reader is saved with that group
//! (`mini sync` shows it in private/contacts.json). A stopped link lets nobody new in; readers who signed up
//! through it keep their access and their group.
use crate::api::{json, need};
use crate::util::{now_secs, random_bytes};
use crate::{err, App, Res, Q, S};
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, Method, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS invite_links(code TEXT PRIMARY KEY, grp TEXT NOT NULL, created INTEGER NOT NULL, stopped INTEGER, signups INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS invite_links_grp ON invite_links(grp);
";

pub const COOKIE: &str = "mini_invite";
const COOKIE_DAYS: i64 = 7;
pub const MAX_LINKS: i64 = 200;
/// First path parts that belong to the server itself and can never be a group.
const RESERVED: [&str; 8] = ["api", "media", "health", "content", "private", "assets", "static", "index"];

/// A group name: 1-30 of a-z 0-9 and "-", starting with a letter or digit (it is the first part of a link).
pub fn norm_group(s: &str) -> Option<String> {
    let g = s.trim().to_lowercase();
    let ok = !g.is_empty() && g.len() <= 30 && g.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') && !g.starts_with('-');
    ok.then_some(g)
}

/// A group a link can use: a valid name that is not a path of the server or a file or folder of the web pages.
fn link_group(app: &App, s: &str) -> Result<String, crate::E> {
    let g = norm_group(s).ok_or_else(|| err(400, "group: 1-30 letters a-z, digits and -, e.g. family"))?;
    if RESERVED.contains(&g.as_str()) || app.web.join(&g).exists() {
        return Err(err(400, &format!("{g} is a path of the site itself; pick another group name")));
    }
    Ok(g)
}

/// A code as it may appear in a link (random ones have 10 characters).
fn norm_code(s: &str) -> Option<String> {
    let c = s.trim().to_lowercase();
    (c.len() >= 6 && c.len() <= 40 && c.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')).then_some(c)
}

/// 10 characters without look-alikes (no 0/o, 1/l/i): about 49 bits, enough that nobody guesses a link.
fn new_code() -> String {
    const A: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";
    random_bytes(10).iter().map(|b| A[*b as usize % A.len()] as char).collect()
}

/// The per-network count for wrong link codes (apart from the sign-in count).
pub fn guess_key(app: &App, h: &HeaderMap, ext: &axum::http::Extensions) -> String {
    format!("invite|{}", crate::auth::client_ip(app, h, ext))
}

/// The group of a link that still lets people in.
pub fn active_group(db: &rusqlite::Connection, code: &str) -> Option<String> {
    db.query_row("SELECT grp FROM invite_links WHERE code = ?1 AND stopped IS NULL", [code], |r| r.get(0)).ok()
}

/// The invite code a visitor carries: `invite` in the request body, else the cookie from opening the link.
pub fn code_from(h: &HeaderMap, body: &Value) -> Option<String> {
    if let Some(c) = body["invite"].as_str().and_then(norm_code) {
        return Some(c);
    }
    let c = h.get(header::COOKIE)?.to_str().ok()?;
    c.split(';').filter_map(|p| p.trim().strip_prefix("mini_invite=")).next().and_then(norm_code)
}

fn link_json(base: &str, code: &str, grp: &str, created: i64, stopped: Option<i64>, signups: i64) -> Value {
    json!({"group": grp, "code": code, "path": format!("{grp}/{code}"), "url": format!("{base}{grp}/{code}"), "created": created, "stopped": stopped, "signups": signups, "active": stopped.is_none()})
}

fn base(app: &App, h: &HeaderMap) -> String {
    let b = app.public_url.clone().unwrap_or_else(|| format!("http://{}/", h.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("localhost")));
    if b.ends_with('/') { b } else { format!("{b}/") }
}

/// GET api/invites (sync token): every link, newest first, stopped ones too.
pub async fn list(State(app): S, headers: HeaderMap, Query(q): Q) -> Res {
    need(&app.sync_token, &headers, &q)?;
    let b = base(&app, &headers);
    let db = app.db.lock().unwrap();
    let mut st = db.prepare("SELECT code, grp, created, stopped, signups FROM invite_links ORDER BY created DESC, grp").map_err(|e| err(500, &e.to_string()))?;
    let links: Vec<Value> = st
        .query_map([], |r| Ok(link_json(&b, &r.get::<_, String>(0)?, &r.get::<_, String>(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
        .map_err(|e| err(500, &e.to_string()))?
        .flatten()
        .collect();
    Ok(json(json!({"links": links})))
}

/// POST api/invites {group, code?} (sync token): a new link for the group (several per group are fine).
pub async fn create(State(app): S, headers: HeaderMap, Query(q): Q, Json(b): Json<Value>) -> Res {
    need(&app.sync_token, &headers, &q)?;
    let grp = link_group(&app, b["group"].as_str().unwrap_or(""))?;
    let code = match b["code"].as_str() {
        // an own code must be hard to guess too: a link is a key to the site
        Some(c) => norm_code(c).filter(|c| c.len() >= 8 && c.chars().any(|x| x.is_ascii_digit()) && c.chars().any(|x| x.is_ascii_lowercase())).ok_or_else(|| err(400, "code: 8-40 letters a-z, digits and -, with at least one letter and one digit"))?,
        None => new_code(),
    };
    let now = now_secs();
    let db = app.db.lock().unwrap();
    let n: i64 = db.query_row("SELECT COUNT(*) FROM invite_links", [], |r| r.get(0)).map_err(|e| err(500, &e.to_string()))?;
    if n >= MAX_LINKS {
        return Err(err(409, &format!("at most {MAX_LINKS} links; stop and delete old ones first")));
    }
    match db.execute("INSERT INTO invite_links(code, grp, created) VALUES (?1, ?2, ?3)", rusqlite::params![code, grp, now]) {
        Ok(_) => {}
        Err(rusqlite::Error::SqliteFailure(e, _)) if e.code == rusqlite::ErrorCode::ConstraintViolation => return Err(err(409, "that code is taken; pick another or leave it out")),
        Err(e) => return Err(err(500, &e.to_string())),
    }
    let mut r = json(link_json(&base(&app, &headers), &code, &grp, now, None, 0));
    *r.status_mut() = StatusCode::CREATED;
    Ok(r)
}

/// DELETE api/invites/<code> (sync token): stops the link. Readers who signed up through it keep access and group.
pub async fn stop(State(app): S, Path(code): Path<String>, headers: HeaderMap, Query(q): Q) -> Res {
    need(&app.sync_token, &headers, &q)?;
    // "family/k7m2qx9p" or the whole link work too
    let code = code.trim_end_matches('/').rsplit('/').next().and_then(norm_code).ok_or_else(|| err(400, "not an invite code"))?;
    let db = app.db.lock().unwrap();
    let n = db.execute("UPDATE invite_links SET stopped = COALESCE(stopped, ?1) WHERE code = ?2", rusqlite::params![now_secs(), code]).map_err(|e| err(500, &e.to_string()))?;
    if n == 0 {
        return Err(err(404, "no such link"));
    }
    let (grp, signups): (String, i64) = db.query_row("SELECT grp, signups FROM invite_links WHERE code = ?1", [&code], |r| Ok((r.get(0)?, r.get(1)?))).map_err(|e| err(500, &e.to_string()))?;
    Ok(json(json!({"code": code, "group": grp, "active": false, "signups": signups})))
}

/// Everything that is not an API route: `/<group>/<code>` of a link sets the invite cookie and goes to the
/// site; every other path is a file of the web pages.
pub async fn fallback(State(app): S, req: Request<Body>) -> Response {
    if req.method() == Method::GET || req.method() == Method::HEAD {
        let path = req.uri().path().to_string();
        let parts: Vec<&str> = path.trim_start_matches('/').trim_end_matches('/').split('/').collect();
        if parts.len() == 2 {
            if let (Some(g), Some(c)) = (norm_group(parts[0]), norm_code(parts[1])) {
                // wrong codes are counted per network (MINI_IP_PER_HOUR, a count of its own so a page elsewhere
                // cannot use up a visitor's sign-in tries); over the limit every path is just a web file
                let key = guess_key(&app, req.headers(), req.extensions());
                let open = crate::auth::ip_check(&app, &key).is_ok();
                let known: Option<(String, Option<i64>)> = if open {
                    let db = app.db.lock().unwrap();
                    db.query_row("SELECT grp, stopped FROM invite_links WHERE code = ?1", [&c], |r| Ok((r.get(0)?, r.get(1)?))).ok()
                } else {
                    None
                };
                if open && known.as_ref().map(|(grp, _)| *grp != g).unwrap_or(true) && !app.web.join(&g).exists() {
                    crate::auth::ip_hit(&app, &key);
                }
                if let Some((_, stopped)) = known.filter(|(grp, _)| *grp == g) {
                    // relative, so it works behind any path prefix (orch publish, Kiri ~id addresses)
                    // ?invite= too: inside the publish sandbox the page sends no cookies, it passes the code itself
                    let up = if path.ends_with('/') { "../../" } else { "../" };
                    let to = if stopped.is_none() { format!("{up}?invite={c}") } else { up.to_string() };
                    let mut r = (StatusCode::SEE_OTHER, [(header::LOCATION, to), (header::CACHE_CONTROL, "no-store".to_string())]).into_response();
                    let cookie = if stopped.is_none() {
                        crate::auth::cookie_named(&app, COOKIE, &c, COOKIE_DAYS * 86400)
                    } else {
                        // a stopped link: on to the site as a stranger (they can still ask for access)
                        crate::auth::cookie_named(&app, COOKIE, "", 0)
                    };
                    r.headers_mut().insert(header::SET_COOKIE, cookie.parse().unwrap());
                    return r;
                }
            }
        }
    }
    use tower::ServiceExt;
    let web = tower_http::services::ServeDir::new(&app.web).append_index_html_on_directories(true);
    match web.oneshot(req).await {
        Ok(r) => r.map(Body::new),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}
