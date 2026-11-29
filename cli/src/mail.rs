//! `mini mail`: the weekly teaser on the laptop (skill `mini-mail`, docs/api.md "Weekly teaser mail").
//!
//! A draft is a folder in the content folder, `mail/<ISO week>/`:
//!
//! ```text
//! mail.json      week, trip, the day the button opens, photo, map, dates, status
//! de.md en.md …  subject, header, button, caption, stats, signature, then "---" and the two sentences
//! map.jpg        the week's route, stops and where we are (1200×560, shown at 600×280)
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
    let map = d.mail["map"].as_str().unwrap_or("map.jpg");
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
    let mail = json!({
        "week": week, "trip": trip, "day": pick.id, "from": date_str(from), "to": date_str(to),
        "photo": photo.as_ref().map(|p| p.0.clone()), "map": "map.jpg", "mapCredit": "",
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
            "subject: {subject}\ntitle: \nheader: {head} · {}\nbutton: {button}\ncaption: {}\nstats: {}\nsignature: {}\ntranslated: {}\n---\n{text}\n",
            range_label(l, from, to),
            photo.as_ref().map(|p| p.1.clone()).unwrap_or_default(),
            stats_line(l, days.len(), photos, &place),
            sig.join(and),
            if l == "de" || l == "en" { "no" } else { "yes" },
        );
        server::util::atomic_write(&f, s.as_bytes()).map_err(|e| e.to_string())?;
    }

    // the map: the week's route (each GPS piece on its own) and a dot at the last place
    let mut segs: Vec<Vec<(f64, f64)>> = vec![];
    if let Some(t) = std::fs::read(content.join("trips").join(&trip).join("track.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) {
        for s in t["segments"].as_array().into_iter().flatten() {
            if s["day"].as_str().and_then(day_num).map(|n| n >= from && n <= to).unwrap_or(false) {
                let pts: Vec<(f64, f64)> = s["points"].as_array().into_iter().flatten().filter_map(|p| Some((p[0].as_f64()?, p[1].as_f64()?))).collect();
                if !pts.is_empty() {
                    segs.push(pts);
                }
            }
        }
    }
    if segs.is_empty() {
        // no GPS track: the day places, joined in order
        segs = vec![days.iter().filter_map(|d| d.ll).collect()];
    }
    let pin = days.iter().rev().find_map(|d| d.ll).or(segs.last().and_then(|s| s.last().copied()));
    let src = if o.offline { None } else { Some(TileSource::from_config(o.tiles.as_deref(), &cfg)) };
    let map = match pin {
        None => Err("no coordinates in these days: no map".to_string()),
        Some(pin) => map_png(&segs, &days.iter().filter_map(|d| d.ll).collect::<Vec<_>>(), pin, src.as_ref(), &crate::local::mini_dir(content).join("tiles")).and_then(|(png, with_tiles)| {
            // the credit belongs to the tiles: none for a map drawn without them
            let mut m = mail.clone();
            m["mapCredit"] = json!(if with_tiles { src.as_ref().map(|s| s.credit.clone()).unwrap_or_default() } else { String::new() });
            server::util::atomic_write(&dir.join("mail.json"), (serde_json::to_string_pretty(&m).unwrap() + "\n").as_bytes()).map_err(|e| e.to_string())?;
            let _ = std::fs::remove_file(dir.join("map.png")); // the older format
            server::util::atomic_write(&dir.join("map.jpg"), &png).map_err(|e| e.to_string())
        }),
    };
    Ok(DraftReport { week, dir, days: days.len(), photo: photo.map(|p| p.0), map, langs, kept })
}

// ---------- the map picture ----------

const MAP_W: u32 = 1200;
const MAP_H: u32 = 560;
/// Free space around the route, in output pixels (36 / 32 at the mail's 600×280).
const PAD_X: f64 = 72.0;
const PAD_Y: f64 = 64.0;
const RED: [u8; 3] = [209, 59, 46];
const WHITE: [u8; 3] = [255, 255, 255];
const STONE: [u8; 3] = [98, 103, 114];

/// Where map tiles come from. config.json `mail.tiles` (a URL with {z} {x} {y}, `@2x` for 512 px tiles, and
/// `{key}` filled from MINI_TILES_KEY, never written to a file), `mail.mapCredit`, `mail.quiet` (grey the
/// tiles; default on for OpenStreetMap's colourful standard style, off otherwise).
pub struct TileSource {
    pub url: String,
    /// 256 or 512 (a `@2x` URL)
    pub size: u32,
    pub credit: String,
    pub quiet: bool,
}

pub const OSM_TILES: &str = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

impl TileSource {
    pub fn from_config(flag: Option<&str>, cfg: &Value) -> TileSource {
        let url = flag.map(String::from).or_else(|| cfg["mail"]["tiles"].as_str().map(String::from)).unwrap_or_else(|| OSM_TILES.into());
        let osm = url.contains("tile.openstreetmap.org");
        let carto = url.contains("cartocdn.com");
        let credit = cfg["mail"]["mapCredit"].as_str().map(String::from).unwrap_or_else(|| {
            if carto { "© OpenStreetMap contributors, © CARTO".into() } else { "© OpenStreetMap contributors".into() }
        });
        let quiet = cfg["mail"]["quiet"].as_bool().unwrap_or(osm);
        let size = if url.contains("@2x") { 512 } else { 256 };
        TileSource { url, size, credit, quiet }
    }

    fn tile_url(&self, z: u32, x: i64, y: i64) -> String {
        let key = std::env::var("MINI_TILES_KEY").unwrap_or_default();
        self.url.replace("{z}", &z.to_string()).replace("{x}", &x.to_string()).replace("{y}", &y.to_string()).replace("{key}", &key)
    }
}

/// Web Mercator, in pixels of a world `world` pixels wide.
fn merc(lat: f64, lon: f64, world: f64) -> (f64, f64) {
    let x = (lon + 180.0) / 360.0 * world;
    let s = lat.clamp(-85.051_128_78, 85.051_128_78).to_radians().sin();
    let y = (0.5 - ((1.0 + s) / (1.0 - s)).ln() / (4.0 * std::f64::consts::PI)) * world;
    (x, y)
}

fn fetch_tile(url: &str, cache: &Path) -> Option<image::RgbImage> {
    // the cache name never contains the URL (it may carry a key)
    let key = server::util::sha_hex(url.as_bytes());
    let f = cache.join(format!("{}.img", &key[..32]));
    let bytes = match std::fs::read(&f) {
        Ok(b) => b,
        Err(_) => {
            let r = ureq::AgentBuilder::new().timeout(std::time::Duration::from_secs(15)).user_agent(concat!("fernscout-mini/", env!("CARGO_PKG_VERSION"), " (weekly teaser map)")).build().get(url).call().ok()?;
            let mut b = vec![];
            std::io::Read::read_to_end(&mut std::io::Read::take(r.into_reader(), 4 << 20), &mut b).ok()?;
            image::load_from_memory(&b).ok()?; // never cache an error page
            let _ = std::fs::create_dir_all(cache);
            let _ = server::util::atomic_write(&f, &b);
            b
        }
    };
    image::load_from_memory(&bytes).ok().map(|i| i.to_rgb8())
}

/// OpenStreetMap's standard style is made for finding your way, not for a letter: take most of the colour
/// out and lighten it, so the route is the only strong thing (water keeps a hint of blue).
fn quieten(img: &mut image::RgbImage) {
    for p in img.pixels_mut() {
        let [r, g, b] = p.0.map(|v| v as f64);
        let l = 0.299 * r + 0.587 * g + 0.114 * b;
        let blue = (b - r.max(g)).max(0.0) / 255.0; // water and rivers
        let mix = |c: f64, tint: f64| {
            let grey = l + (c - l) * (0.12 + 0.5 * blue) + tint;
            (255.0 - (255.0 - grey) * 0.62).clamp(0.0, 255.0).round() as u8
        };
        p.0 = [mix(r, -2.0), mix(g, 0.0), mix(b, 3.0)];
    }
}

fn disc(img: &mut image::RgbImage, cx: f64, cy: f64, r: f64, c: [u8; 3]) {
    let (w, h) = (img.width() as i64, img.height() as i64);
    for y in (cy - r - 1.0).floor() as i64..=(cy + r + 1.0).ceil() as i64 {
        for x in (cx - r - 1.0).floor() as i64..=(cx + r + 1.0).ceil() as i64 {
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

/// A round-capped, round-joined line of radius `r` (stamped discs, so joins are round too).
fn line(img: &mut image::RgbImage, pts: &[(f64, f64)], r: f64, c: [u8; 3]) {
    if pts.len() == 1 {
        disc(img, pts[0].0, pts[0].1, r, c);
    }
    for w in pts.windows(2) {
        let (a, b) = (w[0], w[1]);
        let len = ((b.0 - a.0).powi(2) + (b.1 - a.1).powi(2)).sqrt();
        let steps = (len / (r * 0.35).max(0.5)).ceil().max(1.0) as usize;
        for i in 0..=steps {
            let t = i as f64 / steps as f64;
            disc(img, a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t, r, c);
        }
    }
}

/// 1200×560 PNG (the mail shows it at 600×280): quiet map tiles when they all load, else a plain background;
/// the route (each piece on its own), small dots where we slept, a hollow ring where the week began and a red
/// dot where we are now. JPEG (a quarter of the PNG's size for a tiled map).
/// Returns the picture and whether it has tiles (a map without them gets no credit line).
pub fn map_png(segs: &[Vec<(f64, f64)>], stops: &[(f64, f64)], pin: (f64, f64), tiles: Option<&TileSource>, cache: &Path) -> Result<(Vec<u8>, bool), String> {
    let ok = |p: &(f64, f64)| p.0.is_finite() && p.1.is_finite() && p.0.abs() <= 90.0 && p.1.abs() <= 180.0;
    if !ok(&pin) {
        return Err("the last place has no valid coordinates".into());
    }
    let mut segs: Vec<Vec<(f64, f64)>> = segs.iter().map(|s| s.iter().copied().filter(ok).collect::<Vec<_>>()).filter(|s: &Vec<_>| !s.is_empty()).collect();
    // a route across the date line: count longitudes east of it
    let lons: Vec<f64> = segs.iter().flatten().map(|p| p.1).chain([pin.1]).collect();
    let span = lons.iter().cloned().fold(f64::MIN, f64::max) - lons.iter().cloned().fold(f64::MAX, f64::min);
    let unwrap = |p: (f64, f64)| if span > 180.0 && p.1 < 0.0 { (p.0, p.1 + 360.0) } else { p };
    for s in segs.iter_mut() {
        for p in s.iter_mut() {
            *p = unwrap(*p);
        }
    }
    let pin = unwrap(pin);
    let all: Vec<(f64, f64)> = segs.iter().flatten().copied().chain([pin]).collect();
    let size = tiles.map(|t| t.size).unwrap_or(256) as f64;
    // pixels per tile on the picture: 256 px tiles are drawn as they are (sharp), and so are 512 px @2x ones
    let extent = |z: u32| {
        let ps: Vec<(f64, f64)> = all.iter().map(|p| merc(p.0, p.1, size * f64::from(1u32 << z))).collect();
        let (x0, x1) = ps.iter().fold((f64::MAX, f64::MIN), |a, p| (a.0.min(p.0), a.1.max(p.0)));
        let (y0, y1) = ps.iter().fold((f64::MAX, f64::MIN), |a, p| (a.0.min(p.1), a.1.max(p.1)));
        (x0, x1, y0, y1)
    };
    let single = {
        let (x0, x1, y0, y1) = extent(14);
        (x1 - x0) < 8.0 && (y1 - y0) < 8.0
    };
    // the closest zoom that fits, never closer than a town view (a week of travel needs context)
    let max_z: u32 = if size >= 512.0 { 12 } else { 13 };
    let z = if single {
        max_z - 2
    } else {
        (0..=max_z).rev().find(|z| {
            let (x0, x1, y0, y1) = extent(*z);
            x1 - x0 <= MAP_W as f64 - 2.0 * PAD_X && y1 - y0 <= MAP_H as f64 - 2.0 * PAD_Y
        }).unwrap_or(0)
    };
    let world = size * f64::from(1u32 << z);
    let (x0, x1, y0, y1) = extent(z);
    let (ox, oy) = (((x0 + x1) / 2.0 - MAP_W as f64 / 2.0).round(), ((y0 + y1) / 2.0 - MAP_H as f64 / 2.0).round());

    let mut img = image::RgbImage::from_pixel(MAP_W, MAP_H, image::Rgb([236, 238, 241]));
    let mut with_tiles = false;
    if let Some(t) = tiles {
        let n = 1i64 << z;
        let mut base = img.clone();
        let mut all_ok = true;
        'tiles: for ty in (oy / size).floor() as i64..=((oy + MAP_H as f64) / size).floor() as i64 {
            for tx in (ox / size).floor() as i64..=((ox + MAP_W as f64) / size).floor() as i64 {
                if ty < 0 || ty >= n {
                    continue;
                }
                match fetch_tile(&t.tile_url(z, tx.rem_euclid(n), ty), cache) {
                    Some(tile) => {
                        let tile = if tile.width() as f64 != size { image::imageops::resize(&tile, size as u32, size as u32, image::imageops::FilterType::CatmullRom) } else { tile };
                        image::imageops::overlay(&mut base, &tile, tx * size as i64 - ox as i64, ty * size as i64 - oy as i64);
                    }
                    None => {
                        all_ok = false;
                        break 'tiles;
                    }
                }
            }
        }
        // half a map would look broken: all tiles or none
        if all_ok {
            if t.quiet {
                quieten(&mut base);
            }
            img = base;
            with_tiles = true;
        }
    }
    let px = |p: &(f64, f64)| {
        let (x, y) = merc(p.0, p.1, world);
        (x - ox, y - oy)
    };
    let lines: Vec<Vec<(f64, f64)>> = segs.iter().map(|s| s.iter().map(px).collect()).collect();
    if !single {
        // every casing first, then every red line: one piece never covers another's red
        for l in &lines {
            line(&mut img, l, 5.0, WHITE);
        }
        for l in &lines {
            line(&mut img, l, 3.0, RED);
        }
    }
    let end = px(&pin);
    // the places of the days: small dots, never on top of the current one
    for st in stops.iter().filter(|p| ok(p)).map(|p| px(&unwrap(*p))) {
        if ((st.0 - end.0).powi(2) + (st.1 - end.1).powi(2)).sqrt() >= 20.0 {
            disc(&mut img, st.0, st.1, 7.0, WHITE);
            disc(&mut img, st.0, st.1, 5.0, RED);
            disc(&mut img, st.0, st.1, 2.5, WHITE);
        }
    }
    if let Some(start) = lines.first().and_then(|l| l.first()) {
        if !single && ((start.0 - end.0).powi(2) + (start.1 - end.1).powi(2)).sqrt() >= 24.0 {
            disc(&mut img, start.0, start.1, 10.0, WHITE);
            disc(&mut img, start.0, start.1, 8.0, STONE);
            disc(&mut img, start.0, start.1, 5.0, WHITE);
        }
    }
    disc(&mut img, end.0, end.1, 16.0, WHITE);
    disc(&mut img, end.0, end.1, 12.0, RED);
    let mut out = vec![];
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 86).encode_image(&img).map_err(|e| e.to_string())?;
    Ok((out, with_tiles))
}

// ---------- rendering for the preview ----------

/// One language of the draft as the reader will see it, with local image addresses and links that go nowhere.
pub fn preview_html(content: &Path, d: &Draft, lang: &str, name: &str) -> Option<String> {
    let t = parse_text(d.texts.get(lang)?);
    let cfg = config(content);
    let site = cfg["title"].as_str().unwrap_or("fernscout-mini").to_string();
    let others: Vec<String> = d.texts.keys().cloned().collect();
    let has_map = d.dir.join(d.mail["map"].as_str().unwrap_or("map.jpg")).is_file();
    let c = Ctx {
        lang,
        name,
        site: &site,
        t: &t,
        map_url: has_map.then_some("/img/map"),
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
        let (png, tiles) = map_png(&[vec![(46.95, 7.45), (47.0, 7.6)]], &[(46.95, 7.45)], (47.0, 7.6), None, Path::new("/nonexistent")).unwrap();
        assert!(!tiles, "no tile source: no tiles, so no credit");
        let img = image::load_from_memory(&png).unwrap().to_rgb8();
        assert_eq!((img.width(), img.height()), (MAP_W, MAP_H));
        assert!(img.pixels().filter(|p| p.0[0] > 180 && p.0[1] < 90 && p.0[2] < 80).count() > 200, "red route and dot drawn");
    }
}
