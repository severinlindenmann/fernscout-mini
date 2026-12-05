//! The one-line summary of a sync, as on the mockup's sync sheet and in the plan:
//! "2 neue Tage, 33 Fotos, Einstellungen geändert · 35 Dateien · 28 MB · 41 s".
use serde_json::{json, Value};

#[derive(Default, Debug, Clone, PartialEq)]
pub struct Counts {
    pub trips_new: usize,
    pub trips_changed: usize,
    pub days_new: usize,
    pub days_changed: usize,
    pub photos: usize,
    pub videos: usize,
    pub routes: usize,
    pub settings: bool,
    pub guests: bool,
    pub plan: bool,
    pub figures: usize,
    pub logs: usize,
    pub other: usize,
}

const VIDEO: [&str; 4] = ["mp4", "mov", "m4v", "webm"];
const IMAGE: [&str; 7] = ["jpg", "jpeg", "png", "webp", "heic", "heif", "gif"];

fn ext(p: &str) -> String {
    p.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default()
}

impl Counts {
    /// One file going up; `new` = the server does not have it yet.
    pub fn add(&mut self, path: &str, new: bool) {
        let parts: Vec<&str> = path.split('/').collect();
        match parts.as_slice() {
            ["config.json"] => self.settings = true,
            ["guests.json"] => self.guests = true,
            ["plan.json"] => self.plan = true,
            ["gps" | "weather", ..] => self.logs += 1,
            ["figures", ..] => self.figures += 1,
            ["trips", _, "trip.json"] => {
                if new { self.trips_new += 1 } else { self.trips_changed += 1 }
            }
            ["trips", _, "track.json"] => self.routes += 1,
            ["trips", _, "entries", f] if f.ends_with(".json") => {
                if new { self.days_new += 1 } else { self.days_changed += 1 }
            }
            ["trips", _, "media", ..] if IMAGE.contains(&ext(path).as_str()) => self.photos += 1,
            ["trips", _, "media", ..] if VIDEO.contains(&ext(path).as_str()) => self.videos += 1,
            _ => self.other += 1,
        }
    }

    pub fn is_empty(&self) -> bool {
        *self == Counts::default()
    }

    pub fn to_json(&self) -> Value {
        json!({"tripsNew": self.trips_new, "tripsChanged": self.trips_changed, "daysNew": self.days_new, "daysChanged": self.days_changed,
               "photos": self.photos, "videos": self.videos, "routes": self.routes, "settings": self.settings, "guests": self.guests, "plan": self.plan,
               "figures": self.figures, "logs": self.logs, "other": self.other})
    }

    /// "2 neue Tage, 33 Fotos, Einstellungen geändert"
    pub fn words(&self, de: bool) -> String {
        let mut w: Vec<String> = vec![];
        let n = |k: usize, one: &str, many: &str| format!("{k} {}", if k == 1 { one } else { many });
        if self.trips_new > 0 {
            w.push(if de { n(self.trips_new, "neue Reise", "neue Reisen") } else { n(self.trips_new, "new trip", "new trips") });
        }
        if self.days_new > 0 {
            w.push(if de { n(self.days_new, "neuer Tag", "neue Tage") } else { n(self.days_new, "new day", "new days") });
        }
        if self.days_changed > 0 {
            w.push(if de { n(self.days_changed, "Tag geändert", "Tage geändert") } else { n(self.days_changed, "day changed", "days changed") });
        }
        if self.photos > 0 {
            w.push(if de { n(self.photos, "Foto", "Fotos") } else { n(self.photos, "photo", "photos") });
        }
        if self.videos > 0 {
            w.push(if de { n(self.videos, "Video", "Videos") } else { n(self.videos, "video", "videos") });
        }
        if self.trips_changed > 0 {
            w.push(if de { n(self.trips_changed, "Reise geändert", "Reisen geändert") } else { n(self.trips_changed, "trip changed", "trips changed") });
        }
        if self.routes > 0 {
            w.push(if de { n(self.routes, "Route", "Routen") } else { n(self.routes, "route", "routes") });
        }
        if self.settings {
            w.push(if de { "Einstellungen geändert".into() } else { "config changed".into() });
        }
        if self.guests {
            w.push(if de { "Gästeliste geändert".into() } else { "guest list changed".into() });
        }
        if self.plan {
            w.push(if de { "Reiseplan geändert".into() } else { "trip plan changed".into() });
        }
        if self.figures > 0 {
            w.push(if de { n(self.figures, "Figur", "Figuren") } else { n(self.figures, "figure", "figures") });
        }
        if self.logs > 0 {
            w.push(if de { "GPS und Wetter".into() } else { "GPS and weather".into() });
        }
        if self.other > 0 {
            w.push(if de { n(self.other, "weitere Datei", "weitere Dateien") } else { n(self.other, "other file", "other files") });
        }
        w.join(", ")
    }
}

/// 28 MB, 3.4 MB, 120 KB
pub fn size(b: u64, de: bool) -> String {
    let mb = b as f64 / 1_048_576.0;
    let s = if b < 1_048_576 {
        format!("{} KB", ((b as f64 / 1024.0).ceil() as u64).max(if b > 0 { 1 } else { 0 }))
    } else if mb < 10.0 {
        format!("{mb:.1} MB")
    } else {
        format!("{} MB", mb.round() as u64)
    };
    if de { s.replace('.', ",") } else { s }
}

pub fn duration(secs: f64) -> String {
    let s = secs.round() as u64;
    if s < 60 { format!("{s} s") } else { format!("{} min {} s", s / 60, s % 60) }
}

pub fn files(n: usize, de: bool) -> String {
    match (n, de) {
        (1, true) => "1 Datei".into(),
        (_, true) => format!("{n} Dateien"),
        (1, false) => "1 file".into(),
        (_, false) => format!("{n} files"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mockup_line() {
        let mut c = Counts::default();
        c.add("trips/t/entries/2026-11-04-a.json", true);
        c.add("trips/t/entries/2026-11-05-b.json", true);
        for i in 0..33 {
            c.add(&format!("trips/t/media/d/p{i}.JPG"), true);
        }
        c.add("config.json", false);
        assert_eq!(c.words(true), "2 neue Tage, 33 Fotos, Einstellungen geändert");
        assert_eq!(c.words(false), "2 new days, 33 photos, config changed");
        assert_eq!(size(28 * 1_048_576 + 1000, true), "28 MB");
        assert_eq!(size(3_565_158, true), "3,4 MB");
        assert_eq!(size(2048, false), "2 KB");
        assert_eq!(duration(41.2), "41 s");
        assert_eq!(duration(125.0), "2 min 5 s");
    }

    #[test]
    fn kinds() {
        let mut c = Counts::default();
        c.add("trips/t/trip.json", true);
        c.add("trips/t/track.json", false);
        c.add("trips/t/entries/x.json", false);
        c.add("trips/t/media/d/v.mov", true);
        c.add("gps/2026-11.jsonl", false);
        c.add("figures/a.json", true);
        c.add("guests.json", false);
        c.add("trips/t/notes.txt", true);
        assert_eq!(c.words(false), "1 new trip, 1 day changed, 1 video, 1 route, guest list changed, 1 figure, GPS and weather, 1 other file");
    }
}
