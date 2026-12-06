//! Print files for the photobook (PER-89): the owner's Mac uploads a book's PDFs under a random id, the printer
//! (Gelato) downloads them from a public link, and the link dies 24 hours after the upload. Kept in
//! DATA_DIR/print/<id>/, never in content/, so a print file is never synced, listed or served as media.
//!
//! PUT /api/print/{id}/{file}  sync token; body = the PDF (must start with %PDF-)
//! GET /print/{id}/{file}      public, no sign-in, until it expires; 404 afterwards
//! DELETE /api/print/{id}      sync token; removes the files at once
use crate::api::{json, need};
use crate::util::{self, now_secs};
use crate::{err, Res, E, S};
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, Request};
use axum::response::IntoResponse;
use http_body_util::BodyExt;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use tokio::io::AsyncWriteExt;
use tower::ServiceExt;
use tower_http::services::ServeFile;

/// How long a print link works after its first file arrived.
pub const LIFETIME_SECS: i64 = 24 * 3600;
/// A whole book is a few hundred MB (3.5 MB a page, two copies of the interior).
const MAX_BYTES: u64 = 1024 * 1024 * 1024;

/// The id is the secret part of the link: at least 22 characters of [A-Za-z0-9_-] (128 bits as base64url).
fn id_ok(id: &str) -> bool {
    (22..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn file_ok(f: &str) -> bool {
    f.len() <= 48 && f.ends_with(".pdf") && f.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'.') && !f.starts_with('.')
}

fn dir_of(app: &crate::App, id: &str) -> std::path::PathBuf {
    app.data.join("print").join(id)
}

fn expires_at(dir: &std::path::Path) -> Option<i64> {
    std::fs::read_to_string(dir.join(".expires")).ok()?.trim().parse().ok()
}

/// Remove every print folder whose time is up (cheap: a handful of folders at most).
fn sweep(app: &crate::App) {
    let Ok(rd) = std::fs::read_dir(app.data.join("print")) else { return };
    let now = now_secs();
    for e in rd.flatten() {
        if expires_at(&e.path()).map(|t| t <= now).unwrap_or(true) {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

pub async fn put(State(app): S, Path((id, file)): Path<(String, String)>, headers: HeaderMap, Query(q): Query<HashMap<String, String>>, body: Body) -> Res {
    need(&app.sync_token, &headers, &q)?;
    if !id_ok(&id) || !file_ok(&file) {
        return Err(err(400, "bad print id or file name"));
    }
    if headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok()).map(|n| n > MAX_BYTES).unwrap_or(false) {
        return Err(err(413, "file over 1 GB"));
    }
    sweep(&app);
    let dir = dir_of(&app, &id);
    tokio::fs::create_dir_all(&dir).await.map_err(|e| err(500, &format!("mkdir: {e}")))?;
    // The clock starts with the first file of an id; later files of the same book do not extend it.
    let expires = match expires_at(&dir) {
        Some(t) => t,
        None => {
            let t = now_secs() + LIFETIME_SECS;
            util::atomic_write(&dir.join(".expires"), t.to_string().as_bytes()).map_err(|e| err(500, &format!("write: {e}")))?;
            t
        }
    };
    let tmp = util::tmp_path(&dir);
    let mut f = tokio::fs::File::create(&tmp).await.map_err(|e| err(500, &format!("create: {e}")))?;
    let mut hasher = Sha256::new();
    let mut size = 0u64;
    let mut head: Vec<u8> = vec![];
    let mut fail: Option<E> = None;
    let mut body = body;
    while let Some(fr) = body.frame().await {
        let Ok(fr) = fr else {
            fail = Some(err(400, "upload interrupted"));
            break;
        };
        if let Ok(d) = fr.into_data() {
            size += d.len() as u64;
            if size > MAX_BYTES {
                fail = Some(err(413, "file over 1 GB"));
                break;
            }
            if head.len() < 5 {
                head.extend_from_slice(&d[..d.len().min(5 - head.len())]);
            }
            hasher.update(&d);
            if let Err(e) = f.write_all(&d).await {
                fail = Some(err(500, &format!("write: {e}")));
                break;
            }
        }
    }
    let _ = f.flush().await;
    drop(f);
    if fail.is_none() && head != b"%PDF-" {
        fail = Some(err(415, "not a PDF"));
    }
    let sha = hex::encode(hasher.finalize());
    if fail.is_none() {
        if let Some(want) = headers.get("x-sha256").and_then(|v| v.to_str().ok()) {
            if !want.eq_ignore_ascii_case(&sha) {
                fail = Some(err(422, "sha256 mismatch"));
            }
        }
    }
    if let Some(e) = fail {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e);
    }
    tokio::fs::rename(&tmp, dir.join(&file)).await.map_err(|e| err(500, &format!("rename: {e}")))?;
    Ok(json(json!({"path": format!("print/{id}/{file}"), "size": size, "sha256": sha, "expires": expires})))
}

pub async fn get(State(app): S, Path((id, file)): Path<(String, String)>, req: Request<Body>) -> Res {
    let gone = || err(404, "no such print file (or its time is up)");
    if !id_ok(&id) || !file_ok(&file) {
        return Err(gone());
    }
    let dir = dir_of(&app, &id);
    match expires_at(&dir) {
        Some(t) if t > now_secs() => {}
        _ => {
            sweep(&app);
            return Err(gone());
        }
    }
    let path = dir.join(&file);
    if !path.is_file() {
        return Err(gone());
    }
    // Streamed from disk with HTTP Range, the way media originals are served; never held in memory.
    let mut res = ServeFile::new(path).oneshot(req).await.map_err(|_| err(500, "serve"))?.into_response();
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/pdf"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert("x-robots-tag", HeaderValue::from_static("noindex, nofollow"));
    Ok(res)
}

pub async fn delete(State(app): S, Path(id): Path<String>, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> Res {
    need(&app.sync_token, &headers, &q)?;
    if !id_ok(&id) {
        return Err(err(400, "bad print id"));
    }
    let existed = dir_of(&app, &id).is_dir();
    let _ = tokio::fs::remove_dir_all(dir_of(&app, &id)).await;
    Ok(json(json!({"deleted": existed})))
}
