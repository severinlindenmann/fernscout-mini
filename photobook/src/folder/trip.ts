import fs from "node:fs";
import path from "node:path";
import { paragraphsOf } from "../engine/text.ts";
import { parseBookMeta } from "./format.ts";
import { byTime, measure, type FolderPhoto, type PhotoFolder } from "./read.ts";

/**
 * A fernscout-mini trip read as a photo folder, so one trip and a folder from
 * the iCloud exporter go down the same path. Read the same way the server's
 * `content.rs` reads it: published entries only, media under
 * `trips/<trip>/media/<day>/<file>`, people's nickname or first name.
 *
 * Photo `file`s are relative to the trip folder ("media/<day>/<file>"); the
 * skill's own work goes to `trips/<trip>/.photobook/`, which the server never
 * serves.
 */

type Json = Record<string, unknown>;

const readJson = (file: string): Json | null => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Json;
  } catch {
    return null;
  }
};
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export async function readTrip(content: string, tripId: string, language?: string): Promise<PhotoFolder> {
  const dir = path.join(content, "trips", tripId);
  const trip = readJson(path.join(dir, "trip.json"));
  if (!trip) throw new Error(`${dir}/trip.json is missing or not JSON`);
  const config = readJson(path.join(content, "config.json")) ?? {};
  const locales = Array.isArray(config.locales) ? (config.locales as string[]) : ["de"];
  const lang = language ?? locales[0] ?? "de";
  const translated = (e: Json, key: "title" | "content" | "tagline" | "intro"): string | undefined => {
    if (lang !== locales[0]) {
      const t = (e.translations as Record<string, Json> | undefined)?.[lang];
      if (t && str(t[key])) return str(t[key]);
    }
    return str(e[key]);
  };

  const dates = (trip.dates ?? {}) as Json;
  const people = Array.isArray(trip.people) ? (trip.people as Json[]) : [];
  const book = parseBookMeta({
    kind: "trip",
    title: translated(trip, "title") ?? tripId,
    subtitle: translated(trip, "tagline"),
    start: str(dates.from),
    end: str(dates.to),
    names: people.map((p) => str(p.nickname) ?? (str(p.name) ?? "").split(" ")[0]).filter(Boolean),
    language: ["de", "en", "hu"].includes(lang) ? lang : "en",
    cover: str(trip.cover)?.replace(/^\/media\/[^/]+\//, "media/"),
  });

  const photos: FolderPhoto[] = [];
  const problems: PhotoFolder["problems"] = [];
  const days: NonNullable<PhotoFolder["days"]> = {};
  const entriesDir = path.join(dir, "entries");
  const files = fs.existsSync(entriesDir) ? fs.readdirSync(entriesDir).filter((f) => f.endsWith(".json")).sort() : [];
  for (const name of files) {
    const e = readJson(path.join(entriesDir, name));
    if (!e || (str(e.status) ?? "published") !== "published") continue;
    const date = str(e.date);
    if (!date) continue;
    const slug = name.replace(/\.json$/, "");
    const coords = (e.coordinates ?? {}) as Json;
    const lat = typeof coords.lat === "number" ? coords.lat : undefined;
    const lng = typeof coords.lng === "number" ? coords.lng : undefined;
    const text = paragraphsOf(translated(e, "content") ?? "");
    const title = translated(e, "title") ?? "";
    const day = days[date];
    if (!day) {
      const mode = str(e.transportMode);
      days[date] = {
        title,
        location: str(e.location),
        country: str(e.country),
        countryCode: str(e.countryCode),
        lat,
        lng,
        paragraphs: text,
        transport: mode ? { mode, from: str(e.transportFrom) ?? "", to: str(e.transportTo) ?? "" } : undefined,
      };
    } else {
      // A second entry on one day: its title leads its own paragraph, as Fernscout did.
      day.paragraphs.push(...(text.length ? [`${title} — ${text.join(" ")}`] : []));
    }

    const time = str(e.time) ?? "12:00";
    const media = Array.isArray(e.media) ? (e.media as Json[]) : [];
    media.forEach((m, i) => {
      const src = str(m.src);
      if (!src || (m.type && m.type !== "image")) return;
      const parts = src.replace(/^\/media\//, "").split("/");
      if (parts.length !== 3 || parts[0] !== tripId || parts.some((p) => p === ".." || !p)) {
        problems.push({ file: src, problem: "media path is not /media/<trip>/<day>/<file>" });
        return;
      }
      const file = `media/${parts[1]}/${parts[2]}`;
      if (!/\.jpe?g$/i.test(file)) {
        problems.push({ file, problem: "not a JPEG" });
        return;
      }
      if (!fs.existsSync(path.join(dir, file))) {
        problems.push({ file, problem: "listed in the entry but missing on disk" });
        return;
      }
      const width = typeof m.width === "number" ? m.width : 0;
      const height = typeof m.height === "number" ? m.height : 0;
      photos.push({
        file,
        width,
        height,
        // Entries carry one time; keep the entry's photo order inside it.
        taken: `${date}T${time}:${String(Math.min(i, 59)).padStart(2, "0")}`,
        timeApprox: true,
        lat,
        lng,
        caption: str(m.caption),
        entry: slug,
      });
    });
  }
  const measured: FolderPhoto[] = [];
  for (const p of photos) {
    if (p.width && p.height) {
      measured.push(p);
      continue;
    }
    const size = await measure(path.join(dir, p.file));
    if (size) measured.push({ ...p, ...size });
    else problems.push({ file: p.file, problem: "could not be read as an image" });
  }
  measured.sort(byTime);
  return { dir, book, photos: measured, problems, days };
}
