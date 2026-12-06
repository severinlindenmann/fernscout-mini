# The standard photo folder (version 1)

What any exporter (the iCloud export skill, a camera card, a guest's shared album) delivers to the photobook skill.
This page is the whole contract; the reader is `src/folder/read.ts`, the checks are in `src/folder/format.ts`.

```
<folder>/
  book.json      what the book is (required)
  photos/        the photos (required); subfolders are read too
  photos.json    what the exporter knows about each photo (optional, strongly wanted)
  review-notes.md  the owner's note for the whole book (optional; the story reads it)
  .photobook/    the photobook skill's own work; an exporter never writes here
```

The folder lives on BATTLEBOX's external disk, never in git and never in a ticket. Put it anywhere, for example
`/Volumes/2TB_M2/Personal/photobooks/<name>/`.

## photos/

- **JPEG only** (`.jpg` / `.jpeg`). The exporter converts HEIC, PNG and the like to JPEG (quality 90 or better, full
  resolution, EXIF kept). Anything else is listed as "not used" and left out.
- Full resolution: a square 20 cm page wants about 2,400 px across. Smaller photos print, with a warning.
- Videos and Live Photo movie parts: leave them out.
- File names do not matter; keep them unique. Files and folders starting with `.` are ignored.

## book.json

```json
{
  "version": 1,
  "kind": "wedding",
  "title": "Anna & Ben",
  "subtitle": "12 June 2027, Schloss Example",
  "start": "2027-06-12",
  "end": "2027-06-12",
  "names": ["Anna", "Ben"],
  "language": "de",
  "timezone": "Europe/Zurich",
  "dedication": "For our families",
  "place": "Schloss Example",
  "cover": "IMG_0420.jpg"
}
```

| Field | Required | What |
|---|---|---|
| `version` | no (1) | always `1` for this page |
| `kind` | **yes** | `"trip"` (chapters by day and place) or `"wedding"` (chapters by moments, no map, a dedication page) |
| `title` | **yes** | the book's title |
| `subtitle` | no | the line under it |
| `start`, `end` | no | `YYYY-MM-DD`; taken from the photos when left out (`"dates": {"from", "to"}` is read the same way) |
| `names` | no | travellers, or the couple; printed on the title page (and on a wedding cover) |
| `language` | no (`de`) | `de`, `en` or `hu`: the book's printed words |
| `timezone` | no | IANA zone (`Europe/Zurich`), used for photo times given in UTC (`...Z`) |
| `dedication` | no | wedding: the words on the dedication page |
| `place` | no | a place name for photos without GPS (the venue) |
| `cover` | no | a photo (path below `photos/`) for the cover; chosen later when left out |

## photos.json

A list, one entry per photo. Only `file` is required; whatever is left out is read from the photo's EXIF.
The exporter should write it: iCloud knows times and places more reliably than EXIF after a shared album.

```json
[
  { "file": "IMG_0420.jpg", "taken": "2027-06-12T14:03:00+02:00", "lat": 46.948, "lng": 7.447,
    "caption": "First dance", "favorite": true, "album": "Wedding", "by": "Lea" }
]
```

| Field | What |
|---|---|
| `file` | path below `photos/`, `/`-separated, never leaving `photos/` |
| `taken` | when it was taken, ISO 8601 local time **with its offset** when known (`2027-06-12T14:03:00+02:00`); a `Z` time is moved into `timezone`. The book prints local wall-clock time |
| `lat`, `lng` | where, in degrees (both or neither) |
| `caption` | the source's own title or caption |
| `favorite` | `true` when hearted in the source; favourites are kept by the clean-up |
| `album` | the source album, when photos come from several |
| `by` | who took it (a guest in a shared album); never printed without asking |
| `note` | the owner's own note from a review page ("big page"); never printed. A noted photo is never left out by the clean-up, and the story reads the note |

## What the reader does

- Sorts photos by `taken`; photos without a time come last, by file name.
- Lists every photo it cannot use, with the reason (not a JPEG, unreadable, in `photos.json` but missing), and the
  book reports them. It never stops for one bad photo; only a missing or wrong `book.json` / `photos.json` stops it,
  with one sentence naming the field.
- Trips: one chapter per day, named after the nearest town to the day's photos (offline place list, no network).

A fernscout-mini trip is read the same way (`--trip <content> <trip-id>`): `trip.json` gives the title, dates and
people, the published entries give each day's text, place and photos.

## Example

`example/trip/` is a small folder with generated pictures (`node scripts/make-example.mjs` writes it again).

```bash
npm run photobook -- build example/trip
npm run photobook -- build --trip ../example/content beispielreise-2026 --out /tmp/book
```
