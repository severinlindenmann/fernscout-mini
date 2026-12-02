//! `mini invite`: group invite links. A link like `<site>/family/k7m2qx9p` lets anyone who opens it sign in
//! (also when config.json says guest.allow "invited"); they are saved with the group, and `mini sync` shows it
//! in private/contacts.json. A stopped link lets nobody new in; who came in through it stays in.
use crate::remote::{Client, NetError};
use serde_json::Value;

fn msg(e: NetError) -> String {
    match e {
        NetError::Refused(404, m) if m.contains("no such link") => "no such link".into(),
        NetError::Refused(404, _) | NetError::Refused(405, _) => "this server is older and has no invite links yet".into(),
        NetError::Refused(_, m) => m,
        e => e.to_string(),
    }
}

fn when(ts: i64) -> String {
    // YYYY-MM-DD in UTC, without a date crate
    let days = ts.div_euclid(86400);
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}")
}

/// One line per link: group, signups, state, url.
pub fn lines(links: &[Value], de: bool) -> Vec<String> {
    if links.is_empty() {
        return vec![if de { "Noch keine Einladungslinks: mini invite new <gruppe>".into() } else { "No invite links yet: mini invite new <group>".into() }];
    }
    let w = links.iter().filter_map(|l| l["group"].as_str()).map(|g| g.chars().count()).max().unwrap_or(5).max(5);
    links
        .iter()
        .map(|l| {
            let g = l["group"].as_str().unwrap_or("?");
            let n = l["signups"].as_i64().unwrap_or(0);
            let state = match l["stopped"].as_i64() {
                None => if de { "aktiv".to_string() } else { "active".to_string() },
                Some(t) => if de { format!("gestoppt {}", when(t)) } else { format!("stopped {}", when(t)) },
            };
            let who = if de { format!("{n} angemeldet") } else { format!("{n} signed up") };
            format!("{g:<w$}  {who:<14}  {state:<18}  {}", l["url"].as_str().unwrap_or(""))
        })
        .collect()
}

pub fn new(c: &Client, group: &str, code: Option<&str>, de: bool) -> Result<Vec<String>, String> {
    let l = c.invite_new(group, code).map_err(msg)?;
    let url = l["url"].as_str().unwrap_or("").to_string();
    let g = l["group"].as_str().unwrap_or(group);
    Ok(if de {
        vec![format!("Neuer Einladungslink für {g}:"), format!("  {url}"), "Wer ihn öffnet, kann sich anmelden und landet in dieser Gruppe (mini sync zeigt sie in private/contacts.json).".into(), format!("Stoppen: mini invite stop {g}/{}", l["code"].as_str().unwrap_or(""))]
    } else {
        vec![format!("New invite link for {g}:"), format!("  {url}"), "Whoever opens it can sign in and is saved in this group (mini sync shows it in private/contacts.json).".into(), format!("Stop it: mini invite stop {g}/{}", l["code"].as_str().unwrap_or(""))]
    })
}

pub fn list(c: &Client, de: bool) -> Result<Vec<String>, String> {
    Ok(lines(&c.invites().map_err(msg)?, de))
}

/// `which`: the code, group/code or the whole link. A bare group stops every active link of that group.
pub fn stop(c: &Client, which: &str, de: bool) -> Result<Vec<String>, String> {
    let which = which.trim().trim_end_matches('/');
    let codes: Vec<String> = if which.contains('/') {
        vec![which.rsplit('/').next().unwrap_or("").to_string()]
    } else {
        let links = c.invites().map_err(msg)?;
        let by_group: Vec<String> = links.iter().filter(|l| l["group"].as_str() == Some(&which.to_lowercase()) && l["active"] == true).filter_map(|l| l["code"].as_str().map(String::from)).collect();
        if by_group.is_empty() { vec![which.to_string()] } else { by_group }
    };
    let mut out = vec![];
    for code in codes {
        let r = c.invite_stop(&code).map_err(msg)?;
        let (g, n) = (r["group"].as_str().unwrap_or("?"), r["signups"].as_i64().unwrap_or(0));
        out.push(if de { format!("Gestoppt: {g}/{code} ({n} über diesen Link angemeldet; sie bleiben drin)") } else { format!("Stopped: {g}/{code} ({n} signed up through it; they stay in)") });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn dates_and_lines() {
        assert_eq!(when(0), "1970-01-01");
        assert_eq!(when(1_796_212_800), "2026-12-02");
        let l = lines(&[json!({"group": "family", "signups": 2, "stopped": null, "url": "https://x.ch/family/abc"}), json!({"group": "altyca", "signups": 0, "stopped": 1_796_212_800, "url": "https://x.ch/altyca/def"})], false);
        assert!(l[0].starts_with("family  2 signed up") && l[0].contains("active") && l[0].ends_with("https://x.ch/family/abc"), "{l:?}");
        assert!(l[1].contains("stopped 2026-12-02"), "{l:?}");
    }
}
