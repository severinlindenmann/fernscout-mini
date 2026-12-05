//! The sync token in the macOS Keychain (login keychain, generic password; service `fernscout-mini`, account =
//! the server address). Uses Apple's `security` tool, so the item belongs to that tool and a rebuilt `mini` can
//! read it without an "allow access" dialog. The token goes in over stdin (`security -i`), never on a command line.
//!
//! `MINI_TOKEN` in the environment wins over the Keychain (CI, other systems). `MINI_KEYCHAIN_SERVICE` changes
//! the service name (tests use their own, so they never touch the real item).
use std::io::Write;
use std::process::{Command, Stdio};

pub fn service() -> String {
    std::env::var("MINI_KEYCHAIN_SERVICE").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "fernscout-mini".into())
}

/// Tokens are what the owner generated for MINI_SYNC_TOKEN: printable ASCII without spaces or quotes.
pub fn valid_token(t: &str) -> bool {
    !t.is_empty() && t.len() <= 512 && t.bytes().all(|b| (0x21..=0x7e).contains(&b) && b != b'"' && b != b'\'' && b != b'\\')
}

fn quoted(s: &str) -> Result<String, String> {
    if s.contains('"') || s.contains('\\') || s.contains('\n') {
        return Err("value contains quotes, backslashes or line breaks".into());
    }
    Ok(format!("\"{s}\""))
}

pub fn set(account: &str, token: &str) -> Result<(), String> {
    if !valid_token(token) {
        return Err("the token has spaces, quotes or other characters a sync token never has".into());
    }
    if !cfg!(target_os = "macos") {
        return Err("the Keychain needs macOS; on other systems set MINI_TOKEN instead".into());
    }
    let cmd = format!("add-generic-password -U -s {} -a {} -l {} -w {}\n", quoted(&service())?, quoted(account)?, quoted(&format!("fernscout-mini sync token ({account})"))?, quoted(token)?);
    let mut ch = Command::new("/usr/bin/security").arg("-i").stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(|e| format!("cannot run security: {e}"))?;
    ch.stdin.take().unwrap().write_all(cmd.as_bytes()).map_err(|e| e.to_string())?;
    let out = ch.wait_with_output().map_err(|e| e.to_string())?;
    let errs = String::from_utf8_lossy(&out.stderr);
    if !out.status.success() || !errs.trim().is_empty() {
        return Err(format!("Keychain refused the token: {}", errs.trim()));
    }
    // read it back, so a silent failure is never reported as success
    match get_keychain(account) {
        Some(t) if t == token => Ok(()),
        _ => Err("the token was not found in the Keychain after saving it".into()),
    }
}

fn get_keychain(account: &str) -> Option<String> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let out = Command::new("/usr/bin/security").args(["find-generic-password", "-s", &service(), "-a", account, "-w"]).stderr(Stdio::null()).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let t = String::from_utf8(out.stdout).ok()?.trim_end_matches(['\n', '\r']).to_string();
    (!t.is_empty()).then_some(t)
}

/// MINI_TOKEN, else the Keychain item for this server.
pub fn get(account: &str) -> Option<String> {
    if let Ok(t) = std::env::var("MINI_TOKEN") {
        if !t.is_empty() {
            return Some(t);
        }
    }
    get_keychain(account)
}

pub fn delete(account: &str) -> bool {
    cfg!(target_os = "macos")
        && Command::new("/usr/bin/security").args(["delete-generic-password", "-s", &service(), "-a", account]).stdout(Stdio::null()).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_rules() {
        assert!(valid_token("abc.DEF_123-~+/="));
        assert!(!valid_token(""));
        assert!(!valid_token("has space"));
        assert!(!valid_token("quote\"d"));
        assert!(!valid_token("line\nbreak"));
    }
}
