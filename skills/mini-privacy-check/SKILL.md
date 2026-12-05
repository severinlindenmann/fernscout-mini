---
name: mini-privacy-check
description: Check a fernscout-mini content folder before it goes online - guest-only photos or days that end up public, exact home positions (day pins, track, photo GPS), e-mail addresses and phone numbers in public text, days without a status, and faces in public photos for a person to look at. Use before every `mini sync`, when somebody says "is this safe to put online", "privacy check", "does the map show our house", or after making a trip public.
---

# mini-privacy-check

`skills/mini-privacy-check/privacy_check.py` reads the folder the same way the server does (a thing is public only
when its trip is public and it says nothing or `"public"`; any other word counts as guest) and lists what a
visitor without sign-in could see that they should not. It changes nothing unless you pass `--strip-gps` or
`--reviewed`. Python 3 standard library; the face count uses Apple Vision on this Mac (`faces.swift`), so no photo
leaves the computer.

| Level | Meaning | What you do |
|---|---|---|
| `ERROR` | visible to the wrong people now | fix it (each line says how) before syncing |
| `LOOK` | a public photo shows faces | open the photo and look; ask the owner if a stranger could be recognised |
| `WARN` | probably fine, worth a glance | mention it in your summary |
| `INFO` | how something is set | nothing |

What it finds:

- **Guest-only material made public**: a photo marked `guest` on one day but used on a public day (the server then
  serves it to everyone); a trip or day marked `private` (mini has no private level, so every signed-in reader sees it).
- **Home places**: a public day pinned within the radius of a home place, public track points near it (a route that
  starts at the front door), and photos whose EXIF GPS is near it.
- **Photo GPS**: any JPEG with a GPS position. The server hands out the original file, so for a public photo this is
  an error and for a guest photo a warning. `--strip-gps` blanks the GPS block in place (orientation and the rest
  stay) and keeps the original in `.mini/originals/`. Positions it cannot remove (a video's location, XMP in a
  JPEG, PNG or WebP metadata) are flagged too: export the file again without location. An Exif block it cannot
  read counts as holding a position.
- **Contact details** in public text: e-mail addresses and phone numbers (international and Swiss local format) in
  titles, text, translations, captions, place names, transport from/to, tags and the trip's people.
- **Days with no `status`**: mini publishes them, fernscout keeps them as drafts.
- **Faces** in public photos (`LOOK`). Only a person can say whether someone is a stranger; the tool just finds
  the photos. After looking: `--reviewed <path>` so it is not listed again until the file changes.

Home places live in `<content>/.mini/home.json`, which is never synced:

```json
{"places": [{"name": "home", "lat": 47.3769, "lon": 8.5417, "radiusM": 1000}]}
```
or pass `--home LAT,LON[,RADIUS_M]`. Without one the tool says it could not check home positions. Ask the owner
once for their home places and write the file; never put the coordinates in a ticket, commit or chat summary.

## Steps

1. `python3 skills/mini-privacy-check/privacy_check.py --content <folder>` (add `--json` to read it as data).
2. For each `ERROR`, make the change the `fix:` line names in the content file (a day's or photo's `visibility`, a
   pin moved to the town centre, the track cut at the station). For photo GPS run it again with `--strip-gps`.
3. For each `LOOK`, open the photo (Read tool) and describe to the owner who is on it, without guessing names. If a
   stranger is recognisable: mark the photo `"visibility": "guest"`, or pick another. Then `--reviewed <path>`.
4. Run again until it ends with `0 to fix, 0 photo(s) to look at` (exit code 0). Only then sync (skill `mini-sync`).

Exit code: 0 nothing to fix, 1 something to fix or look at, 2 wrong arguments.

## Worked example (example/)

The demo folder is clean:

```console
$ python3 skills/mini-privacy-check/privacy_check.py --content example/content --home 47.5,8.5,1000
0 to fix, 0 photo(s) to look at, 0 warning(s).
```

`test_privacy_check.py` plants one of every problem in a copy of `example/content` (the day 2 guest photo reused on
public day 3, an e-mail and phone number in day 3's text, day 1 without a status, a GPS position inside the day 1
cover photo next to a home place at the day 1 pin, which also catches the start of the track, and a face in a
public photo) and checks each is found, that `--strip-gps` removes the position without changing the file size,
and that `--reviewed` clears the face line. The same planted copy, run by hand (home at the day 1 pin, 800 m;
`fix:` lines left out):

```console
$ python3 skills/mini-privacy-check/privacy_check.py --content /tmp/planted/content --home 46.95,7.45,800
ERROR home         trips/beispielreise-2026/entries/2026-11-01-tag-1-ankunft.json
      Public day is placed within 800 m of "home".
ERROR contact      trips/beispielreise-2026/entries/2026-11-03-tag-3-heimreise.json
      Public text contains an e-mail address (anna@example.com).
ERROR contact      trips/beispielreise-2026/entries/2026-11-03-tag-3-heimreise.json
      Public text contains a phone number (+41 79 123 45 67).
ERROR home         trips/beispielreise-2026/entries/2026-11-03-tag-3-heimreise.json
      Public day is placed within 800 m of "home".
ERROR exif         trips/beispielreise-2026/media/tag-1-ankunft/cover.jpg
      Photo has its GPS position in the file and it is near "home" (visitors can download the original).
ERROR guest-public trips/beispielreise-2026/media/tag-2-am-see/p2.jpg
      Photo is marked guest on 2026-11-02-tag-2-am-see but shown publicly on 2026-11-03-tag-3-heimreise, so visitors can open it.
ERROR home         trips/beispielreise-2026/track.json
      2 public track points lie near a home place (the route starts or ends at home).
LOOK  faces        trips/beispielreise-2026/media/tag-3-heimreise/p1.jpg
      Public photo shows 2 faces: check that nobody is a stranger who could be recognised.
WARN  draft        trips/beispielreise-2026/entries/2026-11-01-tag-1-ankunft.json
      Day has no "status": mini publishes it, fernscout would keep it as a draft.

7 to fix, 1 photo(s) to look at, 1 warning(s).
```

(The demo trip is a round trip, so day 3 ends where day 1 starts; the face line came from the test's stand-in face
counter, because the demo photos are colour gradients with nobody on them.)

Tests: `skills/run-tests.sh`.
