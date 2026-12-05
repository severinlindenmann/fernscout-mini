//! The server's sync API (docs/api.md, "Sync"), blocking, with the sync token.
use serde_json::Value;
use std::collections::BTreeMap;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

struct Counting<R> {
    inner: R,
    sent: Option<Arc<AtomicU64>>,
}

impl<R: Read> Read for Counting<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        if let Some(c) = &self.sent {
            c.fetch_add(n as u64, Ordering::Relaxed);
        }
        Ok(n)
    }
}

#[derive(Clone, Debug)]
pub struct RemoteFile {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug)]
pub enum NetError {
    /// no connection, timeout, connection dropped, 5xx, 429: worth trying again
    Retry(String),
    /// the token is wrong (401) or sync is off on the server (503 with its message)
    Auth(String),
    /// the server refused this one request (4xx): trying again will not help
    Refused(u16, String),
}

impl std::fmt::Display for NetError {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            NetError::Retry(m) => write!(f, "{m}"),
            NetError::Auth(m) => write!(f, "{m}"),
            NetError::Refused(c, m) => write!(f, "{c} {m}"),
        }
    }
}

#[derive(Clone)]
pub struct Client {
    pub base: String,
    token: String,
    agent: ureq::Agent,
}

/// Percent-encode each part of a content path (spaces, umlauts, `#`, `?` in file names).
pub fn encode_path(p: &str) -> String {
    p.split('/')
        .map(|seg| {
            seg.bytes()
                .map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn error_text(r: ureq::Response) -> String {
    let s = r.into_string().unwrap_or_default();
    serde_json::from_str::<Value>(&s).ok().and_then(|v| v["error"].as_str().map(String::from)).unwrap_or(s)
}

/// With redirects off, ureq hands a 3xx back as a normal answer: refuse it with the place it points to.
fn no_redirect(r: ureq::Response) -> Result<ureq::Response, NetError> {
    if (300..400).contains(&r.status()) {
        let to = r.header("location").unwrap_or("?").to_string();
        return Err(NetError::Auth(format!("the server redirects to {to}; run mini login with the final address")));
    }
    Ok(r)
}

fn map_err(e: ureq::Error) -> NetError {
    match e {
        ureq::Error::Status(401, _) => NetError::Auth("the server does not accept this sync token (401); run `mini login` again".into()),
        ureq::Error::Status(503, r) => {
            let t = error_text(r);
            if t.contains("token") {
                NetError::Auth("sync is turned off on this server (MINI_SYNC_TOKEN is not set)".into())
            } else {
                NetError::Retry(format!("server busy (503): {t}"))
            }
        }
        ureq::Error::Status(c, r) if c >= 500 || c == 429 || c == 408 => NetError::Retry(format!("server answered {c}: {}", error_text(r))),
        ureq::Error::Status(c, r) => NetError::Refused(c, error_text(r)),
        ureq::Error::Transport(t) => NetError::Retry(format!("network: {t}")),
    }
}

impl Client {
    pub fn new(base: &str, token: &str) -> Client {
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(10))
            .timeout_read(Duration::from_secs(120))
            .timeout_write(Duration::from_secs(120))
            // never follow a redirect: it could carry the token to another host or to plain http
            .redirects(0)
            .user_agent(concat!("fernscout-mini/", env!("CARGO_PKG_VERSION")))
            .build();
        Client { base: base.to_string(), token: token.to_string(), agent }
    }

    fn url(&self, rel: &str) -> String {
        format!("{}{}", self.base, rel)
    }

    fn auth(&self) -> String {
        format!("Bearer {}", self.token)
    }

    pub fn manifest(&self) -> Result<BTreeMap<String, RemoteFile>, NetError> {
        let r = self.agent.get(&self.url("api/sync/manifest")).set("Authorization", &self.auth()).call().map_err(map_err).and_then(no_redirect)?;
        let v: Value = r.into_json().map_err(|e| NetError::Retry(format!("bad manifest: {e}")))?;
        let files = v["files"].as_array().ok_or_else(|| NetError::Refused(200, "the manifest has no file list; is this a fernscout-mini server?".into()))?;
        Ok(files
            .iter()
            .filter(|f| f["path"].as_str().map(crate::local::safe_rel).unwrap_or(false))
            .filter_map(|f| Some(RemoteFile { path: f["path"].as_str()?.to_string(), size: f["size"].as_u64().unwrap_or(0), sha256: f["sha256"].as_str()?.to_string() }))
            .map(|f| (f.path.clone(), f))
            .collect())
    }

    /// PUT the file, streamed, with its sha256 so the server refuses a damaged upload (422).
    /// `sent` counts the bytes as they leave (for the progress bar); the caller resets it on a failed try.
    pub fn put(&self, rel: &str, file: &Path, size: u64, sha: &str, sent: Option<Arc<AtomicU64>>) -> Result<Value, NetError> {
        let f = std::fs::File::open(file).map_err(|e| NetError::Refused(0, format!("cannot open {rel}: {e}")))?;
        let f = Counting { inner: f, sent };
        let r = self
            .agent
            .put(&self.url(&format!("api/sync/file/{}", encode_path(rel))))
            .set("Authorization", &self.auth())
            .set("X-Sha256", sha)
            .set("Content-Length", &size.to_string())
            .set("Content-Type", "application/octet-stream")
            .send(f)
            .map_err(map_err)
            .and_then(no_redirect)?;
        r.into_json().map_err(|e| NetError::Retry(format!("bad answer: {e}")))
    }

    pub fn get(&self, rel: &str) -> Result<Vec<u8>, NetError> {
        let r = self.agent.get(&self.url(&format!("api/sync/file/{}", encode_path(rel)))).set("Authorization", &self.auth()).call().map_err(map_err).and_then(no_redirect)?;
        let mut b = vec![];
        r.into_reader().take(1 << 30).read_to_end(&mut b).map_err(|e| NetError::Retry(format!("download broke off: {e}")))?;
        Ok(b)
    }

    pub fn delete(&self, rel: &str) -> Result<(), NetError> {
        match self.agent.delete(&self.url(&format!("api/sync/file/{}", encode_path(rel)))).set("Authorization", &self.auth()).call() {
            Ok(r) => no_redirect(r).map(|_| ()),
            Err(ureq::Error::Status(404, _)) => Ok(()), // already gone counts as done
            Err(e) => Err(map_err(e)),
        }
    }

    /// GET api/sync/contacts: every reader and invited address (docs/api.md, "Contacts").
    pub fn contacts(&self) -> Result<Vec<Value>, NetError> {
        let r = self.agent.get(&self.url("api/sync/contacts")).set("Authorization", &self.auth()).call().map_err(map_err).and_then(no_redirect)?;
        let v: Value = r.into_json().map_err(|e| NetError::Retry(format!("bad contacts: {e}")))?;
        v["contacts"].as_array().cloned().ok_or_else(|| NetError::Refused(200, "the answer has no contacts list".into()))
    }

    /// PUT api/sync/contacts: {"changes": [...]} -> {"results", "contacts", "now"}
    pub fn contacts_put(&self, changes: &[Value]) -> Result<Value, NetError> {
        let r = self.agent.put(&self.url("api/sync/contacts")).set("Authorization", &self.auth()).send_json(serde_json::json!({"changes": changes})).map_err(map_err).and_then(no_redirect)?;
        r.into_json().map_err(|e| NetError::Retry(format!("bad answer: {e}")))
    }

    /// GET api/invites: every group invite link (docs/api.md, "Invite links").
    pub fn invites(&self) -> Result<Vec<Value>, NetError> {
        let r = self.agent.get(&self.url("api/invites")).set("Authorization", &self.auth()).call().map_err(map_err).and_then(no_redirect)?;
        let v: Value = r.into_json().map_err(|e| NetError::Retry(format!("bad answer: {e}")))?;
        v["links"].as_array().cloned().ok_or_else(|| NetError::Refused(200, "the answer has no links list".into()))
    }

    /// POST api/invites {group, code?}: a new link.
    pub fn invite_new(&self, group: &str, code: Option<&str>) -> Result<Value, NetError> {
        let mut b = serde_json::json!({"group": group});
        if let Some(c) = code {
            b["code"] = serde_json::json!(c);
        }
        let r = self.agent.post(&self.url("api/invites")).set("Authorization", &self.auth()).send_json(b).map_err(map_err).and_then(no_redirect)?;
        r.into_json().map_err(|e| NetError::Retry(format!("bad answer: {e}")))
    }

    /// DELETE api/invites/<code>: stop a link.
    pub fn invite_stop(&self, code: &str) -> Result<Value, NetError> {
        let r = self.agent.delete(&self.url(&format!("api/invites/{}", encode_path(code)))).set("Authorization", &self.auth()).call().map_err(map_err).and_then(no_redirect)?;
        r.into_json().map_err(|e| NetError::Retry(format!("bad answer: {e}")))
    }

    /// POST api/mail/send: the weekly teaser (docs/api.md, "Weekly teaser mail").
    pub fn mail_send(&self, body: &Value) -> Result<Value, NetError> {
        let r = self.agent.post(&self.url("api/mail/send")).set("Authorization", &self.auth()).send_json(body.clone()).map_err(map_err).and_then(no_redirect)?;
        r.into_json().map_err(|e| NetError::Retry(format!("bad answer: {e}")))
    }

    /// GET api/mail/status?week=
    pub fn mail_status(&self, week: &str) -> Result<Value, NetError> {
        let r = self.agent.get(&self.url(&format!("api/mail/status?week={}", encode_path(week)))).set("Authorization", &self.auth()).call().map_err(map_err).and_then(no_redirect)?;
        r.into_json().map_err(|e| NetError::Retry(format!("bad answer: {e}")))
    }

    /// POST api/mail/cancel
    pub fn mail_cancel(&self) -> Result<Value, NetError> {
        let r = self.agent.post(&self.url("api/mail/cancel")).set("Authorization", &self.auth()).call().map_err(map_err).and_then(no_redirect)?;
        r.into_json().map_err(|e| NetError::Retry(format!("bad answer: {e}")))
    }

    pub fn inbox(&self) -> Result<Value, NetError> {
        let r = self.agent.get(&self.url("api/sync/inbox")).set("Authorization", &self.auth()).call().map_err(map_err).and_then(no_redirect)?;
        r.into_json().map_err(|e| NetError::Retry(format!("bad inbox: {e}")))
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn encodes() {
        assert_eq!(super::encode_path("trips/a b/Ä#?.jpg"), "trips/a%20b/%C3%84%23%3F.jpg");
        assert_eq!(super::encode_path("config.json"), "config.json");
    }
}
