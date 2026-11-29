//! `mini mail`: the weekly teaser on the laptop (skill `mini-mail`, docs/api.md "Weekly teaser mail").
//!
//! A draft is a folder in the content folder, `mail/<ISO week>/`:
//!
//! ```text
//! mail.json      week, trip, the day the button opens, photo, map, dates, status
//! de.md en.md …  subject, header, button, caption, stats, signature, then "---" and the two sentences
//! map.png        the week's route with a pin (600×280, drawn at 2×)
//! sent.jsonl     who got it, when, in which language (written by `mini mail status` / `send`)
//! ```
//!
//! `mail/` is never uploaded by `mini sync`; `mini mail send` hands the draft to the server, which sends it.
use crate::remote::Client;
use serde_json::{json, Value};
use server::teaser::{self, parse_text, Ctx};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub fn root(content: &Path) -> PathBuf {
    content.join("mail")
}

/// The newest draft folder (by week name).
pub fn newest_week(content: &Path) -> Option<String> {
    let mut v: Vec<String> = std::fs::read_dir(root(content)).ok()?.flatten().filter(|e| e.path().join("mail.json").is_file()).filter_map(|e| e.file_name().into_string().ok()).filter(|w| teaser::valid_week(w)).collect();
    v.sort();
    v.pop()
}

pub struct Draft {
    pub dir: PathBuf,
    pub week: String,
    pub mail: Value,
    /// language -> the .md text
    pub texts: BTreeMap<String, String>,
}

pub fn load(content: &Path, week: &str) -> Result<Draft, String> {
    if !teaser::valid_week(week) {
        return Err(format!("{week} is not a week like 2025-W36"));
    }
    let dir = root(content).join(week);
    let mail: Value = serde_json::from_slice(&std::fs::read(dir.join("mail.json")).map_err(|_| format!("no draft mail/{week}/mail.json (the mini-mail skill or `mini mail draft` writes it)"))?).map_err(|e| format!("mail/{week}/mail.json: {e}"))?;
    let mut texts = BTreeMap::new();
    for e in std::fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
        let n = e.file_name().to_string_lossy().to_string();
        if let Some(l) = n.strip_suffix(".md") {
            if teaser::clean_lang(&json!(l)).as_deref() == Some(l) {
                texts.insert(l.to_string(), std::fs::read_to_string(e.path()).map_err(|e| format!("{n}: {e}"))?);
            }
        }
    }
    if texts.is_empty() {
        return Err(format!("mail/{week} has no <lang>.md text"));
    }
    Ok(Draft { dir, week: week.to_string(), mail, texts })
}

fn b64(b: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(b)
}

/// The body of POST api/mail/send.
pub fn send_body(d: &Draft, test: bool, to: &[String], only: Option<&[String]>, langs: &BTreeMap<String, String>) -> Result<Value, String> {
    let map = d.mail["map"].as_str().unwrap_or("map.png");
    let map = std::fs::read(d.dir.join(map)).ok().map(|b| b64(&b));
    let mut b = json!({"week": d.week, "mail": d.mail, "texts": d.texts, "map": map, "test": test});
    if test {
        b["to"] = json!(to);
    }
    if let Some(o) = only {
        b["only"] = json!(o);
    }
    if !langs.is_empty() {
        b["langs"] = json!(langs);
    }
    Ok(b)
}

// ---------- who gets it (from private/contacts.json) ----------

#[derive(Clone, Debug)]
pub struct Person {
    pub email: String,
    pub name: String,
    /// the language they asked for ("" = not known)
    pub want: String,
    /// the language they get with this draft
    pub lang: String,
    pub mail: String,
    pub status: String,
    pub last_seen: Option<i64>,
}

impl Person {
    pub fn gets_it(&self) -> bool {
        self.status == "active" && self.mail != "off"
    }
}

pub fn people(content: &Path, langs: &[String]) -> Vec<Person> {
    let v: Value = std::fs::read(crate::contacts::file(content)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    let list = v["contacts"].as_array().cloned().or_else(|| v.as_array().cloned()).unwrap_or_default();
    let mut out: Vec<Person> = list
        .iter()
        .filter_map(|p| {
            let email = server::auth::norm_email(&p["email"])?;
            let want = p["lang"].as_str().unwrap_or("").to_string();
            Some(Person {
                lang: teaser::pick_lang((!want.is_empty()).then_some(want.as_str()), langs).unwrap_or_default(),
                email,
                name: p["name"].as_str().unwrap_or("").to_string(),
                want,
                mail: p["mail"].as_str().unwrap_or("weekly").to_string(),
                status: p["status"].as_str().unwrap_or("active").to_string(),
                last_seen: p["lastSeen"].as_i64(),
            })
        })
        .filter(|p| p.status != "pending")
        .collect();
    out.sort_by(|a, b| (a.lang.as_str(), a.name.to_lowercase()).cmp(&(b.lang.as_str(), b.name.to_lowercase())));
    out
}

// ---------- the send log ----------

/// Writes `mail/<week>/sent.jsonl` from the server's log (one line per person). Returns the line count.
pub fn write_sent(d: &Draft, status: &Value) -> Result<usize, String> {
    let log = status["log"].as_array().cloned().unwrap_or_default();
    if log.is_empty() {
        return Ok(0);
    }
    let mut s = String::new();
    for l in &log {
        s += &json!({"t": l["t"], "email": l["email"], "name": l["name"], "lang": l["lang"], "status": l["status"], "error": l["error"]}).to_string();
        s.push('\n');
    }
    server::util::atomic_write(&d.dir.join("sent.jsonl"), s.as_bytes()).map_err(|e| e.to_string())?;
    // mark the draft as sent once everybody it went to has it
    if log.iter().all(|l| l["status"] == "sent") && d.mail["status"] != "sent" && status["job"]["running"] != json!(true) {
        let mut m = d.mail.clone();
        m["status"] = json!("sent");
        m["sent"] = json!(server::util::now_secs());
        let _ = server::util::atomic_write(&d.dir.join("mail.json"), (serde_json::to_string_pretty(&m).unwrap() + "\n").as_bytes());
    }
    Ok(log.len())
}

// ---------- dates ----------

/// Days since 1970-01-01 for a "YYYY-MM-DD".
pub fn day_num(s: &str) -> Option<i64> {
    let p: Vec<i64> = s.get(..10)?.split('-').map(|x| x.parse().ok()).collect::<Option<Vec<_>>>()?;
    let (y, m, d) = (p[0], p[1], p[2]);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146097 + doe - 719468)
}

pub fn civil(n: i64) -> (i64, i64, i64) {
    let z = n + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { yoe + era * 400 + 1 } else { yoe + era * 400 }, m, d)
}

pub fn date_str(n: i64) -> String {
    let (y, m, d) = civil(n);
    format!("{y:04}-{m:02}-{d:02}")
}

/// ISO week "2025-W36" of a day number.
pub fn iso_week(n: i64) -> String {
    let wd = (n + 3).rem_euclid(7); // 0 = Monday
    let thu = n - wd + 3;
    let (y, _, _) = civil(thu);
    let jan1 = day_num(&format!("{y:04}-01-01")).unwrap();
    format!("{y:04}-W{:02}", (thu - jan1) / 7 + 1)
}

/// Monday and Sunday of an ISO week.
pub fn week_range(w: &str) -> Option<(i64, i64)> {
    if !teaser::valid_week(w) {
        return None;
    }
    let y: i64 = w[..4].parse().ok()?;
    let k: i64 = w[6..].parse().ok()?;
    let jan4 = day_num(&format!("{y:04}-01-04"))?;
    let mon1 = jan4 - (jan4 + 3).rem_euclid(7);
    let mon = mon1 + (k - 1) * 7;
    Some((mon, mon + 6))
}

/// "1.–7. Sept. 2025" / "1–7 Sept 2025" / "2025. szept. 1–7." (other languages: English).
pub fn range_label(lang: &str, a: i64, b: i64) -> String {
    let ((ya, ma, da), (yb, mb, db)) = (civil(a), civil(b));
    const DE: [&str; 12] = ["Jan.", "Feb.", "März", "Apr.", "Mai", "Juni", "Juli", "Aug.", "Sept.", "Okt.", "Nov.", "Dez."];
    const EN: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"];
    const HU: [&str; 12] = ["jan.", "febr.", "márc.", "ápr.", "máj.", "jún.", "júl.", "aug.", "szept.", "okt.", "nov.", "dec."];
    let (i, j) = ((ma - 1) as usize, (mb - 1) as usize);
    match lang {
        "de" if ma == mb && ya == yb => format!("{da}.–{db}. {} {yb}", DE[j]),
        "de" => format!("{da}. {} – {db}. {} {yb}", DE[i], DE[j]),
        "hu" if ma == mb && ya == yb => format!("{yb}. {} {da}–{db}.", HU[j]),
        "hu" => format!("{ya}. {} {da}. – {} {db}.", HU[i], HU[j]),
        _ if ma == mb && ya == yb => format!("{da}–{db} {} {yb}", EN[j]),
        _ => format!("{da} {} – {db} {} {yb}", EN[i], EN[j]),
    }
}

fn week_word(lang: &str, n: i64) -> String {
    match lang {
        "de" => format!("Woche {n}"),
        "hu" => format!("{n}. hét"),
        _ => format!("Week {n}"),
    }
}

fn stats_line(lang: &str, days: usize, photos: usize, place: &str) -> String {
    let (d, p, now) = match lang {
        "de" => ("Tage", "Fotos", "jetzt in"),
        "hu" => ("nap", "fotó", "most:"),
        _ => ("days", "photos", "now in"),
    };
    if place.is_empty() { format!("{days} {d} · {photos} {p}") } else { format!("{days} {d} · {photos} {p} · {now} {place}") }
}

// ---------- the draft (the mechanical part of the skill) ----------

#[derive(Default)]
pub struct DraftOptions {
    pub week: Option<String>,
    pub trip: Option<String>,
    pub langs: Vec<String>,
    /// overwrite an existing draft's texts (default: keep them)
    pub force: bool,
    /// tile URL template for the map; None = config.json mail.tiles, else OpenStreetMap
    pub tiles: Option<String>,
    pub offline: bool,
}

struct Day {
    id: String,
    date: String,
    title: String,
    title_en: String,
    place: String,
    ll: Option<(f64, f64)>,
    images: Vec<(String, String)>, // (media/<trip>/<dir>/<file>, caption)
    hearts: usize,
}

fn read_days(content: &Path, trip: &str, hearts: &BTreeMap<String, usize>) -> Vec<Day> {
    let dir = content.join("trips").join(trip).join("entries");
    let mut files: Vec<PathBuf> = std::fs::read_dir(&dir).map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.extension().map(|x| x == "json").unwrap_or(false)).collect()).unwrap_or_default();
    files.sort();
    let mut out = vec![];
    for f in files {
        let Some(e) = std::fs::read(&f).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else { continue };
        // only what signed-in readers can see: published days, never a private photo
        if e["status"].as_str().unwrap_or("published") != "published" || e["visibility"] == "private" {
            continue;
        }
        let id = f.file_stem().unwrap().to_string_lossy().to_string();
        let images = e["media"].as_array().into_iter().flatten()
            .filter(|m| m["visibility"] != "private")
            .filter_map(|m| {
                let src = m["src"].as_str()?.strip_prefix("/media/")?;
                let ext = src.rsplit('.').next()?.to_lowercase();
                ["jpg", "jpeg", "png"].contains(&ext.as_str()).then(|| (format!("media/{src}"), m["caption"].as_str().unwrap_or("").to_string()))
            })
            .filter(|(src, _)| {
                let p: Vec<&str> = src.split('/').collect();
                p.len() == 4 && content.join("trips").join(p[1]).join("media").join(p[2]).join(p[3]).is_file()
            })
            .collect();
        out.push(Day {
            hearts: hearts.get(&id).copied().unwrap_or(0),
            date: e["date"].as_str().unwrap_or("").to_string(),
            title: e["title"].as_str().unwrap_or("").to_string(),
            title_en: e.pointer("/translations/en/title").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            place: e["location"].as_str().unwrap_or("").split(',').next().unwrap_or("").trim().to_string(),
            ll: e["coordinates"]["lat"].as_f64().zip(e["coordinates"]["lng"].as_f64()),
            images,
            id,
        });
    }
    out
}

/// Hearts per day from the read-only inbox copy of the last `mini sync`.
fn hearts(content: &Path, trip: &str) -> BTreeMap<String, usize> {
    let v: Value = std::fs::read(crate::local::mini_dir(content).join("inbox.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    let mut m = BTreeMap::new();
    for r in v["reactions"].as_array().into_iter().flatten().filter(|r| r["trip"] == trip) {
        if let Some(d) = r["day"].as_str() {
            *m.entry(d.to_string()).or_default() += 1;
        }
    }
    m
}

fn newest_trip(content: &Path) -> Option<String> {
    let mut best: Option<(String, String)> = None;
    for e in std::fs::read_dir(content.join("trips")).ok()?.flatten() {
        let id = e.file_name().to_string_lossy().to_string();
        if crate::local::trip_is_private(&e.path()) {
            continue;
        }
        let last = std::fs::read_dir(e.path().join("entries")).ok().and_then(|rd| rd.flatten().map(|x| x.file_name().to_string_lossy().to_string()).max()).unwrap_or_default();
        if best.as_ref().map(|b| last > b.1).unwrap_or(true) {
            best = Some((id, last));
        }
    }
    best.map(|b| b.0)
}

/// The end of the last teaser that went out (mail/*/mail.json with status sent).
fn last_sent_to(content: &Path) -> Option<i64> {
    std::fs::read_dir(root(content)).ok()?.flatten().filter_map(|e| std::fs::read(e.path().join("mail.json")).ok()).filter_map(|b| serde_json::from_slice::<Value>(&b).ok()).filter(|m| m["status"] == "sent").filter_map(|m| m["to"].as_str().and_then(day_num)).max()
}

pub fn config(content: &Path) -> Value {
    std::fs::read(content.join("config.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(json!({}))
}

/// The languages a draft gets: config.json `languages` (or `locales`) plus every language a contact asked for.
pub fn default_langs(content: &Path) -> Vec<String> {
    let cfg = config(content);
    let mut v: Vec<String> = cfg["languages"].as_array().or_else(|| cfg["locales"].as_array()).into_iter().flatten().filter_map(|l| teaser::clean_lang(l)).collect();
    for p in people(content, &[]) {
        if let Some(l) = teaser::clean_lang(&json!(p.want)) {
            v.push(l);
        }
    }
    if v.is_empty() {
        v.push("de".into());
    }
    let mut seen = std::collections::BTreeSet::new();
    v.retain(|l| seen.insert(l.clone()));
    v
}

pub struct DraftReport {
    pub week: String,
    pub dir: PathBuf,
    pub days: usize,
    pub photo: Option<String>,
    pub map: Result<(), String>,
    pub langs: Vec<String>,
    pub kept: Vec<String>,
}

/// Picks the days (since the last teaser, else the last 7), the day for the button and a photo (the most
/// hearted day with a photo, else the newest), the stats, draws the map and writes mail.json and a first
/// text per language. The skill then writes the real two sentences.
pub fn draft(content: &Path, o: &DraftOptions) -> Result<DraftReport, String> {
    let trip = o.trip.clone().or_else(|| newest_trip(content)).ok_or("no trip in trips/")?;
    let tj: Value = std::fs::read(content.join("trips").join(&trip).join("trip.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).ok_or(format!("trips/{trip}/trip.json missing"))?;
    let all = read_days(content, &trip, &hearts(content, &trip));
    let newest = all.iter().filter_map(|d| day_num(&d.date)).max().ok_or(format!("{trip} has no published day"))?;
    let (from, to) = match &o.week {
        Some(w) => week_range(w).ok_or(format!("{w} is not a week like 2025-W36"))?,
        None => {
            let start = last_sent_to(content).map(|t| t + 1).filter(|s| *s <= newest).unwrap_or(newest - 6);
            (start, newest)
        }
    };
    let week = o.week.clone().unwrap_or_else(|| iso_week(to));
    let days: Vec<&Day> = all.iter().filter(|d| day_num(&d.date).map(|n| n >= from && n <= to).unwrap_or(false)).collect();
    if days.is_empty() {
        return Err(format!("no published day between {} and {}", date_str(from), date_str(to)));
    }
    let with_img: Vec<&&Day> = days.iter().filter(|d| !d.images.is_empty()).collect();
    let pick = with_img.iter().max_by_key(|d| (d.hearts, d.date.clone())).copied().copied().or(days.last().copied()).unwrap();
    let photo = pick.images.first().cloned();
    let photos: usize = days.iter().map(|d| d.images.len()).sum();
    let place = days.iter().rev().find(|d| !d.place.is_empty()).map(|d| d.place.clone()).unwrap_or_default();
    let trip_from = tj.pointer("/dates/from").and_then(|v| v.as_str()).and_then(day_num).or_else(|| all.iter().filter_map(|d| day_num(&d.date)).min()).unwrap_or(from);
    let n = (to - trip_from).max(0) / 7 + 1;

    let dir = root(content).join(&week);
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create mail/{week}: {e}"))?;
    let cfg = config(content);
    let credit = cfg["mail"]["mapCredit"].as_str().unwrap_or("© OpenStreetMap").to_string();
    let mail = json!({
        "week": week, "trip": trip, "day": pick.id, "from": date_str(from), "to": date_str(to),
        "photo": photo.as_ref().map(|p| p.0.clone()), "map": "map.png", "mapCredit": credit,
        "days": days.iter().map(|d| d.id.clone()).collect::<Vec<_>>(), "status": "draft",
    });
    let old: Option<Value> = std::fs::read(dir.join("mail.json")).ok().and_then(|b| serde_json::from_slice(&b).ok());
    if old.as_ref().map(|m| m["status"] == "sent").unwrap_or(false) && !o.force {
        return Err(format!("mail/{week} was sent already; pass --force to write a new draft over it"));
    }
    server::util::atomic_write(&dir.join("mail.json"), (serde_json::to_string_pretty(&mail).unwrap() + "\n").as_bytes()).map_err(|e| e.to_string())?;

    let langs = if o.langs.is_empty() { default_langs(content) } else { o.langs.clone() };
    let sig = tj["people"].as_array().map(|p| p.iter().filter_map(|x| x["nickname"].as_str().or(x["name"].as_str()).map(|s| s.split(' ').next().unwrap_or("").to_string())).collect::<Vec<_>>()).unwrap_or_default();
    let mut kept = vec![];
    for l in &langs {
        let f = dir.join(format!("{l}.md"));
        if f.is_file() && !o.force {
            kept.push(l.clone());
            continue;
        }
        let and = match l.as_str() { "de" => " und ", "hu" => " és ", _ => " and " };
        let titles: Vec<String> = days.iter().map(|d| if l != "de" && !d.title_en.is_empty() { d.title_en.clone() } else { d.title.clone() }).filter(|t| !t.is_empty()).collect();
        let head = week_word(l, n);
        let subject = if place.is_empty() { head.clone() } else { format!("{head}: {place}") };
        let button = if l != "de" && !pick.title_en.is_empty() { pick.title_en.clone() } else { pick.title.clone() };
        let text = format!("TODO: two sentences about {}.", titles.join(", "));
        let s = format!(
            "subject: {subject}\nheader: {head} · {}\nbutton: {button}\ncaption: {}\nstats: {}\nsignature: {}\ntranslated: {}\n---\n{text}\n",
            range_label(l, from, to),
            photo.as_ref().map(|p| p.1.clone()).unwrap_or_default(),
            stats_line(l, days.len(), photos, &place),
            sig.join(and),
            if l == "de" || l == "en" { "no" } else { "yes" },
        );
        server::util::atomic_write(&f, s.as_bytes()).map_err(|e| e.to_string())?;
    }

    // the map: the week's route and a pin at the last place
    let mut pts: Vec<(f64, f64)> = vec![];
    if let Some(t) = std::fs::read(content.join("trips").join(&trip).join("track.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) {
        for s in t["segments"].as_array().into_iter().flatten() {
            if s["day"].as_str().and_then(day_num).map(|n| n >= from && n <= to).unwrap_or(false) {
                pts.extend(s["points"].as_array().into_iter().flatten().filter_map(|p| Some((p[0].as_f64()?, p[1].as_f64()?))));
            }
        }
    }
    if pts.is_empty() {
        pts = days.iter().filter_map(|d| d.ll).collect();
    }
    let pin = days.iter().rev().find_map(|d| d.ll).or(pts.last().copied());
    let tiles = o.tiles.clone().or_else(|| cfg["mail"]["tiles"].as_str().map(String::from)).unwrap_or_else(|| "https://tile.openstreetmap.org/{z}/{x}/{y}.png".into());
    let map = match pin {
        None => Err("no coordinates in these days: no map".to_string()),
        Some(pin) => map_png(&pts, pin, if o.offline { None } else { Some(&tiles) }, &crate::local::mini_dir(content).join("tiles")).and_then(|png| server::util::atomic_write(&dir.join("map.png"), &png).map_err(|e| e.to_string())),
    };
    Ok(DraftReport { week, dir, days: days.len(), photo: photo.map(|p| p.0), map, langs, kept })
}

// ---------- the map picture ----------

const MAP_W: u32 = 1200;
const MAP_H: u32 = 560;

fn merc(lat: f64, lon: f64, z: f64) -> (f64, f64) {
    let n = 256.0 * 2f64.powf(z);
    let x = (lon + 180.0) / 360.0 * n;
    let s = lat.to_radians().sin().clamp(-0.9999, 0.9999);
    let y = (0.5 - ((1.0 + s) / (1.0 - s)).ln() / (4.0 * std::f64::consts::PI)) * n;
    (x, y)
}

fn fetch_tile(url: &str, cache: &Path) -> Option<image::RgbImage> {
    let key = server::util::sha_hex(url.as_bytes());
    let f = cache.join(format!("{}.img", &key[..32]));
    let bytes = match std::fs::read(&f) {
        Ok(b) => b,
        Err(_) => {
            let r = ureq::AgentBuilder::new().timeout(std::time::Duration::from_secs(15)).user_agent(concat!("fernscout-mini/", env!("CARGO_PKG_VERSION"), " (weekly teaser map)")).build().get(url).call().ok()?;
            let mut b = vec![];
            std::io::Read::read_to_end(&mut r.into_reader().take_limit(4 << 20), &mut b).ok()?;
            let _ = std::fs::create_dir_all(cache);
            let _ = server::util::atomic_write(&f, &b);
            b
        }
    };
    image::load_from_memory(&bytes).ok().map(|i| i.to_rgb8())
}

trait TakeLimit: std::io::Read + Sized {
    fn take_limit(self, n: u64) -> std::io::Take<Self> {
        std::io::Read::take(self, n)
    }
}
impl<R: std::io::Read> TakeLimit for R {}

fn disc(img: &mut image::RgbImage, cx: f64, cy: f64, r: f64, c: [u8; 3]) {
    let (w, h) = (img.width() as i64, img.height() as i64);
    for y in (cy - r).floor() as i64..=(cy + r).ceil() as i64 {
        for x in (cx - r).floor() as i64..=(cx + r).ceil() as i64 {
            if x < 0 || y < 0 || x >= w || y >= h {
                continue;
            }
            let d = ((x as f64 - cx).powi(2) + (y as f64 - cy).powi(2)).sqrt();
            let a = (r + 0.5 - d).clamp(0.0, 1.0); // soft edge
            if a > 0.0 {
                let p = img.get_pixel_mut(x as u32, y as u32);
                for i in 0..3 {
                    p.0[i] = (p.0[i] as f64 * (1.0 - a) + c[i] as f64 * a).round() as u8;
                }
            }
        }
    }
}

fn line(img: &mut image::RgbImage, pts: &[(f64, f64)], r: f64, c: [u8; 3]) {
    for w in pts.windows(2) {
        let (a, b) = (w[0], w[1]);
        let len = ((b.0 - a.0).powi(2) + (b.1 - a.1).powi(2)).sqrt();
        let steps = (len / (r * 0.5)).ceil().max(1.0) as usize;
        for i in 0..=steps {
            let t = i as f64 / steps as f64;
            disc(img, a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t, r, c);
        }
    }
}

/// 1200×560 PNG: map tiles (when `tiles` is given and they load) with the route and a pin.
pub fn map_png(route: &[(f64, f64)], pin: (f64, f64), tiles: Option<&str>, cache: &Path) -> Result<Vec<u8>, String> {
    let mut all: Vec<(f64, f64)> = route.to_vec();
    all.push(pin);
    let (pad_x, pad_y) = (120.0, 90.0);
    // the closest zoom at which the whole route fits (tiles shown at 2×: one 256 px tile = 512 px here)
    let mut z = 14;
    loop {
        let ps: Vec<(f64, f64)> = all.iter().map(|p| merc(p.0, p.1, z as f64 + 1.0)).collect();
        let (x0, x1) = ps.iter().fold((f64::MAX, f64::MIN), |a, p| (a.0.min(p.0), a.1.max(p.0)));
        let (y0, y1) = ps.iter().fold((f64::MAX, f64::MIN), |a, p| (a.0.min(p.1), a.1.max(p.1)));
        if (x1 - x0 <= MAP_W as f64 - 2.0 * pad_x && y1 - y0 <= MAP_H as f64 - 2.0 * pad_y) || z <= 2 {
            break;
        }
        z -= 1;
    }
    let zz = z as f64 + 1.0; // pixel space of this picture (2× of zoom z)
    let ps: Vec<(f64, f64)> = all.iter().map(|p| merc(p.0, p.1, zz)).collect();
    let (x0, x1) = ps.iter().fold((f64::MAX, f64::MIN), |a, p| (a.0.min(p.0), a.1.max(p.0)));
    let (y0, y1) = ps.iter().fold((f64::MAX, f64::MIN), |a, p| (a.0.min(p.1), a.1.max(p.1)));
    let (ox, oy) = ((x0 + x1) / 2.0 - MAP_W as f64 / 2.0, (y0 + y1) / 2.0 - MAP_H as f64 / 2.0);
    let mut img = image::RgbImage::from_pixel(MAP_W, MAP_H, image::Rgb([232, 236, 239]));
    if let Some(t) = tiles {
        let n = 1i64 << z;
        let size = 512.0; // a tile of zoom z, drawn at 2×
        for ty in (oy / size).floor() as i64..=((oy + MAP_H as f64) / size).floor() as i64 {
            for tx in (ox / size).floor() as i64..=((ox + MAP_W as f64) / size).floor() as i64 {
                if ty < 0 || ty >= n {
                    continue;
                }
                let url = t.replace("{z}", &z.to_string()).replace("{x}", &tx.rem_euclid(n).to_string()).replace("{y}", &ty.to_string());
                let Some(tile) = fetch_tile(&url, cache) else { continue };
                let tile = image::imageops::resize(&tile, 512, 512, image::imageops::FilterType::CatmullRom);
                image::imageops::overlay(&mut img, &tile, (tx as f64 * size - ox).round() as i64, (ty as f64 * size - oy).round() as i64);
            }
        }
    }
    let rp: Vec<(f64, f64)> = route.iter().map(|p| merc(p.0, p.1, zz)).map(|(x, y)| (x - ox, y - oy)).collect();
    line(&mut img, &rp, 7.0, [255, 255, 255]);
    line(&mut img, &rp, 4.0, [209, 59, 46]);
    let (px, py) = merc(pin.0, pin.1, zz);
    disc(&mut img, px - ox, py - oy, 17.0, [255, 255, 255]);
    disc(&mut img, px - ox, py - oy, 12.0, [209, 59, 46]);
    disc(&mut img, px - ox, py - oy, 4.5, [255, 255, 255]);
    let mut out = std::io::Cursor::new(vec![]);
    image::DynamicImage::ImageRgb8(img).write_to(&mut out, image::ImageFormat::Png).map_err(|e| e.to_string())?;
    Ok(out.into_inner())
}

// ---------- rendering for the preview ----------

/// One language of the draft as the reader will see it, with local image addresses and links that go nowhere.
pub fn preview_html(content: &Path, d: &Draft, lang: &str, name: &str) -> Option<String> {
    let t = parse_text(d.texts.get(lang)?);
    let cfg = config(content);
    let site = cfg["title"].as_str().unwrap_or("fernscout-mini").to_string();
    let others: Vec<String> = d.texts.keys().cloned().collect();
    let has_map = d.dir.join(d.mail["map"].as_str().unwrap_or("map.png")).is_file();
    let c = Ctx {
        lang,
        name,
        site: &site,
        t: &t,
        map_url: has_map.then_some("/img/map.png"),
        map_credit: d.mail["mapCredit"].as_str(),
        photo_url: d.mail["photo"].as_str().map(|_| "/img/photo.jpg"),
        day_url: "#day",
        week_url: "#week",
        prefs_url: "#prefs",
        others,
    };
    Some(render_ctx(&c))
}

fn render_ctx(c: &Ctx) -> String {
    teaser::render(c).1
}

/// The photo file of a draft on disk.
pub fn photo_path(content: &Path, d: &Draft) -> Option<PathBuf> {
    let p = d.mail["photo"].as_str()?.strip_prefix("media/")?;
    let parts: Vec<&str> = p.split('/').collect();
    (parts.len() == 3 && server::util::safe_parts(p).is_some()).then(|| content.join("trips").join(parts[0]).join("media").join(parts[1]).join(parts[2]))
}

/// The address test mails go to: --to, else config.json mail.testTo.
pub fn test_to(content: &Path, flag: Option<&str>) -> Vec<String> {
    let cfg = config(content);
    let raw: Vec<String> = match flag {
        Some(f) => f.split(',').map(|s| s.trim().to_string()).collect(),
        None => match &cfg["mail"]["testTo"] {
            Value::String(s) => vec![s.clone()],
            Value::Array(a) => a.iter().filter_map(|v| v.as_str().map(String::from)).collect(),
            _ => vec![],
        },
    };
    raw.iter().filter_map(|e| server::auth::norm_email(&json!(e))).collect()
}

/// Waits for the server's job to end, calling `tick` with each status; writes sent.jsonl at the end.
pub fn follow(client: &Client, d: &Draft, mut tick: impl FnMut(&Value)) -> Result<Value, String> {
    loop {
        let s = client.mail_status(&d.week).map_err(|e| e.to_string())?;
        tick(&s);
        if s["job"]["running"] != json!(true) {
            if s["job"]["test"] != json!(true) {
                write_sent(d, &s)?;
            }
            return Ok(s);
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weeks_and_dates() {
        let n = day_num("2025-09-07").unwrap();
        assert_eq!(date_str(n), "2025-09-07");
        assert_eq!(iso_week(n), "2025-W36");
        assert_eq!(week_range("2025-W36").map(|(a, b)| (date_str(a), date_str(b))), Some(("2025-09-01".into(), "2025-09-07".into())));
        assert_eq!(iso_week(day_num("2021-01-03").unwrap()), "2020-W53");
        let a = day_num("2025-09-01").unwrap();
        assert_eq!(range_label("de", a, n), "1.–7. Sept. 2025");
        assert_eq!(range_label("en", a, n), "1–7 Sept 2025");
        assert_eq!(range_label("hu", a, n), "2025. szept. 1–7.");
    }

    #[test]
    fn map_without_tiles_has_route_and_pin() {
        let png = map_png(&[(46.95, 7.45), (47.0, 7.6)], (47.0, 7.6), None, Path::new("/nonexistent")).unwrap();
        let img = image::load_from_memory(&png).unwrap().to_rgb8();
        assert_eq!((img.width(), img.height()), (MAP_W, MAP_H));
        assert!(img.pixels().any(|p| p.0 == [209, 59, 46]), "red route or pin drawn");
    }
}
