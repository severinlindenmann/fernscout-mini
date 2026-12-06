// Writes example/trip/: a standard photo folder with generated pictures (colour
// gradients with a label, nothing real), for tests and for trying the skill.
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

async function picture(file, label, hue, portrait) {
  const [w, h] = portrait ? [1500, 2000] : [2000, 1500];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue},55%,62%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360},45%,28%)"/>
    </linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <circle cx="${w * 0.7}" cy="${h * 0.35}" r="${Math.min(w, h) * 0.12}" fill="hsl(${(hue + 180) % 360},60%,75%)"/>
    <text x="80" y="${h - 100}" font-family="Helvetica" font-size="110" fill="white">${label}</text>
  </svg>`;
  await sharp(Buffer.from(svg)).jpeg({ quality: 70 }).toFile(file);
}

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
for (const [d, day] of days.entries()) {
  for (let i = 0; i < day.n; i++) {
    const file = `IMG_${String(d * 10 + i + 1).padStart(4, "0")}.jpg`;
    await picture(path.join(root, "photos", file), `Day ${d + 1} · ${i + 1}`, day.hue + i * 12, i === 2);
    photos.push({
      file,
      taken: `${day.date}T${String(9 + i * 2).padStart(2, "0")}:15:00+02:00`,
      lat: day.place[0] + i * 0.002,
      lng: day.place[1] + i * 0.002,
      ...(i === 0 ? { favorite: true } : {}),
    });
  }
}
fs.writeFileSync(path.join(root, "photos.json"), JSON.stringify(photos, null, 2) + "\n");
console.log(`wrote ${photos.length} pictures to ${root}`);
