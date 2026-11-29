//! Where `mini` keeps its settings: the server address in `~/.config/fernscout-mini/config.json`
//! (`MINI_CONFIG_DIR` overrides the folder). The sync token is never written here; it lives in the Keychain.
use serde_json::{json, Value};
use std::path::PathBuf;

pub fn dir() -> PathBuf {
    if let Some(d) = std::env::var_os("MINI_CONFIG_DIR").filter(|v| !v.is_empty()) {
        return PathBuf::from(d);
    }
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
    home.join(".config").join("fernscout-mini")
}

fn file() -> PathBuf {
    dir().join("config.json")
}

fn read() -> Value {
    std::fs::read(file()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_else(|| json!({}))
}

/// The server the last `mini login` signed in to.
pub fn url() -> Option<String> {
    read()["url"].as_str().map(String::from)
}

pub fn set_url(url: &str) -> Result<(), String> {
    let mut v = read();
    v["url"] = json!(url);
    std::fs::create_dir_all(dir()).map_err(|e| format!("cannot create {}: {e}", dir().display()))?;
    let b = serde_json::to_vec_pretty(&v).unwrap();
    server::util::atomic_write(&file(), &b).map_err(|e| format!("cannot write {}: {e}", file().display()))
}

pub fn clear_url() {
    let mut v = read();
    if let Some(o) = v.as_object_mut() {
        o.remove("url");
        let _ = server::util::atomic_write(&file(), &serde_json::to_vec_pretty(&v).unwrap());
    }
}

/// `https://host/a/travel` -> `https://host/a/travel/`. Only http and https; no query or fragment; no
/// user:password in the address (the token is the only secret and it goes to the Keychain).
pub fn normalize_url(u: &str) -> Result<String, String> {
    let u = u.trim();
    let rest = u.strip_prefix("https://").or_else(|| u.strip_prefix("http://")).ok_or("the address must start with https:// (or http:// for a local server)")?;
    let host = rest.split('/').next().unwrap_or("");
    if host.is_empty() {
        return Err("the address has no host".into());
    }
    if host.contains('@') {
        return Err("leave the user name and password out of the address".into());
    }
    if u.contains('?') || u.contains('#') || u.chars().any(|c| c.is_whitespace()) {
        return Err("the address must not contain ?, # or spaces".into());
    }
    let mut s = u.to_string();
    if !s.ends_with('/') {
        s.push('/');
    }
    Ok(s)
}

/// http:// is only for this computer and the private network; say so for anything else.
pub fn is_plain_http_remote(u: &str) -> bool {
    let Some(rest) = u.strip_prefix("http://") else { return false };
    let host = rest.split('/').next().unwrap_or("").rsplit_once(':').map(|(h, _)| h).unwrap_or(rest.split('/').next().unwrap_or(""));
    !(host == "localhost" || host == "127.0.0.1" || host == "[::1]" || host.ends_with(".local") || host.ends_with(".internal"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes() {
        assert_eq!(normalize_url("https://publish.example.org/a/travel").unwrap(), "https://publish.example.org/a/travel/");
        assert_eq!(normalize_url(" http://127.0.0.1:8801/ ").unwrap(), "http://127.0.0.1:8801/");
        assert!(normalize_url("ftp://x").is_err());
        assert!(normalize_url("https://").is_err());
        assert!(normalize_url("https://u:p@host/").is_err());
        assert!(normalize_url("https://host/?t=abc").is_err());
    }

    #[test]
    fn plain_http() {
        assert!(!is_plain_http_remote("http://127.0.0.1:8801/"));
        assert!(!is_plain_http_remote("http://localhost/"));
        assert!(is_plain_http_remote("http://example.org/a/"));
        assert!(!is_plain_http_remote("https://example.org/a/"));
    }
}
