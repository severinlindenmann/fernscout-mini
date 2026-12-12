//! The content folder on the laptop: which files take part in a sync, and their sha256 (cached in
//! `.mini/hashes.json` by size + mtime, so a second sync reads no photo again).
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// Folders and files the server accepts (docs/api.md, "Sync").
pub const ROOTS: [&str; 5] = ["trips", "gps", "weather", "figures", "plan"];
pub const TOP_FILES: [&str; 3] = ["config.json", "guests.json", "plan.json"];

#[derive(Clone, Debug)]
pub struct LocalFile {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Default, Debug)]
pub struct Scan {
    pub files: BTreeMap<String, LocalFile>,
    /// trips left out on purpose (`"visibility": "private"` or `"sync": false` in trip.json)
    pub private_trips: Vec<String>,
    /// files the server would refuse because of their name (`\`, `:`)
    pub bad_names: Vec<String>,
}

pub fn mini_dir(content: &Path) -> PathBuf {
    content.join(".mini")
}

/// A content folder has config.json or trips/ (guards against `mini sync` in the wrong folder, which would
/// otherwise offer to delete everything on the server).
pub fn looks_like_content(dir: &Path) -> bool {
    dir.join("config.json").is_file() || dir.join("trips").is_dir()
}

fn name_ok(n: &str) -> bool {
    !n.is_empty() && !n.starts_with('.') && !n.contains(['\\', ':', '\0'])
}

/// A trip the owner keeps off the site: trip.json says `"visibility": "private"` or `"sync": false`.
pub fn trip_is_private(trip_dir: &Path) -> bool {
    let v: Value = std::fs::read(trip_dir.join("trip.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    v["visibility"].as_str() == Some("private") || v["sync"] == json!(false)
}

/// A path the sync API may touch (the server's own rules: no `..`, no hidden parts, only the sync folders).
/// Paths from the server's manifest go through this, so a broken or hostile server cannot name other files.
pub fn safe_rel(p: &str) -> bool {
    server::util::safe_parts(p).map(|v| server::util::sync_allowed(&v)).unwrap_or(false)
}

/// Where a file from the server may be written: a safe path whose folder, after links are resolved, is still
/// inside the content folder (a symlinked gps/ pointing elsewhere is refused).
pub fn safe_target(content: &Path, rel: &str) -> Result<PathBuf, String> {
    if !safe_rel(rel) {
        return Err(format!("refused path from the server: {rel}"));
    }
    let full = content.join(rel);
    let parent = full.parent().ok_or("no parent")?;
    std::fs::create_dir_all(parent).map_err(|e| format!("cannot create the folder for {rel}: {e}"))?;
    let (root, dir) = (content.canonicalize().map_err(|e| e.to_string())?, parent.canonicalize().map_err(|e| e.to_string())?);
    if !dir.starts_with(&root) || std::fs::symlink_metadata(&full).map(|m| m.file_type().is_symlink()).unwrap_or(false) {
        return Err(format!("refused: {rel} would be written outside the content folder"));
    }
    Ok(full)
}

pub fn sha_file(p: &Path) -> std::io::Result<String> {
    let mut f = std::fs::File::open(p)?;
    let mut h = Sha256::new();
    std::io::copy(&mut f, &mut h)?;
    Ok(hex::encode(h.finalize()))
}

fn mtime_ns(m: &std::fs::Metadata) -> u64 {
    m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_nanos() as u64).unwrap_or(0)
}

/// path -> (size, mtime ns, sha256)
pub struct HashCache {
    file: PathBuf,
    map: BTreeMap<String, (u64, u64, String)>,
    dirty: bool,
}

impl HashCache {
    pub fn load(content: &Path) -> HashCache {
        let file = mini_dir(content).join("hashes.json");
        let mut map = BTreeMap::new();
        if let Some(Value::Object(o)) = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()) {
            for (k, v) in o {
                if let (Some(s), Some(m), Some(h)) = (v[0].as_u64(), v[1].as_u64(), v[2].as_str()) {
                    map.insert(k, (s, m, h.to_string()));
                }
            }
        }
        HashCache { file, map, dirty: false }
    }

    /// `--rehash`: trust nothing, read every file (the old cache is replaced on save)
    pub fn empty(content: &Path) -> HashCache {
        HashCache { file: mini_dir(content).join("hashes.json"), map: BTreeMap::new(), dirty: true }
    }

    pub fn sha(&mut self, rel: &str, full: &Path, m: &std::fs::Metadata) -> std::io::Result<String> {
        let (size, mt) = (m.len(), mtime_ns(m));
        if let Some((s, t, h)) = self.map.get(rel) {
            if *s == size && *t == mt {
                return Ok(h.clone());
            }
        }
        let h = sha_file(full)?;
        self.map.insert(rel.to_string(), (size, mt, h.clone()));
        self.dirty = true;
        Ok(h)
    }

    /// After `mini sync` wrote a file itself (a pulled GPS log): remember its hash without reading it again.
    pub fn note(&mut self, rel: &str, full: &Path, sha: &str) {
        if let Ok(m) = std::fs::metadata(full) {
            self.map.insert(rel.to_string(), (m.len(), mtime_ns(&m), sha.to_string()));
            self.dirty = true;
        }
    }

    pub fn retain(&mut self, keep: &BTreeMap<String, LocalFile>) {
        let n = self.map.len();
        self.map.retain(|k, _| keep.contains_key(k));
        self.dirty |= n != self.map.len();
    }

    pub fn save(&mut self) {
        if !self.dirty {
            return;
        }
        let o: serde_json::Map<String, Value> = self.map.iter().map(|(k, (s, m, h))| (k.clone(), json!([s, m, h]))).collect();
        if let Some(d) = self.file.parent() {
            let _ = std::fs::create_dir_all(d);
        }
        if server::util::atomic_write(&self.file, &serde_json::to_vec(&Value::Object(o)).unwrap()).is_ok() {
            self.dirty = false;
        }
    }
}

fn walk(root: &Path, dir: &Path, rel: &str, cache: &mut HashCache, scan: &mut Scan) -> Result<(), String> {
    // A folder that cannot be read must stop the sync: taken as empty, its files would be deleted on the server.
    let rd = match std::fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("cannot read the folder {rel}: {e}")),
    };
    // every folder walked, the sync roots included, must really be inside the content folder (trips/ itself
    // could be a link to somewhere else)
    let real = std::fs::canonicalize(dir).map_err(|e| format!("cannot read the folder {rel}: {e}"))?;
    if !real.starts_with(root) || std::fs::symlink_metadata(dir).map(|m| m.file_type().is_symlink()).unwrap_or(false) {
        return Err(format!("{rel} is a link to a folder; copy the folder in instead"));
    }
    let mut entries = vec![];
    for e in rd {
        entries.push(e.map_err(|er| format!("cannot read the folder {rel}: {er}"))?);
    }
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue; // .DS_Store, temp files, .mini
        }
        let rp = format!("{rel}/{name}");
        if !name_ok(&name) || e.file_name().to_str().is_none() {
            scan.bad_names.push(rp);
            continue;
        }
        // symlinks: a linked file is sent as the file it points to; a linked folder stops the sync (it could
        // loop or reach far outside the folder, and leaving it out would delete its files on the server)
        let m = std::fs::metadata(e.path()).map_err(|er| format!("cannot read {rp}: {er}"))?;
        let link = e.file_type().map(|t| t.is_symlink()).unwrap_or(false);
        if link && m.is_dir() {
            return Err(format!("{rp} is a link to a folder; copy the folder in instead"));
        }
        // a linked file is only sent when it points inside the content folder: a link to ~/.ssh/… must never
        // end up on the site (left out, its server copy would be deleted, so the sync stops instead)
        if m.is_file() && !std::fs::canonicalize(e.path()).map(|t| t.starts_with(root)).unwrap_or(false) {
            return Err(format!("{rp} is a link to a file outside the content folder; copy the file in instead"));
        }
        if m.is_dir() {
            if rel == "trips" && trip_is_private(&e.path()) {
                scan.private_trips.push(name);
                continue;
            }
            walk(root, &e.path(), &rp, cache, scan)?;
        } else if m.is_file() {
            let sha = cache.sha(&rp, &e.path(), &m).map_err(|er| format!("cannot read {rp}: {er}"))?;
            scan.files.insert(rp.clone(), LocalFile { path: rp, size: m.len(), sha256: sha });
        }
    }
    Ok(())
}

pub fn scan(content: &Path, cache: &mut HashCache) -> Result<Scan, String> {
    let mut s = Scan::default();
    let root = content.canonicalize().map_err(|e| format!("{}: {e}", content.display()))?;
    for r in ROOTS {
        walk(&root, &content.join(r), r, cache, &mut s)?;
    }
    for f in TOP_FILES {
        let p = content.join(f);
        if p.exists() && !std::fs::canonicalize(&p).map(|t| t.starts_with(&root)).unwrap_or(false) {
            return Err(format!("{f} is a link to a file outside the content folder; copy the file in instead"));
        }
        let m = match std::fs::metadata(&p) {
            Ok(m) => Some(m),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(format!("cannot read {f}: {e}")),
        };
        if let Some(m) = m {
            if m.is_file() {
                let sha = cache.sha(f, &p, &m).map_err(|e| format!("cannot read {f}: {e}"))?;
                s.files.insert(f.to_string(), LocalFile { path: f.into(), size: m.len(), sha256: sha });
            }
        }
    }
    cache.retain(&s.files);
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mini-local-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn server_paths_are_checked() {
        assert!(safe_rel("gps/2026-11.jsonl") && safe_rel("config.json") && safe_rel("trips/a/media/d/p.jpg"));
        for bad in ["gps/../../x", "../x", "/etc/passwd", "gps//x", "gps/.hidden", "secrets.txt", "gps", "trips/a\\b", "c:x"] {
            assert!(!safe_rel(bad), "{bad}");
        }
        let d = tmp("target");
        let outside = tmp("outside");
        std::os::unix::fs::symlink(&outside, d.join("gps")).unwrap();
        assert!(safe_target(&d, "gps/2026-11.jsonl").is_err(), "symlinked folder");
        assert!(safe_target(&d, "weather/now.json").is_ok());
        let _ = std::fs::remove_dir_all(&d);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn links_outside_the_folder_stop_the_scan() {
        let d = tmp("links");
        let outside = tmp("links-outside");
        std::fs::write(outside.join("id_rsa"), "secret").unwrap();
        std::fs::create_dir_all(d.join("trips/a/media/x")).unwrap();
        std::fs::write(d.join("trips/a/media/x/p.jpg"), "jpg").unwrap();
        std::os::unix::fs::symlink(d.join("trips/a/media/x/p.jpg"), d.join("trips/a/media/x/same.jpg")).unwrap();
        let s = scan(&d, &mut HashCache::empty(&d)).unwrap();
        assert!(s.files.contains_key("trips/a/media/x/same.jpg"), "a link inside the folder is fine");
        std::os::unix::fs::symlink(outside.join("id_rsa"), d.join("trips/a/media/x/k.jpg")).unwrap();
        assert!(scan(&d, &mut HashCache::empty(&d)).unwrap_err().contains("outside the content folder"));
        std::fs::remove_file(d.join("trips/a/media/x/k.jpg")).unwrap();
        // a sync root that is itself a link
        std::os::unix::fs::symlink(&outside, d.join("figures")).unwrap();
        assert!(scan(&d, &mut HashCache::empty(&d)).unwrap_err().contains("figures is a link"));
        std::fs::remove_file(d.join("figures")).unwrap();
        std::os::unix::fs::symlink(outside.join("id_rsa"), d.join("config.json")).unwrap();
        assert!(scan(&d, &mut HashCache::empty(&d)).unwrap_err().contains("outside the content folder"));
        let _ = std::fs::remove_dir_all(&d);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn scans_allowed_files_only() {
        let d = tmp("scan");
        std::fs::write(d.join("config.json"), "{}").unwrap();
        std::fs::create_dir_all(d.join("trips/a/entries")).unwrap();
        std::fs::write(d.join("trips/a/trip.json"), "{}").unwrap();
        std::fs::write(d.join("trips/a/entries/x.json"), "{}").unwrap();
        std::fs::write(d.join("trips/a/.DS_Store"), "x").unwrap();
        std::fs::write(d.join("trips/a/bad:name.jpg"), "x").unwrap();
        std::fs::create_dir_all(d.join("trips/secret")).unwrap();
        std::fs::write(d.join("trips/secret/trip.json"), r#"{"visibility":"private"}"#).unwrap();
        std::fs::create_dir_all(d.join("postcards")).unwrap();
        std::fs::write(d.join("postcards/p.json"), "{}").unwrap();
        // the owner's contacts are never part of a sync
        std::fs::create_dir_all(d.join("private")).unwrap();
        std::fs::write(d.join("private/contacts.json"), r#"{"contacts": []}"#).unwrap();
        assert!(!safe_rel("private/contacts.json"), "the server's rules refuse it too");
        // the plan of the next big trip syncs like config.json (PER-8)
        std::fs::write(d.join("plan.json"), r#"{"stops": []}"#).unwrap();
        let mut c = HashCache::load(&d);
        let s = scan(&d, &mut c).unwrap();
        let paths: Vec<&str> = s.files.keys().map(|k| k.as_str()).collect();
        assert_eq!(paths, ["config.json", "plan.json", "trips/a/entries/x.json", "trips/a/trip.json"]);
        assert_eq!(s.private_trips, ["secret"]);
        assert_eq!(s.bad_names, ["trips/a/bad:name.jpg"]);
        assert_eq!(s.files["config.json"].sha256, server::util::sha_hex(b"{}"));
        c.save();
        // the cache is used the second time (same size + mtime) and still right
        let mut c2 = HashCache::load(&d);
        assert_eq!(c2.map.len(), 4);
        let s2 = scan(&d, &mut c2).unwrap();
        assert!(!c2.dirty);
        assert_eq!(s2.files["config.json"].sha256, s.files["config.json"].sha256);
        let _ = std::fs::remove_dir_all(&d);
    }
}
