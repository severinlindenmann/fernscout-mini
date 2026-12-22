---
name: photobook
description: Make a printed photobook from a standard photo folder (a trip or a wedding) or a fernscout-mini trip, with the print engine carried over from Fernscout. Cleans up the photos, describes them and writes the story with Claude (the helper itself, on the subscription), gives the owner a private editor link with a live Gelato price, and passes a free Gelato draft order. Use when somebody says "make me a photobook from this trip", "from these wedding photos", "how much would the book cost", "change the book", or answers in the photobook editor. Never places a real (paid) order on its own.
---

# photobook

A book in seven steps, each a command of the `photobook` tool (`photobook/`, TypeScript, Node 24+). Everything the
steps produce lives in `<folder>/.photobook/` on this Mac; photos and books never go into git.

    . /Volumes/2TB_M2/Personal/tools/env.sh                              # on BATTLEBOX: Node on the external disk
    (cd photobook && npm ci)                                             # once
    photobook() { npm run --prefix photobook -s photobook -- "$@"; }    # from the repository root

Paths count from where you type the command (absolute paths always work).

## The input

A **standard photo folder** (`photobook/docs/photo-folder.md`): `book.json` (kind `trip` or `wedding`, title,
names, language, timezone, dedication, place), `photos/` with full-size JPEGs, and `photos.json` with times,
places, captions and favourites. The iCloud export skill fills it (PER-93). A fernscout-mini trip works too: add
`--trip <content-dir> <trip-id>` instead of the folder to any command.

If the folder is unusable the tool says which field, in one sentence: fix `book.json` or ask the exporter.

## Steps

1. **Clean up** (free, local): `photobook clean <folder>` → "1,184 photos -> 182 candidates (412 near-duplicates, ...)".
   Leaves out bursts, near-duplicates, screenshots, dark, blurry and too small photos; favourites and photos
   brought back are never left out. Tell the owner the line. Nothing is deleted.
2. **AI descriptions and story** (on the owner's Claude subscription; no API key, no API cost):
   - Ask first, once per book, with `orch ask`: "May Claude look at small previews of the N photos of <book> to
     describe them and write the story?" A wedding means guests' faces: say so. After a yes:
     `photobook ai-ok <folder> --note "<ticket> q<n>, <date>"`.
   - `photobook describe <folder> --helper [--batch 20]` writes one task file per batch to
     `.photobook/helper/describe-NNN.json` (the rules, the answer schema, the previews). Give each batch to a
     subagent on the small model (Haiku) with: read the task file, look at every preview with the Read tool, write
     the JSON list to its `answerFile`, change nothing else. Then `photobook describe-import <folder> <answerFiles…>`:
     it checks every answer against the schema and names any bad one (send that batch again).
   - `photobook story <folder> --helper` writes `.photobook/helper/story.json`; write the answer yourself (or a
     Sonnet subagent) by its rules (only what is given, little when the photos say little), then
     `photobook story-import <folder> <answerFile>`. It is asked again only when chapters or photos changed.
   - Through the API instead (only when the owner wants it): put a key in `~/.config/photobook/anthropic.key`
     and run `describe` / `story` without `--helper`; they stop at a cost limit per book (`--limit`).
   - Without the OK, skip this step: the book works without it (captions from the source, chapters by place or
     moment).
3. **Design** (free, local; yours to make): every book is designed by hand with the **free layout**, not from the
   engine's templates (the owner, PER-112: template designs looked boring). Fernscout had to ship one fixed look;
   an agent can make each book its own.
   - **Idea first**: find one strong concept in the material (PER-112's best: the trip as a menu card, "Sieben
     Tische"; a summer letter with a colour per day). Read the diary, look at the previews and the descriptions.
     Use only facts from the folder: places, people and events are never invented.
   - **Layout**: a design is `{"name", "idea", "options": {}, "layout": {pages, cover}}`. Every photo (cover crop,
     focal point, zoom), text (size, bold/italic, colour, alignment, caps, letter spacing, a leader line that starts
     where the text really ends), colour field or outline, (dashed) line and map of the real route (filled
     countries, a highlighted stop, renamed labels) is placed in mm from the trim's top-left (`photobook design
     options`, `photobook/src/engine/free.ts`). Write it with a small generator script in the book's folder, not by
     hand. Design an even number of pages, at least 28. The engine keeps the format: Gelato's page count, the two
     end leaves, the cover sheet with the real spine and wrap.
   - **Loop until clean**: `photobook design add <folder> <file>` (refuses a bad field; prints the lint count) ->
     `photobook design lint <folder> <name>` (collisions, text through lines, hidden text, safe area 8 mm, gutter
     15 mm, lone last words, repeated photos, photos under 200 dpi; fix every high) -> `photobook build <folder>
     --design <name> --preview` (a light PDF from the small previews) -> render the pages to PNG and look at every
     page yourself.
   - **Second opinion**: give the preview PDF to another agent (a different model than the designer) as a strict
     print reviewer: every page, overlaps, crops, rhythm, invented facts; it writes the fixes in mm. Apply them.
   - **Show options**: two or three clearly different concepts as a drafts board (the `picks` skill, `drafts`
     app) with a picture each, letters A, B, C. When the owner likes one, make variants of it (D1, D2, D3: the
     polished version plus bolder tries) the same way. **Every option has its preview PDF on the ticket**:
     `orch ticket attach <ticket> --name <book>-<letter>-<name>-preview.pdf < <pdf>`.
   - The pick: `photobook design use <folder> <name>`; the editor, the check and the order then print it.
   - The format is not free: only sizes and covers Gelato makes (`design options` lists them), and the owner's size
     and cover from the editor win over the design. `prepare-order` still checks pages, spine, cover and bleed.
   - Planned styles (`"options"` without a layout: title, chapter and back styles, map styles, photo density) still
     work and are a quick fallback when the owner just wants a book fast; never the proposal on its own.
4. **Editor** (private link): `photobook edit <folder> --port 8796 --link-host battlebox.nb.severin.io --ticket <ticket>`
   - On BATTLEBOX use a free port 8796-8799 on 127.0.0.1; Management's forwarder puts it on the private network.
     Run it from the helper session (run in background), **not** as an orch service: macOS keeps background
     services off the external disk.
   - Give the owner the printed `private link` (it carries the book's key; put it on the ticket with `orch ref add`).
   - The owner flips the pages, swaps, moves, removes, brings back, edits captions and titles, picks size and cover,
     and sees the live Gelato price. Their edits are kept in `.photobook/edits.json` and survive every step.
   - "Ask for a change" arrives on the ticket as a message: do it (often a `clean`/`keep`, a `story --again`, or an
     edit) and tell them to reload.
5. **Check and price**: `photobook prepare-order <folder>` builds the PDFs, runs the check (page count, interior pages +
   2 leaves, cover and spine size, missing photos; resolution and colours as warnings) and takes a fresh Gelato
   price. Nothing is sent. Show the owner the check, the price and `book.pdf` (the proof).
6. **Free draft order**: `photobook draft-order <folder>` puts the PDFs on a 24-hour link on travel.severin.io and sends
   Gelato a **draft**: it fetches and checks the files and prints nothing. Needs the Gelato key
   (`~/.config/photobook/gelato.key`), the address (`~/.config/photobook/address.json`) and `mini login`.
   Ask the owner first (`orch ask`): the files are on a public link for a day.
7. **The owner orders, on the book page**: the editor link has an **Order** panel with three steps the owner presses
   himself: *Check and price*, *Send the free test* (the draft above) and *Order 1 book for CHF …*. The last one
   unlocks only after a passed free test of exactly the book as checked (any edit locks it until checked again),
   with real orders switched on and the price under the limit (`~/.config/photobook/config.json`: `"photobook":
   {"live": true, "priceLimitChf": <n>}`, the owner's choice), and after he types the price. One real order per
   check; the page records the press. The price he confirms is Gelato's own bill for the free test (VAT and
   surcharges included; the quote has neither), and before ordering the page asks Gelato whether this book is
   already ordered, so a page that stopped mid-order never orders twice. Give the owner the editor link when the
   book is ready to buy, and start it detached (`nohup … & disown`) so it does not stop with the helper session.
8. **Several books in one parcel** (one Gelato order, one postage; PER-235): make a bundle folder with `bundle.json`
   (`{"title": "...", "books": [{"content": "<content-dir>", "trip": "<trip-id>"}, {"folder": "<photo folder>"}]}`,
   paths from the bundle folder; each book's design chosen with `design use` first). `photobook prepare-bundle <dir>`
   builds and checks every book and takes one Gelato price for all; `photobook draft-bundle <dir>` is one free draft
   with one line per book (ask first, as in 6). `photobook bundle <dir> --port <p> --link-host <name>` is the page the
   owner orders from: the same three steps and locks as 7, for all books at once (any edit of one book locks it),
   and after the real order every book counts as ordered, alone too. A book already ordered cannot join a bundle.

## A book from camera raw files, with people pages (learned on PER-158)

The wedding book of Anett & Anders (1,237 Olympus raw photos in iCloud Drive) is the worked example; its scripts
are in `/Volumes/2TB_M2/Personal/photobook-anett-anders/tools/` and `design/` on BATTLEBOX (`README.md` there,
run in that order). Reuse them for the next book of this kind.

- **Low power, always**: one batch or one model run at a time, every job under `nice -n 15`, at most 2 workers
  (`xargs -P 2`). Never a job limit with `jobs -r` in zsh: it never waits (368 `sips` at once crashed the Mac on
  13 Dec 2026). No local model next to a copy or `sips` batch.
- **iCloud Drive files are often "dataless"**: `brctl download`, wait until `ls -lO` no longer shows `dataless`,
  copy with retries ("Resource deadlock avoided" while iCloud writes), then `brctl evict` so the system disk stays
  empty. Originals go to the 2TB disk outside the workspace backup (they stay in iCloud).
- **Raw files**: macOS `sips` reads them (no extra tools). `sips` keeps the camera's orientation tag: turn the
  pixels once (`ImageOps.exif_transpose`) for previews and full-size copies, or every later step sees them sideways.
- **Pre-sort before the folder**: Apple Vision aesthetics + face capture quality + sharpness as the score;
  near-duplicates join the group of any of the last 15 photos within 90 s (two cameras shoot the same pose in
  turn); the best of each group goes on. The book folder gets only the picks (`photos.json` with times).
- **Curation the second reviewer asked for** (apply before the layout, not after): no photo without people except
  at most 2 details per chapter; no people without a detected face (backs of heads); no near-duplicate anywhere
  in a chapter (dHash distance <= 14); at most 3 photos per 10 minutes (a scene split by pauses fails at dinner,
  where the camera never pauses); every chapter opens on a photo of the couple; the same photo never twice
  (fillers added for page parity count as used).
- **Faces, local**: InsightFace `buffalo_l` with the CPU provider (CoreML caches into `~/.insightface`; model root
  on the 2TB disk). Cluster at cosine distance 0.55, then merge groups whose centres are more alike than 0.4
  (measured: duplicates 0.43-0.73, different people <= 0.31); drop groups with fewer than 4 sharp faces >= 90 px.
  The owner names them on a drafts board (one card per person, name in the comment + send arrow; the drafts
  tool counts cards past Z by number). Names are never guessed.
- **Round portraits**: one square cut per person from the full-size original, face in the middle (side 2.8 x
  face width): big, sharp, well-lit, frontal faces with nobody else in the square; hand-pick where it still
  chooses badly (eyes closed, a hand on the chin). A new crop under the same file name keeps showing the old one
  until you delete `.photobook/previews/photos__portraits__*`.
- **Focal points on the faces** for every grid photo (centre of the faces at least 3 % wide, a bit above), or the
  cover crop cuts heads.
- **Text in photos** (signs, cards, guest book): Apple Vision text recognition on the previews finds them; cut the
  text out of the original with the boxes found on the preview, and print the original words with a translation.
- **Photo ids in a free layout are `photos/<name>`** (the path below the folder), never the bare file name.
- **Page parity**: chapter openers on a left page, two portrait pages facing each other; when a design changes
  size (square 200 -> portrait 210 x 280), centre the free elements by the height difference.
- **Owner's own photo choice**: the `photo-review` page (`/Volumes/2TB_M2/Personal/photo-review/`, port 8795) with a
  set of the top N (`tools/review_set.py <set> "<title>" --top 200 --heart-book <design>`): suggestions start as
  Yes, hearts mark what the book prints now; test Yes, No and notes on a throwaway copy before the owner starts.
  The layout then reads only the Yes photos (`design/gen.py portrait --select <set>`).
- **Show every draft on one page**: preview PDFs, spreads and links on a private BATTLEBOX share
  (`orch services share <folder>`), next to the drafts board.

## Never

- **No real order by a helper, ever.** Never press or call the page's order step (`/api/order/real`), never script
  `submitReal`, and never switch `live` on or raise `priceLimitChf` without the owner's answer on the ticket. Only
  the owner's own press on the book page orders (step 7).
- No photos, previews, descriptions or books in git, tickets or messages. Links to the editor only to the owner.
- No public link except the 24-hour print link for Gelato, and only while ordering.

## Worked example

    photobook clean photobook/example/trip            # 15 photos -> 12 candidates (1 blurry, 1 burst frames, 1 screenshots)
    photobook build photobook/example/trip            # PDFs + preview.html in photobook/example/trip/.photobook/book/
    photobook build photobook/example/wedding         # moments, dedication page, names on the cover, no map
    photobook prepare-order photobook/example/trip    # the check; "Price: none (no Gelato key)" without a key

## Tests

`cd photobook && npm test` (632+ tests, Gelato and Claude faked; CI runs them). The engine's own tests come from
Fernscout's test prints: keep them green when changing anything under `photobook/src/engine/`.
