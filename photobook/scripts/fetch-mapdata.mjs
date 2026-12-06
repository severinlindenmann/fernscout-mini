// Map data for route and title maps (borders, rivers, parks, peaks, place names).
// Too big for git (~17 MB), so it is fetched once from the public Fernscout repo at a
// fixed commit and checked against its hash. Without it books still build; maps just
// have no basemap under the route. Run: npm run mapdata
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const COMMIT = "8cb0c728ac7cc5915d08650310381c25e7ee1a43";
const BASE = `https://raw.githubusercontent.com/severinlindenmann/fernscout/${COMMIT}/lib/`;
const FILES = {
  "ingest/data/places.bin.gz": "4e71993358e221e1a3b9315326e623a1322d08e818f9b8d93fc20faa1ae1c002",
  "mapdata/basemap.json.gz": "fd8df07c6afad5c8e4b58024aaeff20499993838972f8238435f15dd8b1f3782",
  "mapdata/hydro-world.json.gz": "9ac9dd85acbcd4cf5f5723fa4bb6df0ac6c5d57487be12e0d243c0080e98d77f",
  "mapdata/parks-world.json.gz": "cebde1241ff57c8a0801d2cb62e5395211f3e593fba1ab984fab2cf8d34bc00b",
  "mapdata/peaks.bin.gz": "c1dc8a4dc907563b3cb06daa0d8084298c50220b9e4fa24ef07dc152d4f37483",
};

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "app");
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

for (const [file, want] of Object.entries(FILES)) {
  const dest = path.join(appDir, file);
  if (fs.existsSync(dest) && sha(fs.readFileSync(dest)) === want) continue;
  const res = await fetch(BASE + file);
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (sha(buf) !== want) throw new Error(`${file}: hash does not match`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
  console.log(`fetched ${file} (${(buf.length / 1e6).toFixed(1)} MB)`);
}
