---
name: mini-new-day
description: Write a new day of a fernscout-mini trip from the owner's notes and photos - the day file in the fernscout.ch format (DE + EN + HU), photos copied in with their GPS removed, place, time, weather and costs from real sources only. Use when somebody says "write today", "new day", "here are the photos from Tuesday", "add a day to the trip", or drops notes and photos for a trip day.
---

# mini-new-day

One day is one file, `trips/<trip>/entries/<date>-<slug>.json`, with its photos in
`trips/<trip>/media/<date>-<slug>/`. Same format as fernscout.ch, so the 30 old trips and new days look alike.
The tool `skills/mini-new-day/new_day.py` (Python 3 standard library, `sips` for HEIC) does the mechanical part;
you write the words.

## Rules (from fernscout, they hold here too)

- **Only true things.** Words, places, meals, people and feelings come from the owner's notes or what they say.
  Weather, position and time come from the GPS and weather logs, the photos or open-meteo. Never invent any of
  them: an empty field (declined with a reason) is better than a plausible one.
- **A new day is a draft.** `"status": "draft"` until the owner says in words that it may go online; only then
  `--publish` (or change the status). On mini a day without `status` would be published, so the tool always writes one.
- **Languages**: the first entry of `locales` in `config.json` is the main text (`title`, `content`); every other
  locale goes to `translations.<locale>` with `title` and `content`. Translate yourself, keep the owner's tone,
  no additions.
- **Visibility**: say nothing and the day is as open as its trip. A day or photo for family only gets
  `"visibility": "guest"`. Never make something public the owner did not call public.
- Transport is one of `flight train bus motorbike bicycle boat car taxi walk metro tram ferry`; cost categories
  `preparation flights accommodation food transport activities other`.

## Steps

1. Find the trip (`ls <content>/trips`) and the date. Read the owner's notes; look at the photos (Read tool) to
   write captions, but do not name people you cannot know.
2. What the folder already knows:
   `python3 skills/mini-new-day/new_day.py facts --content <folder> --trip <trip> --date <YYYY-MM-DD> --photos <files...>`
   (position from the photos, rounded to about 100 m; the day's last GPS point only as a hint, since it is often
   the lodging or home; first and last GPS time, travel modes the phone saw, weather from `weather/*.jsonl`, the
   time zone of the trip's nearest day, the blog's languages). On a trip across time zones check the zone: the
   tool says which day it took it from.
3. Write the words to a JSON file in a scratch folder (not in the content folder):

   ```json
   {
     "title": "Am See", "content": "…the owner's words…",
     "location": "Seeberg", "country": "Schweiz", "countryCode": "CH",
     "transportMode": "bus", "transportFrom": "Bern", "transportTo": "Seeberg",
     "costs": [{"label": "Mittagessen", "amount": 42, "currency": "CHF", "category": "food"}],
     "translations": {"en": {"title": "At the lake", "content": "…"}, "hu": {"title": "A tónál", "content": "…"}},
     "captions": {"IMG_0101.jpg": "Abendlicht am Steg"},
     "photoVisibility": {"IMG_0102.jpg": "guest"}
   }
   ```
   `captions` and `photoVisibility` are keyed by the photo's own file name. Anything you put here wins over what the
   tool measured (for example a `coordinates` at the town centre instead of the hotel).
4. Write the day (dry run first if unsure):
   `new_day.py create --content <folder> --trip <trip> --date <date> --photos <files...> --from day.json [--dry-run]`.
   Weather: `--weather log` (default, from the server's log), `--weather fetch` (asks open-meteo; this sends the
   day's position there, so only when the log has nothing), `--weather none`. The photos are copied (HEIC becomes
   JPEG), named by their hash like fernscout, and their GPS block is blanked in the copy; the originals stay where
   they were. A video, PNG or WebP that carries a position the tool cannot remove gets a warning: export it again
   without location. Fields with no source are written as `declined` with a plain reason.
5. `new_day.py check --content <folder> --trip <trip> --entry <date>-<slug>`: exit 0 = valid. `note:` lines are
   fields fernscout.ch would want set or declined; they do not stop anything.
6. Run skill `mini-privacy-check`, then show it in skill `mini-preview`. Tell the owner it is a draft and ask
   whether to publish. Sync only after a yes (skill `mini-sync`).

## Worked example (example/)

On a copy of `example/content`, a day before the demo trip (the demo GPS and weather logs are from 26 Oct 2026),
with one demo photo that has a GPS position written into it:

```console
$ python3 skills/mini-new-day/new_day.py facts --content /tmp/nd/content --trip beispielreise-2026 \
    --date 2026-10-26 --photos /tmp/nd/in/IMG_0101.jpg
{ "date": "2026-10-26", "timezone": "Europe/Zurich", "timezoneFrom": "day 2026-11-01-tag-1-ankunft",
  "locales": ["de", "en"], "photos": [{"name": "IMG_0101.jpg", "position": [46.9712, 7.4855]}],
  "gpsPoints": 12, "coordinates": {"lat": 46.971, "lng": 7.486, "from": "photos"},
  "gpsLastPoint": {"lat": 46.983, "lng": 7.494}, "gpsFirst": "08:33", "gpsLast": "10:23", "gpsModes": ["on_foot"],
  "weatherLog": {"code": 2, "tempMax": 8.5, "tempMin": 8.5, "windMax": 5.0, "source": "mini-weather-log"} }
$ python3 skills/mini-new-day/new_day.py create --content /tmp/nd/content --trip beispielreise-2026 \
    --date 2026-10-26 --photos /tmp/nd/in/IMG_0101.jpg --from /tmp/nd/in/day.json
wrote trips/beispielreise-2026/entries/2026-10-26-vorabend-in-beispielstadt.json (draft, 1 photos)
warning: time zone Europe/Zurich taken from day 2026-11-01-tag-1-ankunft: check it on trips across zones
$ python3 skills/mini-new-day/new_day.py check --content /tmp/nd/content --trip beispielreise-2026 \
    --entry 2026-10-26-vorabend-in-beispielstadt
ok   2026-10-26-vorabend-in-beispielstadt.json
```

The file has the words from `day.json`, the position from the photo (rounded), the time zone of the trip, the weather from
the log, `"status": "draft"`, and `declined` for time, tags and visibility. The copied photo has no GPS left; the
original still has it. `test_new_day.py` runs the same and also checks the slug rule against fernscout's
(`Rückfahrt über Ærøskøbing` → `rueckfahrt-ueber-aeroskobing`), `--publish`, refusal to overwrite, and that
`check` catches a wrong transport word, a cost without an amount and a missing translation.

Tests: `skills/run-tests.sh`.
