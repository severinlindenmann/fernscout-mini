# photobook

The print engine for photobooks: Gelato sizes and prices, the page planner and its page rules, cover and spine
geometry, the print PDF (PDF/X readiness), the HTML preview, route and title maps, and the Gelato quote and draft
order. A small TypeScript tool beside the Rust server; the photobook skill in `skills/` drives it.

Carried over from Fernscout, not rewritten (decision in PER-81 / PER-83): it holds what the test prints taught.

## Run

```bash
. /Volumes/2TB_M2/Personal/tools/env.sh   # Node 24+ on BATTLEBOX
cd photobook
npm install
npm test          # fetches the map data once (see below), then vitest
npm run typecheck
npm run photobook -- clean example/trip     # "15 photos -> 12 candidates (1 blurry, 1 burst frames, 1 screenshots)"
npm run photobook -- keep example/trip photos/IMG_0016.jpg   # bring a left-out photo back
npm run photobook -- ai-ok example/trip --note "<where the owner said yes>"   # once per book
npm run photobook -- describe example/trip --helper   # description tasks for the helper (subscription), then describe-import
npm run photobook -- story example/trip --helper      # the story task, then story-import
# (without --helper: the same through the API, needs ~/.config/photobook/anthropic.key)
npm run photobook -- edit example/trip --port 8796 --link-host battlebox.nb.severin.io --ticket PER-n   # the editor
npm run photobook -- prepare-order example/trip   # build, check and price the order; nothing is sent
npm run photobook -- build example/trip     # PDFs, preview.html and report.json in example/trip/.photobook/book/
```

The input is the **standard photo folder**: `docs/photo-folder.md` (book.json, photos/, photos.json). A
fernscout-mini trip works too: `npm run photobook -- build --trip <content-dir> <trip-id>`.

## Folders

| Folder | What |
|---|---|
| `src/engine/` | the print engine, file names as in Fernscout's `paid/photobook/lib/photobook/` |
| `src/engine/pdf.ts`, `truetype.ts` | the minimal PDF writer and font subsetter (Fernscout `paid/printOrder/lib/postcard/`) |
| `src/engine/postcardSpec.ts` | the millimetre unit `mm` the sizes use (Fernscout `paid/postcard/lib/postcard/spec.ts`) |
| `src/engine/select.ts` | which photos are printed: screenshots, documents, dark, too small, near-duplicates (from Fernscout `source.ts`) |
| `src/engine/print-fonts/` | Liberation Sans, embedded in every PDF (SIL OFL, see its `LICENSE`) |
| `src/folder/` | the standard photo folder: format checks, reader, fernscout-mini trip reader, and the book input (`toBookSource`) |
| `src/cleanup/` | the clean-up: measures each photo once (hash, brightness, flatness, sharpness, camera) into `.photobook/facts.json` and a small preview, then Fernscout's rules plus bursts and blur; result in `.photobook/cleanup.json`, kept photos in `.photobook/keep.json` |
| `src/ai/` | AI descriptions (Haiku, on previews, kept by image hash in `.photobook/described.json`) and the story (Sonnet, `.photobook/story.json`); every call checked against a cost limit per book (`.photobook/ai-cost.json`, default $1, `--limit`). `claude.ts` is the only file that talks to the API; key from `ANTHROPIC_API_KEY` or `~/.config/photobook/anthropic.key` |
| `src/ai/helper.ts` | the AI steps on the owner's subscription: tasks out to `.photobook/helper/`, the helper's answers checked against the same schemas and kept in the same files |
| `src/assemble.ts` | puts the folder, clean-up, descriptions and story together into the book input |
| `src/design.ts` | the helper's own designs: any engine option in `.photobook/designs/<name>.json`, checked against the option rules and Gelato's sizes; `design.json` is the one that prints (kind defaults, then design, then the owner's size and cover). CLI `design options|list|add|use`, `build --design <name>` |
| `src/engine/free.ts` | the free layout: a design's `layout` places every photo, text, colour field, line and map (the trip's route, filled countries) on each page and cover panel in mm; `planBook` turns it into `free` pages padded to Gelato's count with the cover sheet measured for it, so render, preview, price and check stay one book. `build --preview` makes a light PDF from the small previews. `layoutText` measures every text once for the PDF, the preview and `design lint` (collisions, lines through text, hidden text, safe area, gutter, lone words, repeated or soft photos) |
| `src/editor/`, `editor/` | the book editor: a small server per book (`server.ts`, token in the link, then a cookie) and its page (`editor/`). The pages are the engine's own preview; edits (remove, bring back, move, order, swap, captions, chapter titles, size, cover) go to `.photobook/edits.json` on top of the steps; live Gelato price; "ask for a change" wakes the ticket. On BATTLEBOX use a port 8796-8799 on 127.0.0.1: Management's forwarder puts it on the private network as `battlebox.nb.severin.io:<port>`. Run it from a helper session, not as an orch service (macOS keeps background services off the external disk) |
| `src/order/` | ordering (the editor page's **Order** panel runs it for the owner: check, free test, and a real order only after his own typed confirmation, once per checked book; any edit after the check locks it — `/api/order*` in `src/editor/server.ts`): `check.ts` (what Gelato's prepress refuses: page count, interior = pages + 2 leaves, cover and spine size, missing photos; resolution and colours as warnings) and `order.ts` (prepare: build + check + fresh price; a free **draft** order through a `FileHost` that puts the PDFs on an expiring public link; a real order only after a draft of the same files, `live: true`, a price under `priceLimitChf` and the owner's OK). Address in `~/.config/photobook/address.json`. `bundle.ts` is the same for several books in one Gelato order (one parcel, one postage; `bundle.json` lists them), ordered from its own page (`src/editor/bundle.ts`, `editor/bundle.html`, `photobook bundle <dir>`) |
| `src/cli.ts` | the `photobook` command the skill runs |
| `example/trip/`, `example/wedding/` | standard photo folders with generated pictures (`scripts/make-example.mjs`) |
| `src/folder/wedding.ts` | wedding mode: chapters by moments from photo times (a pause of 40 min starts one; named by the hour: getting ready, ceremony, photos and drinks, dinner, party); `assemble.ts` turns off map, costs, charts and travel pages, puts the dedication on its own page and the names on the cover |
| `src/app/` | the few pieces of the Fernscout app the engine uses (figures, vehicles, map frame, basemap, places, country codes, EXIF, image hash) and small stand-ins (`config.ts`, `types.ts`, `validate/`) |
| `test/` | Fernscout's photobook tests, imports moved; `test/fixtures/gradient.jpg` is a generated image |
| `scripts/fetch-mapdata.mjs` | fetches the map data (below) |

## What changed against Fernscout

- `build.ts`: `buildPhotobook({ source, options, outDir, resolveFile, relief })` takes the book input (`BookSource`)
  and the output folder directly. Fernscout's trip reader (`source.ts`), contacts and order folders are not here;
  the standard photo folder reader replaces them.
- `quote.ts`: the price is Gelato's own (print + postage, in its currency), keyed by destination country. Fernscout's
  resale price, Plus discount and vouchers are gone; the memo rules (a shown price may be remembered, a charged one
  never) are unchanged.
- `gelato.ts` is unchanged: a free **draft** order unless `~/.config/photobook/config.json` says
  `{"photobook": {"live": true}}`; the key comes only from `GELATO_API_KEY`.
- Not carried over: orders database, Stripe checkout, receipts and mail, recipients, retention, the Next.js editor
  and its routes, and their tests.

## Map data

Route and title maps use about 17 MB of map data (Natural Earth borders and rivers, parks, peaks, place names).
It is not in git: `npm run mapdata` (also run before `npm test`) fetches it once from the public Fernscout repo at a
fixed commit and checks each file's hash, into `src/app/mapdata/` and `src/app/ingest/data/` (ignored by git).

## Not yet here

- PDF/X conversion needs Ghostscript (`gs`), which is not installed on BATTLEBOX yet; without it a book is a plain
  PDF with embedded fonts and says so in its readiness report.
- Origin: fernscout-features `7e8c361`, fernscout `8cb0c72` (6 Dec 2026).
