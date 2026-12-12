//! Folder format -> JSON. Port of build_data.py, run at request time and cached by file mtimes.
//! content/trips/<id>/{trip.json, entries/*.json, media/<day>/<file>, track.json}, content/config.json
use serde_json::{json, Map, Value};
use std::collections::hash_map::DefaultHasher;
use std::collections::HashSet;
use std::hash::{Hash, Hasher};
use std::path::Path;

pub struct TripData {
    pub stamp: u64,
    pub guest_json: String,
    pub public_json: Option<String>,
    pub index_guest: Value,
    pub index_public: Option<Value>,
    /// "trip/day/file" of media a public visitor may see.
    pub public_media: HashSet<String>,
    /// ids of published entries (what comments and reactions may point at).
    pub day_ids: HashSet<String>,
    /// "<entry id>/<file name>" of every photo and video of a published entry (what photo hearts may point at).
    pub photo_ids: HashSet<String>,
    /// file name in content/figures/ that draws this trip's travellers (own file, else the default party).
    pub figure: Option<String>,
}

fn read_json(p: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(p).ok()?).ok()
}

fn file_sig(p: &Path, h: &mut DefaultHasher) {
    match std::fs::metadata(p) {
        Ok(m) => {
            p.file_name().hash(h);
            m.len().hash(h);
            m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_nanos()).hash(h);
        }
        Err(_) => 0u8.hash(h),
    }
}

/// Cheap change detector: size+mtime of trip.json, track.json, every entry file, plus the config stamp.
pub fn trip_stamp(dir: &Path, cfg_stamp: u64) -> u64 {
    let mut h = DefaultHasher::new();
    cfg_stamp.hash(&mut h);
    file_sig(&dir.join("trip.json"), &mut h);
    file_sig(&dir.join("track.json"), &mut h);
    dir_stamp(&dir.join("media").join("film")).hash(&mut h);
    if let Ok(rd) = std::fs::read_dir(dir.join("entries")) {
        let mut v: Vec<_> = rd.flatten().map(|e| e.path()).collect();
        v.sort();
        for p in v {
            file_sig(&p, &mut h);
        }
    }
    h.finish()
}

/// Size+mtime of every file in one folder (a film folder: the trip and the plan change with it).
pub fn dir_stamp(dir: &Path) -> u64 {
    let mut h = DefaultHasher::new();
    if let Ok(rd) = std::fs::read_dir(dir) {
        let mut v: Vec<_> = rd.flatten().map(|e| e.path()).collect();
        v.sort();
        for p in v {
            file_sig(&p, &mut h);
        }
    }
    h.finish()
}

pub fn file_stamp(p: &Path) -> u64 {
    let mut h = DefaultHasher::new();
    file_sig(p, &mut h);
    h.finish()
}

/// Size+mtime of every .svg in content/figures (the trip JSON names the figure file and its version).
pub fn figures_stamp(content: &Path) -> u64 {
    let mut h = DefaultHasher::new();
    if let Ok(rd) = std::fs::read_dir(content.join("figures")) {
        let mut v: Vec<_> = rd.flatten().map(|e| e.path()).filter(|p| p.extension().map(|e| e == "svg").unwrap_or(false)).collect();
        v.sort();
        for p in v {
            file_sig(&p, &mut h);
        }
    }
    h.finish()
}

/// Version of a file for `?v=` (changes when its size or mtime changes).
pub fn file_v(p: &Path) -> Option<String> {
    let meta = std::fs::metadata(p).ok()?;
    let mut h = DefaultHasher::new();
    meta.len().hash(&mut h);
    meta.modified().ok().hash(&mut h);
    Some(format!("{:010x}", h.finish() & 0xff_ffff_ffff))
}

pub const DEFAULT_FIGURE: &str = "party-default.svg";

/// A figure file name the server may serve: one plain name ending in .svg.
pub fn figure_name_ok(n: &str) -> bool {
    crate::util::safe_name(n) && n.len() > 4 && n.ends_with(".svg")
}

fn vis_of(item: Option<&str>, parent_public: bool) -> bool {
    // public only if the parent is public AND the item says nothing or "public"; any other value (a typo,
    // "Guest", "friends") counts as guest, so a mistake never makes something public
    parent_public && matches!(item, None | Some("public"))
}

fn str_of<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(|x| x.as_str())
}

fn thin(points: &[Value], maxn: usize) -> Vec<Value> {
    if points.len() <= maxn {
        return points.to_vec();
    }
    let step = points.len() as f64 / maxn as f64;
    let mut out: Vec<Value> = (0..maxn).map(|i| points[(i as f64 * step) as usize].clone()).collect();
    out.push(points[points.len() - 1].clone());
    out
}

fn r4(v: &Value) -> Value {
    json!((v.as_f64().unwrap_or(0.0) * 10000.0).round() / 10000.0)
}

const VIDEO: [&str; 4] = ["mp4", "mov", "m4v", "webm"];
const IMAGE: [&str; 4] = ["jpg", "jpeg", "png", "webp"];

/// The film of a trip or of the plan, one summary video shown on top of the page.
pub struct Film {
    /// `{"src", "v", "poster", "vis"}` for the trip or plan JSON
    pub json: Value,
    /// file names in the folder a visitor may load (empty unless the film is public)
    pub public_files: Vec<String>,
}

/// The film in `dir` (a trip's `media/film/`, the plan's `plan/`), served under `url`: the first video there (a file
/// called film.* first), `poster.jpg` or `poster.png` beside it, and `film.json` `{"visibility": "public"}` to show it
/// to visitors. Without that it is for signed-in readers only: a film made with guest days must never leak.
pub fn film_in(dir: &Path, url: &str) -> Option<Film> {
    let mut names: Vec<String> = std::fs::read_dir(dir).ok()?.flatten().filter(|e| e.path().is_file())
        .filter_map(|e| e.file_name().into_string().ok()).filter(|n| crate::util::safe_name(n)).collect();
    names.sort_by_key(|n| (!n.starts_with("film."), n.clone()));
    let ext = |n: &str| n.rsplit_once('.').map(|(_, e)| e.to_lowercase()).unwrap_or_default();
    let video = names.iter().find(|n| VIDEO.contains(&ext(n).as_str()))?.clone();
    let poster = names.iter().find(|n| matches!(n.as_str(), "poster.jpg" | "poster.jpeg" | "poster.png")).cloned();
    let public = read_json(&dir.join("film.json")).map(|m| str_of(&m, "visibility") == Some("public")).unwrap_or(false);
    let json = json!({
        "src": format!("{url}/{video}"), "v": file_v(&dir.join(&video)),
        "poster": poster.as_ref().map(|p| format!("{url}/{p}?v={}", file_v(&dir.join(p)).unwrap_or_default())),
        "vis": if public { "public" } else { "guest" },
    });
    let public_files = if public { std::iter::once(video).chain(poster).collect() } else { vec![] };
    Some(Film { json, public_files })
}

pub fn build_trip(content: &Path, id: &str, cfg: &Value, stamp: u64) -> Result<TripData, String> {
    let tdir = content.join("trips").join(id);
    let t = read_json(&tdir.join("trip.json")).ok_or("trip.json missing or invalid")?;
    let default_vis = str_of(cfg, "visibility").unwrap_or("guest");
    let trip_public = match str_of(&t, "visibility") {
        Some("public") => true,
        None => default_vis == "public",
        _ => false,
    };

    let mut files: Vec<_> = std::fs::read_dir(tdir.join("entries"))
        .map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.extension().map(|e| e == "json").unwrap_or(false)).collect())
        .unwrap_or_default();
    files.sort();

    let base_cur = t.pointer("/costs/budget/currency").and_then(|c| c.as_str()).unwrap_or("CHF").to_string();
    let mut entries = vec![];
    let mut photo_ids = HashSet::new();
    let mut total = 0.0;
    for ep in files {
        let Some(e) = read_json(&ep) else { continue };
        if str_of(&e, "status").unwrap_or("published") != "published" {
            continue;
        }
        let slug = ep.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
        let day_public = vis_of(str_of(&e, "visibility").filter(|v| *v != "trip"), trip_public);
        let mut media = vec![];
        for m in e.get("media").and_then(|m| m.as_array()).cloned().unwrap_or_default() {
            let Some(src) = str_of(&m, "src") else { continue };
            let Some(rel) = src.strip_prefix("/media/") else { continue };
            let parts: Vec<&str> = rel.split('/').collect();
            if parts.len() != 3 || crate::util::safe_parts(rel).is_none() {
                continue;
            }
            let local = content.join("trips").join(parts[0]).join("media").join(parts[1]).join(parts[2]);
            let Ok(meta) = std::fs::metadata(&local) else { continue };
            let ext = local.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
            let kind = if VIDEO.contains(&ext.as_str()) {
                "video"
            } else if IMAGE.contains(&ext.as_str()) {
                "image"
            } else {
                continue;
            };
            let mut h = DefaultHasher::new();
            meta.len().hash(&mut h);
            meta.modified().ok().hash(&mut h);
            photo_ids.insert(format!("{slug}/{}", parts[2]));
            media.push(json!({
                "src": format!("media/{rel}"),
                "v": format!("{:010x}", h.finish() & 0xff_ffff_ffff),
                "type": kind,
                "caption": m.get("caption"),
                "w": m.get("width"), "h": m.get("height"),
                "vis": if vis_of(str_of(&m, "visibility").filter(|v| *v != "trip"), day_public) { "public" } else { "guest" },
            }));
        }
        let tr = e.get("translations").cloned().unwrap_or(json!({}));
        let en = tr.get("en").cloned().unwrap_or(json!({}));
        let transport = e.get("transport").cloned().filter(|v| !v.is_null()).or_else(|| {
            e.get("transportMode").filter(|v| !v.is_null()).map(|m| {
                json!({"mode": m, "from": e.get("transportFrom"), "to": e.get("transportTo")})
            })
        });
        let costs = e.get("costs").cloned().unwrap_or(json!([]));
        for c in costs.as_array().into_iter().flatten() {
            let cur = c.get("currency").and_then(|x| x.as_str()).unwrap_or(&base_cur);
            if cur == "CHF" {
                total += c.get("amount").and_then(|a| a.as_f64()).unwrap_or(0.0);
            }
        }
        let ll = e.get("coordinates").filter(|c| c.get("lat").is_some()).map(|c| json!([c["lat"], c["lng"]]));
        entries.push(json!({
            "id": slug, "date": e.get("date"), "time": e.get("time"), "tz": e.get("timezone"),
            "title": e.get("title"), "title_en": en.get("title"),
            "text": e.get("content").cloned().unwrap_or(json!("")), "text_en": en.get("content"),
            "place": e.get("location"), "country": e.get("country"), "cc": e.get("countryCode"),
            "ll": ll, "weather": e.get("weather"), "costs": costs, "transport": transport,
            "tags": e.get("tags").cloned().unwrap_or(json!([])),
            "vis": if day_public { "public" } else { "guest" },
            "media": media,
        }));
    }

    let track = read_json(&tdir.join("track.json")).map(|tj| {
        let segs: Vec<Value> = tj.get("segments").and_then(|s| s.as_array()).cloned().unwrap_or_default().iter().map(|s| {
            let pts: Vec<Value> = s.get("points").and_then(|p| p.as_array()).cloned().unwrap_or_default();
            let pts: Vec<Value> = thin(&pts, 120).iter().map(|p| json!([r4(&p[0]), r4(&p[1])])).collect();
            json!({"day": s.get("day"), "mode": s.get("mode"), "pts": pts})
        }).collect();
        Value::Array(segs)
    });

    let cover = str_of(&t, "cover").and_then(|c| c.strip_prefix("/media/")).map(|c| format!("media/{c}")).or_else(|| {
        entries.iter().flat_map(|e| e["media"].as_array().cloned().unwrap_or_default()).find(|m| m["type"] == "image").and_then(|m| m["src"].as_str().map(String::from))
    });
    let people: Vec<Value> = t.get("people").and_then(|p| p.as_array()).cloned().unwrap_or_default().iter().map(|p| {
        json!(str_of(p, "nickname").map(String::from).unwrap_or_else(|| str_of(p, "name").unwrap_or("").split(' ').next().unwrap_or("").to_string()))
    }).collect();
    let countries: std::collections::BTreeSet<String> = entries.iter().filter_map(|e| e["cc"].as_str().map(String::from)).collect();

    let mut trip = Map::new();
    trip.insert("id".into(), json!(id));
    for (k, src) in [("title", "title"), ("tagline", "tagline"), ("intro", "intro"), ("accent", "accent")] {
        trip.insert(k.into(), t.get(src).cloned().unwrap_or(Value::Null));
    }
    trip.insert("from".into(), t.pointer("/dates/from").cloned().unwrap_or(Value::Null));
    trip.insert("to".into(), t.pointer("/dates/to").cloned().unwrap_or(Value::Null));
    trip.insert("vis".into(), json!(if trip_public { "public" } else { "guest" }));
    trip.insert("cover".into(), json!(cover));
    trip.insert("people".into(), Value::Array(people));
    // costs paid before the trip (flights, hotels booked ahead): trip.json costs.items, shown apart from the days
    let booked: Vec<Value> = t.pointer("/costs/items").and_then(|i| i.as_array()).cloned().unwrap_or_default().iter()
        .filter(|c| c.get("amount").and_then(|a| a.as_f64()).is_some())
        .map(|c| json!({"label": c.get("label"), "amount": c["amount"], "category": c.get("category").cloned().unwrap_or(json!("other")), "currency": c.get("currency").and_then(|x| x.as_str()).unwrap_or(&base_cur)}))
        .collect();
    for c in &booked {
        if c["currency"] == "CHF" {
            total += c["amount"].as_f64().unwrap_or(0.0);
        }
    }
    trip.insert("budget".into(), t.pointer("/costs/budget").cloned().unwrap_or(Value::Null));
    trip.insert("booked".into(), Value::Array(booked));
    trip.insert("costTotalCHF".into(), json!((total * 100.0f64).round() / 100.0));
    trip.insert("countries".into(), json!(countries));
    trip.insert("entries".into(), Value::Array(entries));
    trip.insert("track".into(), track.unwrap_or(Value::Null));
    // the travellers: trip.json "figures" names a file in content/figures, else <id>.svg, else the default party
    let fdir = content.join("figures");
    let figure = str_of(&t, "figures").map(|f| f.trim_start_matches("figures/").to_string()).filter(|f| figure_name_ok(f))
        .into_iter().chain([format!("{id}.svg"), DEFAULT_FIGURE.to_string()])
        .find(|f| figure_name_ok(f) && fdir.join(f).is_file());
    trip.insert("figures".into(), match &figure {
        Some(f) => json!(format!("figures/{f}?v={}", file_v(&fdir.join(f)).unwrap_or_default())),
        None => Value::Null,
    });
    let film = film_in(&tdir.join("media").join("film"), &format!("media/{id}/film"));
    trip.insert("film".into(), film.as_ref().map(|f| f.json.clone()).unwrap_or(Value::Null));
    let full = Value::Object(trip);

    let public = trip_public.then(|| public_view(&full));
    let mut public_media = public.as_ref().map(media_set).unwrap_or_default();
    if public.as_ref().is_some_and(|p| !p["film"].is_null()) {
        public_media.extend(film.into_iter().flat_map(|f| f.public_files).map(|n| format!("{id}/film/{n}")));
    }
    let day_ids = full["entries"].as_array().into_iter().flatten().filter_map(|e| e["id"].as_str().map(String::from)).collect();
    Ok(TripData {
        stamp,
        guest_json: serde_json::to_string(&full).map_err(|e| e.to_string())?,
        public_json: public.as_ref().map(|p| serde_json::to_string(p).unwrap_or_default()),
        index_guest: index_row(&full, false),
        index_public: public.as_ref().map(|p| index_row(p, true)),
        public_media,
        day_ids,
        photo_ids,
        figure,
    })
}

/// What a visitor without a session gets: no costs, no budget, no guest-only days or photos, and nothing
/// derived from them (track pieces of guest days, their countries, a guest photo as cover).
fn public_view(t: &Value) -> Value {
    let guest_dates: HashSet<String> = t["entries"].as_array().into_iter().flatten().filter(|e| e["vis"] != "public").filter_map(|e| e["date"].as_str().map(String::from)).collect();
    let mut t = t.clone();
    let o = t.as_object_mut().unwrap();
    o.remove("budget");
    o.remove("costTotalCHF");
    o.remove("booked");
    if o.get("film").is_some_and(|f| f["vis"] != "public") {
        o.insert("film".into(), Value::Null);
    }
    if let Some(Value::Array(es)) = o.get_mut("entries") {
        es.retain(|e| e["vis"] == "public");
        for e in es.iter_mut() {
            let eo = e.as_object_mut().unwrap();
            eo.remove("costs");
            if let Some(Value::Array(ms)) = eo.get_mut("media") {
                ms.retain(|m| m["vis"] == "public");
            }
        }
    }
    let es = o["entries"].as_array().cloned().unwrap_or_default();
    // a track piece is public only when its date has a public entry and no guest entry: a guest entry on the
    // same date (a side trip) would otherwise show where it was through the route
    let days: HashSet<String> = es.iter().filter_map(|e| e["date"].as_str().map(String::from)).filter(|d| !guest_dates.contains(d)).collect();
    if let Some(Value::Array(segs)) = o.get_mut("track") {
        segs.retain(|s| s["day"].as_str().map(|d| days.contains(d)).unwrap_or(false));
    }
    let countries: std::collections::BTreeSet<String> = es.iter().filter_map(|e| e["cc"].as_str().map(String::from)).collect();
    o.insert("countries".into(), json!(countries));
    let images: Vec<String> = es.iter().flat_map(|e| e["media"].as_array().cloned().unwrap_or_default()).filter(|m| m["type"] == "image").filter_map(|m| m["src"].as_str().map(String::from)).collect();
    let cover_ok = o["cover"].as_str().map(|c| images.iter().any(|i| i == c)).unwrap_or(false);
    if !cover_ok {
        o.insert("cover".into(), json!(images.first()));
    }
    t
}

fn media_set(t: &Value) -> HashSet<String> {
    t["entries"].as_array().into_iter().flatten().flat_map(|e| e["media"].as_array().cloned().unwrap_or_default())
        .filter_map(|m| m["src"].as_str().and_then(|s| s.strip_prefix("media/")).map(String::from)).collect()
}

fn index_row(t: &Value, public: bool) -> Value {
    let es = t["entries"].as_array().cloned().unwrap_or_default();
    let lls: Vec<(f64, f64)> = es.iter().filter_map(|e| Some((e["ll"][0].as_f64()?, e["ll"][1].as_f64()?))).collect();
    let mut row = Map::new();
    for k in ["id", "title", "tagline", "from", "to", "cover", "countries", "people", "vis"] {
        row.insert(k.into(), t[k].clone());
    }
    if !public {
        row.insert("costTotalCHF".into(), t["costTotalCHF"].clone());
        row.insert("budget".into(), t["budget"].clone());
    }
    row.insert("days".into(), json!(es.len()));
    row.insert("photos".into(), json!(es.iter().map(|e| e["media"].as_array().map(|m| m.len()).unwrap_or(0)).sum::<usize>()));
    row.insert("center".into(), center_of(&lls).map_or(Value::Null, |c| json!([c.0, c.1])));
    // an empty list (every piece was a guest day) is no track: do not hint that one exists
    row.insert("hasTrack".into(), json!(t["track"].as_array().map(|a| !a.is_empty()).unwrap_or(false)));
    let route = route_of(t);
    if route.len() > 1 {
        row.insert("route".into(), json!(route));
    }
    Value::Object(row)
}

/// Where a trip happened, for its pin on the map of all trips: the middle of the busiest cluster of days. Every
/// day counts, so seven days in Vemdalen outweigh the one photo taken at the home airport before the flight
/// (PER-54); days more than 500 km from the busiest one are left out.
pub fn center_of(lls: &[(f64, f64)]) -> Option<(f64, f64)> {
    let km = |a: (f64, f64), b: (f64, f64)| crate::api::haversine_m(a, b) / 1000.0;
    let best = *lls.iter().max_by_key(|a| lls.iter().filter(|b| km(**a, **b) < 300.0).count())?;
    let near: Vec<(f64, f64)> = lls.iter().copied().filter(|b| km(best, *b) < 500.0).collect();
    let mid = |f: fn(&(f64, f64)) -> f64| {
        let (lo, hi) = near.iter().map(f).fold((f64::MAX, f64::MIN), |(lo, hi), x| (lo.min(x), hi.max(x)));
        ((lo + hi) / 2.0 * 1e4).round() / 1e4
    };
    Some((mid(|p| p.0), mid(|p| p.1)))
}

/// A thin line through the trip for the trip list and the map of earlier trips: per date the track pieces of
/// that date, else the places of its entries; simplified (Douglas-Peucker, ~1 km) to at most ROUTE_MAX points,
/// rounded to 3 decimals. Built from the view it is given, so a visitor's line has public days only.
pub const ROUTE_MAX: usize = 40;
pub fn route_of(t: &Value) -> Vec<[f64; 2]> {
    let pt = |v: &Value| Some([v[0].as_f64()?, v[1].as_f64()?]).filter(|p| p[0].abs() <= 90.0 && p[1].abs() <= 180.0);
    let mut by_date: std::collections::BTreeMap<String, (Vec<[f64; 2]>, Vec<(String, [f64; 2])>)> = Default::default();
    for s in t["track"].as_array().into_iter().flatten() {
        let d = s["day"].as_str().unwrap_or("").to_string();
        by_date.entry(d).or_default().0.extend(s["pts"].as_array().into_iter().flatten().filter_map(pt));
    }
    for e in t["entries"].as_array().into_iter().flatten() {
        let Some(p) = pt(&e["ll"]) else { continue };
        let d = e["date"].as_str().unwrap_or("").to_string();
        by_date.entry(d).or_default().1.push((e["time"].as_str().unwrap_or("").to_string(), p));
    }
    let mut pts: Vec<[f64; 2]> = vec![];
    for (_, (track, mut places)) in by_date {
        if !track.is_empty() {
            pts.extend(track);
        } else {
            places.sort_by(|a, b| a.0.cmp(&b.0));
            pts.extend(places.into_iter().map(|p| p.1));
        }
    }
    pts.dedup();
    let mut eps = 0.01;
    let mut out = simplify(&pts, eps);
    while out.len() > ROUTE_MAX {
        eps *= 2.0;
        out = simplify(&pts, eps);
    }
    let r3 = |x: f64| (x * 1000.0).round() / 1000.0;
    let mut out: Vec<[f64; 2]> = out.into_iter().map(|p| [r3(p[0]), r3(p[1])]).collect();
    out.dedup();
    out
}

fn simplify(p: &[[f64; 2]], eps: f64) -> Vec<[f64; 2]> {
    if p.len() < 3 {
        return p.to_vec();
    }
    let (a, b) = (p[0], p[p.len() - 1]);
    let dist = |q: [f64; 2]| {
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let l2 = dx * dx + dy * dy;
        if l2 == 0.0 {
            return ((q[0] - a[0]).powi(2) + (q[1] - a[1]).powi(2)).sqrt();
        }
        let u = (((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2).clamp(0.0, 1.0);
        ((q[0] - a[0] - u * dx).powi(2) + (q[1] - a[1] - u * dy).powi(2)).sqrt()
    };
    let (i, d) = p[1..p.len() - 1].iter().enumerate().map(|(i, q)| (i + 1, dist(*q))).fold((0, -1.0), |m, x| if x.1 > m.1 { x } else { m });
    if d <= eps {
        return vec![a, b];
    }
    let mut l = simplify(&p[..=i], eps);
    l.pop();
    l.extend(simplify(&p[i..], eps));
    l
}

// ---------- the plan of the next big trip (content/plan.json) ----------

pub struct PlanData {
    /// the plan for a signed-in reader, None when there is no usable plan
    pub guest: Option<String>,
    /// the plan for a visitor, None when it is guest-only (or missing)
    pub public: Option<String>,
    /// files in content/plan/ a visitor may load (the film and its poster when both plan and film are public)
    pub public_files: Vec<String>,
}

const STOP_KEYS: [&str; 14] = ["c", "n", "n_en", "lat", "lon", "d", "from", "to", "tx", "tn", "rain", "sun", "note", "note_en"];
const OPTION_KEYS: [&str; 14] = ["c", "n", "n_en", "lat", "lon", "from", "to", "when", "when_en", "why", "why_en", "tx", "tn", "rain"];

/// content/plan.json: `{"visibility": "public"|"guest", "stops": [...], "options": [...]}` or a bare list of stops.
/// Visibility like a trip (missing: config `visibility`, default guest; any other value: guest). A stop or option
/// with its own `visibility` other than `public` is left out for visitors. Only the known fields are passed on.
pub fn build_plan(p: &Path, cfg: &Value) -> PlanData {
    let none = PlanData { guest: None, public: None, public_files: vec![] };
    let Some(v) = read_json(p) else { return none };
    let (meta, stops, options) = match &v {
        Value::Array(a) => (json!({}), a.clone(), vec![]),
        Value::Object(o) => (v.clone(), o.get("stops").and_then(|s| s.as_array()).cloned().unwrap_or_default(), o.get("options").and_then(|s| s.as_array()).cloned().unwrap_or_default()),
        _ => return none,
    };
    let default_vis = str_of(cfg, "visibility").unwrap_or("guest");
    let public = match str_of(&meta, "visibility") {
        Some("public") => true,
        None => default_vis == "public",
        _ => false,
    };
    let clean = |items: &[Value], keys: &[&str], public_only: bool| -> Vec<Value> {
        items.iter().filter(|i| i.is_object() && i["lat"].is_number() && i["lon"].is_number())
            .filter(|i| !public_only || matches!(str_of(i, "visibility"), None | Some("public")))
            .map(|i| Value::Object(keys.iter().filter_map(|k| i.get(*k).map(|x| (k.to_string(), x.clone()))).collect()))
            .collect()
    };
    // the film of the planned trip lives in content/plan/, not in plan.json: travel-budget site-plan rewrites that file
    let film = p.parent().and_then(|d| film_in(&d.join("plan"), "media/plan"));
    let view = |public_only: bool| {
        let s = clean(&stops, &STOP_KEYS, public_only);
        let f = film.as_ref().filter(|f| !public_only || !f.public_files.is_empty()).map(|f| f.json.clone());
        (!s.is_empty()).then(|| json!({"vis": if public { "public" } else { "guest" }, "stops": s, "options": clean(&options, &OPTION_KEYS, public_only), "film": f}).to_string())
    };
    let public_v = if public { view(true) } else { None };
    let public_files = if public_v.is_some() { film.as_ref().map(|f| f.public_files.clone()).unwrap_or_default() } else { vec![] };
    PlanData { guest: view(false), public: public_v, public_files }
}

pub fn build_index(cfg: &Value, rows: Vec<&Value>, plan: bool) -> String {
    let mut rows: Vec<Value> = rows.into_iter().cloned().collect();
    rows.sort_by(|a, b| b["from"].as_str().unwrap_or("").cmp(a["from"].as_str().unwrap_or("")));
    serde_json::to_string(&json!({
        "title": cfg.get("title"), "tagline": cfg.get("tagline"),
        "locales": cfg.get("languages").or_else(|| cfg.get("locales")),
        "currency": cfg.get("currency").or_else(|| cfg.get("baseCurrency")), "plan": plan, "trips": rows
    })).unwrap_or_default()
}
