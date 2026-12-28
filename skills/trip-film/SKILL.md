---
name: trip-film
description: Make an animated map film (MP4 with music and sounds) of a fernscout-mini trip, like mult.dev - a 3D globe dives to the first stop, the route draws itself, an animated plane, car, motorbike, train or boat travels each leg, a photo card pops up at every stop, and the whole trip shows at the end. Two looks - cartoon (bright toon globe, round photo bubbles) and satellite (polished Sentinel-2 imagery, 3D relief). 16:9 or 9:16. Use when somebody says "make a film/video of this trip", "trip video", "map animation", "Reisefilm", or wants a short clip to share. Not for photo slideshows without a map and not for the in-app route replay (that is web/).
---

# trip-film

A trip becomes a film in three steps (or one: `make`). The tool is `skills/trip-film/film.py`; run it from the
repository root with `uv run` (it installs playwright, imageio-ffmpeg, numpy and scipy from its own header).

    uv run skills/trip-film/film.py make <content> <trip-id> films/<trip>-cartoon.mp4 --look cartoon --roads

| Look | What | Music |
|---|---|---|
| `cartoon` (default) | bright toon globe with drifting clouds, rounded font, hopping vehicles, all photos pop up as bubbles at the end | "Carefree" |
| `satellite` | polished: Sentinel-2 cloudless imagery, 3D relief, sky and stars, slow camera orbit, vignette | "Inspired" |

Both use the same animated vehicles (wheels turn, lights, a wake behind boats, the plane takes off small and lands
with its shadow, the motorbike pulls a wheelie), a pill at the top for every leg (from → to, how, km) and a date and
km counter. Sounds: a chime and jet noise for flights, engine clips for car and motorbike, a train, a ship horn and
water for boats, a pop for every card; the music steps back while something moves.

## Steps

1. **Story** (free, local; with `--roads` the stop coordinates of car, motorbike and train legs go to the public
   OSRM server to get the road):

       uv run skills/trip-film/film.py story <content> <trip-id> <film-dir> [--roads] [--lang en] [--plane-km 400]

   The trip **in the order it happened**: every day entry is a moment (its date, time and place); entries in a
   row at the same place (within 2 km with a GPS log, else 15 km, or the same place name) are one stop, and the
   entry with the most photos gives the card photo (720 px). A day with a drive out, a stop and a drive back
   becomes drive, photos, drive, photos. Legs: a flight when the hop is longer than `--plane-km`, else the vehicle
   of the arriving entry's `transportMode` (bus and coach show a bus, taxi and Grab a taxi, van and camper a car, ferry a boat, scooter a motorbike). The
   line of a leg is the phone's GPS log (`gps/*.jsonl`) from when it last left the one place to when it reached
   the other (an entry's time is when it was written, often later at the hotel, so the log decides when you were
   really there); without a log the day's `track.json`, else a curve. **Only public, published days and photos**:
   the film is made to be shared. `--everything` adds guest days and photos (then the film is for guests only;
   say so). The command prints the stops: read them.
2. **Fix the story by hand** where the list looks wrong: edit `<film-dir>/story.json` (format below). Typical:
   a building or district as the place name (rename it to the town), a missed airport (insert a quick stop, e.g.
   from Tân Lạc you fly out of Hanoi), the wrong vehicle, a first day photographed at home. Never invent places
   or photos.
   **Check the vehicles**: `film.py check <film-dir> ... [--hints]` lists a car, train or walk over open water,
   a boat over land and a flight for a short hop, as the film will draw them (`--hints`: a day whose title names
   another vehicle, e.g. "Skitag" on a car leg; often a day trip at the stop, so decide by hand). A ski day is
   `mode: "ski"` (a skier); a regatta or a lake crossing is `boat`, even when the phone's track says car.
3. **Look before the long render**: `film.py stills <film-dir> <out-dir> --look cartoon --at 3,10,20` writes a
   few frames (each takes some seconds); look at them with the Read tool.
4. **Render**: `film.py render <film-dir> <film>.mp4 --look cartoon|satellite [--portrait]`. About 0.7-1.2 s per
   frame at 1080p (a 60 s film at 30 fps: 20-35 min; run it in the background). Writes `<film>.cues.json` (what
   happens when). `--size 1280x720` for a quicker try; `--zoom` sets how close the camera goes at a stop (default
   from the hop lengths: 11 for short hops, 8.6 for country hopping). Render satellite films one at a time: two or
   more at once make the EOX tile server refuse requests, the render slows to about 3.5 s a frame and black tile
   squares can appear. Text, pills and cards are drawn bigger than
   the page size (`--ui`, default 1.5 on 9:16 and 1.25 on 16:9; the film keeps its pixels), so they read on a phone:
   every text is at least 30 px in a 9:16 film. `--ui 1` gives the old small look.
5. **Sound**: `film.py sound <film>.mp4` adds the music and sounds in place (the first time it fetches them,
   checked by sha256, into `skills/trip-film/.audio/`; `audio-sources.json` lists where they come from).
6. **Check** the result: pull 6-8 frames with ffmpeg (`uv run --with imageio-ffmpeg python -c "import
   imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())"` gives the binary) and look at them; check the audio
   is there (`ffmpeg -i film.mp4` shows an aac stream).
7. **Web copy**: `film.py web <film>.mp4` writes `<film>-web.mp4`: H.264 at CRF 25 (`tune animation` for cartoon,
   `film` for satellite), which looks the same as the render (VMAF about 95). A moving map is full of fine lines:
   a fixed 2.2 Mbit/s copy scored VMAF 71 (roads and text smear), 4.5 Mbit/s 88. Expect 6-12 Mbit/s at CRF 25,
   about 50-90 MB a minute; for a long film `--crf 28` (VMAF about 92) is the smaller fair choice (PER-278).

**The film studio (the usual way for the owner)**: `film.py studio <content> <trip-id> <film-dir> --everything
--port 8799 --link-host battlebox.nb.severin.io` makes a proposal and serves a private page (the printed link
carries a random key): look, phone or desktop format, photos per stop, every stop with its photos (tap to take a
photo in or out, ★ for the card, ⌖ to set the focus point; left-out stops join their legs), the length of the film
and how long making it takes. **Film erstellen** renders and adds the sound in the background with a progress bar
and the time left, then plays the film with a download link (Range requests, so Safari plays it too). The choices
stay in `<film-dir>/studio.json` (start again with `--fresh`); films land in `<film-dir>/films/`. On BATTLEBOX use a
free port of 8796-8799 (Management forwards them to the private network) and run it from the helper session with
`nohup ... &`, not as an orch service. Before you send the link, read the printed stops and fix what is wrong.

**Faces**: every photo gets a focus point so the crops keep the people: faces (Apple Vision on a Mac, OpenCV
elsewhere), else what draws the eye, else the upper middle. Tall photos become tall prints. The proposal takes a
photo with people for the card where there is one.

`make` does 1, 4 and 5 in one go and prints the credit lines.

**More photos, less route**: `--gallery N` (story or make) adds up to N more photos or clips of each place, spread
over the stay. After the card they fly in one by one as prints over the dimmed map (the newest big for a moment),
each with a soft pop; videos become short silent 720p clips (6 s). Each print adds 1.5 s to the stop.

## Put a film on the site (PER-147)

Every trip, and the planned trip, can show one film: readers get a "Reisefilm ansehen" button under the title.

1. Copy the finished film into the content folder: `trips/<trip-id>/media/film/film.mp4` for a trip,
   `plan/film.mp4` for the planned trip (one video per folder). Add a poster beside it, a frame of the film:
   `ffmpeg -ss 8 -i film.mp4 -frames:v 1 -vf scale=1280:-2 poster.jpg`.
2. Who sees it: without more it is for signed-in readers only. `film.json` `{"visibility": "public"}` in the same
   folder shows it to visitors too (only when the trip or plan is public). Never for a film made with
   `--everything`, and ask the owner first.
3. `mini sync` uploads the folder (videos up to `MINI_MAX_VIDEO_MB`, 500 MB); the page shows it at once.
   Upload the web copy (step 7), not the render: the render (CRF 20) is two to three times bigger.

## Rules

- **Real trips stay private.** Films, story folders and photos of a real trip never go into git or onto a public
  page. Share a film only the way the owner chose (in the Personal workspace: Proton Drive or `orch services
  share`, never claude.ai). Ask the owner before anything is public.
- **Credits** go with every shared film: the music is CC BY 4.0 (Kevin MacLeod), the motorbike CC BY-SA, the car
  CC BY (`make` prints the lines; `audio-sources.json` has them). Map data: Sentinel-2 cloudless by EOX, Esri,
  OpenFreeMap / OpenStreetMap, Mapzen terrain; the attribution sits in the film's corner.
- The map tiles are fetched while rendering; a film needs the internet (a 60 s film loads 300 MB - 1 GB of tiles).
- Headless Chromium (Playwright's) always with `--use-mock-keychain --password-store=basic` (film.py does that).
  It uses the newest Chromium in the Playwright cache, or `TRIP_FILM_CHROME`; with none run
  `uv run --with playwright playwright install chromium`.

## story.json

    {"title": "Mittelmeer-Runde", "subtitle": "Eine erfundene Beispielreise", "lang": "de",
     "stops": [{"name": "Zürich", "cc": "CH", "date": "2027-05-01", "lat": 47.38, "lng": 8.54,
                "title": "Los geht's", "photo": "photos/s0.jpg"}, ...],
     "legs":  [{"mode": "train", "coords": [[8.54, 47.38], ...] or null}, ...]}

- `stops[i]`: `name`, `cc` (two-letter country, gives the flag), `date` (YYYY-MM-DD), `lat`, `lng`, `title`
  (the line on the card), `photo` (path in the film folder, JPEG/PNG/SVG, or null). Optional: `quick: true` for a
  place passed through (airport: no card, short), `at: [lng, lat]` when the route ends somewhere else than the day's
  place, `dur` (seconds on this stop), `gallery: [{"src": "photos/s3-g0.jpg", "caption": ""}, ...]` (more photos
  or `.mp4` clips after the card).
- `legs[i]` goes from stop i to stop i+1: `mode` is `plane`, `car` (hire car), `bus`, `taxi`, `moto`, `train`, `boat`, `foot` or `ski`;
  `coords` is the line as [lng, lat] (GPS track), or null. With null, render finds the way itself: a great circle
  for planes, the road for car, bus, taxi, motorbike and train (with any ferry on it shown as a boat), the water for boats
  (with the drive to the water when a stop is inland), a soft curve for walks and ski. A GPS track that crosses
  open water shows a boat there. Land and water come from Natural Earth 10m (`geo.py`, fetched once into `.geo/`
  or `TRIP_FILM_GEO`); optional `dur` in seconds.
- Optional: `lang` (`de` default, `en`), `outro: "ground"` (end on the ground part of a fly-in trip),
  `outroText` (the line at the end; `{km}` is replaced by the distance).

## Example (made-up data, in the repo)

`skills/trip-film/example/` is an invented trip (Zürich → train → Mailand → car → Genua → ferry → Calvi →
motorbike → Ajaccio → flight home) with drawn postcards instead of photos. Try it:

    uv run skills/trip-film/film.py stills skills/trip-film/example /tmp/film-stills --look satellite --at 3,9,15
    uv run skills/trip-film/film.py render skills/trip-film/example /tmp/mittelmeer.mp4 --look cartoon
    uv run skills/trip-film/film.py sound /tmp/mittelmeer.mp4

`example/mittelmeer-*.gif` (in the main README) and `example/mittelmeer-*.mp4` are the result.

## Files

| File | What |
|---|---|
| `film.py` | the command: story, check, stills, render, sound, make, studio, audio |
| `geo.py` | land and water: the boat's way over water, where a vehicle changes, what `check` finds |
| `studio.py`, `studio/` | the film studio: server, proposal, Generate with progress; the page and the two look pictures |
| `player/player.html` | the film itself: MapLibre globe, camera, route, cards, HUD; `seek(t)` draws one frame |
| `player/toon.js` | the cartoon map style and the clouds |
| `player/vehicles.js` | the animated vehicles (style "A · Clean", picked by the owner in PER-140) |
| `player/icons.js` | the still vehicle icons (leg pill and the older looks) |
| `audio-sources.json` | music and clips: download address, sha256, licence, credit line |
| `example/` | the made-up example trip |
