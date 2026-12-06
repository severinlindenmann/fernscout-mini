// Writes example/trip/ and example/wedding/: standard photo folders with generated
// pictures (shapes on colour gradients, nothing real), for tests and for trying
// the skill. The trip, besides twelve distinct pictures, holds what the clean-up
// must catch: a burst pair (IMG_0005), a screenshot (IMG_0016) and a blurred
// frame (IMG_0024). The wedding is one day, morning to night, with a dedication.
// Run: node scripts/make-example.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "example", "trip");
const days = [
  { date: "2026-08-14", place: [46.948, 7.447], hue: 20, n: 4 }, // Bern
  { date: "2026-08-15", place: [46.758, 7.628], hue: 150, n: 5 }, // Thun
  { date: "2026-08-16", place: [46.686, 7.863], hue: 220, n: 3 }, // Interlaken
];

// A small seeded generator, so the pictures are the same on every run.
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

function svgFor(label, hue, portrait, shift = 0) {
  const [w, h] = portrait ? [1500, 2000] : [2000, 1500];
  const shapes = Array.from({ length: 9 }, () => {
    const x = rand() * w, y = rand() * h, r = 60 + rand() * 260, c = Math.floor(rand() * 360);
    return rand() < 0.5
      ? `<circle cx="${x + shift}" cy="${y}" r="${r}" fill="hsl(${c},55%,${35 + rand() * 40}%)"/>`
      : `<rect x="${x + shift}" y="${y}" width="${r * 1.6}" height="${r}" fill="hsl(${c},45%,${30 + rand() * 45}%)"/>`;
  }).join("");
  const angle = Math.floor(rand() * 4);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs><linearGradient id="g" x1="${angle & 1}" y1="0" x2="${1 - (angle & 1)}" y2="1">
      <stop offset="0" stop-color="hsl(${hue},55%,62%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360},45%,28%)"/>
    </linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>${shapes}
    <text x="80" y="${h - 100}" font-family="Helvetica" font-size="110" fill="white">${label}</text>
  </svg>`;
}

const write = (file, svg, blur) => {
  let img = sharp(Buffer.from(svg));
  if (blur) img = img.blur(blur);
  return img.jpeg({ quality: 70 }).toFile(path.join(root, "photos", file));
};

fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(path.join(root, "photos"), { recursive: true });
fs.writeFileSync(
  path.join(root, "book.json"),
  JSON.stringify(
    { version: 1, kind: "trip", title: "Example trip", subtitle: "Three days, generated pictures", names: ["Alex", "Sam"], language: "en", timezone: "Europe/Zurich" },
    null,
    2,
  ) + "\n",
);
const photos = [];
const at = (day, hour, minute, second = 0) =>
  `${day.date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}+02:00`;
for (const [d, day] of days.entries()) {
  for (let i = 0; i < day.n; i++) {
    const file = `IMG_${String(d * 10 + i + 1).padStart(4, "0")}.jpg`;
    const keepSeed = seed;
    const svg = svgFor(`Day ${d + 1} · ${i + 1}`, day.hue + i * 12, i === 2);
    await write(file, svg);
    const meta = { file, taken: at(day, 9 + i * 2, 15), lat: day.place[0] + i * 0.002, lng: day.place[1] + i * 0.002 };
    photos.push(i === 0 ? { ...meta, favorite: true } : meta);
    if (d === 0 && i === 3) {
      // The next frame of a burst: one second later, the same scene moved a little.
      seed = keepSeed;
      await write("IMG_0005.jpg", svgFor(`Day ${d + 1} · ${i + 1}`, day.hue + i * 12, false, 25));
      photos.push({ ...meta, file: "IMG_0005.jpg", taken: at(day, 9 + i * 2, 15, 1) });
    }
  }
}
// A phone screenshot: a screen's size, no camera, no place.
await sharp({ create: { width: 1170, height: 2532, channels: 3, background: "#f2f2f7" } })
  .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1170" height="2532"><rect y="300" width="1170" height="160" fill="#fff"/><text x="60" y="400" font-size="60" font-family="Helvetica">Ticket 14:32 Thun - Interlaken</text></svg>`) }])
  .jpeg({ quality: 70 })
  .toFile(path.join(root, "photos", "IMG_0016.jpg"));
photos.push({ file: "IMG_0016.jpg", taken: at(days[1], 18, 2) });
// A frame taken while the camera moved: heavily blurred.
await write("IMG_0024.jpg", svgFor("Day 3 · blurred", 240, false), 14);
photos.push({ file: "IMG_0024.jpg", taken: at(days[2], 16, 40), lat: days[2].place[0], lng: days[2].place[1] });

photos.sort((a, b) => (a.taken < b.taken ? -1 : 1));
fs.writeFileSync(path.join(root, "photos.json"), JSON.stringify(photos, null, 2) + "\n");
console.log(`wrote ${photos.length} pictures to ${root}`);

// The wedding: moments by the clock, a venue without GPS, a dedication.
const wedding = path.join(root, "..", "wedding");
fs.rmSync(wedding, { recursive: true, force: true });
fs.mkdirSync(path.join(wedding, "photos"), { recursive: true });
fs.writeFileSync(
  path.join(wedding, "book.json"),
  JSON.stringify(
    { version: 1, kind: "wedding", title: "Our wedding", names: ["Alex", "Sam"], language: "en", place: "Example Castle", dedication: "For our families, who made the day." },
    null,
    2,
  ) + "\n",
);
const day = "2027-06-12";
// [time, how many]: getting ready, ceremony, photos and drinks, dinner, party.
const moments = [["09:30", 3], ["13:00", 4], ["15:40", 3], ["18:45", 3], ["22:30", 3]];
const shots = [];
let n = 1;
for (const [m, [time, count]] of moments.entries()) {
  for (let i = 0; i < count; i++) {
    const file = `IMG_${String(100 + n).padStart(4, "0")}.jpg`;
    await sharp(Buffer.from(svgFor(`Moment ${m + 1} · ${i + 1}`, 30 + m * 60 + i * 9, i === 1))).jpeg({ quality: 70 }).toFile(path.join(wedding, "photos", file));
    const [h, min] = time.split(":").map(Number);
    const at = new Date(Date.UTC(2027, 5, 12, h, min + i * 6));
    shots.push({ file, taken: `${day}T${at.toISOString().slice(11, 19)}+02:00`, ...(i === 0 && m === 1 ? { favorite: true } : {}) });
    n++;
  }
}
fs.writeFileSync(path.join(wedding, "photos.json"), JSON.stringify(shots, null, 2) + "\n");
console.log(`wrote ${shots.length} pictures to ${wedding}`);
