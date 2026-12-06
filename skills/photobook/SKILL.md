---
name: photobook
description: Make a printed photobook from a standard photo folder (a trip or a wedding) or a fernscout-mini trip, with the print engine carried over from Fernscout. Cleans up the photos, describes them and writes the story with Claude (the helper itself, on the subscription), gives the owner a private editor link with a live Gelato price, and passes a free Gelato draft order. Use when somebody says "make me a photobook from this trip", "from these wedding photos", "how much would the book cost", "change the book", or answers in the photobook editor. Never places a real (paid) order on its own.
---

# photobook

A book in six steps, each a command of the `photobook` tool (`photobook/`, TypeScript, Node 24+). Everything the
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
3. **Design** (free, local; yours to make): Fernscout had to ship one fixed look; here an agent designs each book,
   so be creative. Two ways, mixable across proposals:
   - **Planned styles**: `photobook design options` prints what the engine can lay out by itself: title page styles
     (journal, magazine, window, tone, places, fullbleed, map, grid), chapter openers, back covers (route, photo,
     mosaic, quiet), map styles (closeup, numbered, chapters, countries, strip) with terrain, photo density, which
     pages, cover/title/back photo, focal points and per-day plans. A design is `{"name", "idea", "options": {...}}`.
   - **Free layout**: add `"layout"` to a design and place every element of every page and of the cover yourself,
     in millimetres from the trim's top-left: photos (cover-cropped, focal point, zoom), text (size, bold/italic,
     colour, alignment, caps), colour fields, lines and maps of the trip's real route with filled countries
     (`photobook/src/engine/free.ts`). The engine keeps the format: pages padded to Gelato's count, the two end leaves,
     the cover sheet with the real spine and wrap. Write the layout with a small generator script, not by hand.
   - Keep a design: `photobook design add <folder> <file>` (names any bad field, page and element). Build it without
     choosing it: `photobook build <folder> --design <name>` (print PDFs and `preview.html` in `.photobook/designs/<name>/`).
   - **Every option gets a preview PDF on the ticket** (owner's rule, PER-112): `photobook build <folder> --design
     <name> --preview` makes `<name>-preview.pdf` from the small previews (a few MB, not for print); attach it with
     `orch ticket attach <ticket> --name <book>-<letter>-<name>-preview.pdf`. Look at the pages yourself first.
   - Usually make **three or more clearly different designs**, letters A, B, C, ..., and show them as a drafts board
     (the `picks` skill, `drafts` app) with a picture each, the PDFs on the ticket. Their pick:
     `photobook design use <folder> <name>`; the editor, the check and the order then print it.
   - The format is not free: only sizes and covers Gelato makes (`design options` lists them), and the owner's size
     and cover from the editor win over the design. `prepare-order` still checks pages, spine, cover and bleed.
   - A wedding starts from wedding defaults (no map or costs); a design may turn things back on.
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

## Never

- **No real order** from this skill. A real order needs, all at once: a passed draft of the very same files,
  `"photobook": {"live": true, "priceLimitChf": <n>}` in `~/.config/photobook/config.json`, a price under the
  limit, and the owner's OK in words for this book and price (`orch ask`). The first real print is the smallest
  size (pocket, about CHF 11).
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
