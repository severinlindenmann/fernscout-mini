# fernscout-mini

A small single-user travel blog. Trips live in a local folder, you preview them locally (identical to the hosted
site), and sync only new days and files to a read-only hosted site. Readers sign in with first name and e-mail.
A tiny iPhone app uploads GPS a few times a day. Claude skills ship in `skills/`.

| Folder | What |
|---|---|
| `server/` | Rust (axum) server: reads the content folder, image variants, sync API, GPS, sign-in, comments |
| `cli/` | `mini` command: login (token in the Keychain), preview, sync; see `cli/README.md` |
| `web/` | the reader front end (built from the round-7 mockup) |
| `ios/` | iPhone GPS uploader |
| `photobook/` | the photobook print engine (TypeScript, from Fernscout): sizes, page rules, cover, print PDF, Gelato; see `photobook/README.md` |
| `skills/` | Claude skills: new day, preview, sync, privacy check, setup server, generate figures, photobook, trip film |
| `example/` | a small demo content folder (no real data) |
| `deploy/` | orch publish / Docker files |
| `docs/` | plan, design rules, API |

Content format: the same as fernscout.ch (`config.json`, `trips/<id>/trip.json`, `entries/`, `media/`, `gps/`, `weather/`, `figures/`).

## Trip films

The `trip-film` skill turns a trip into an animated map film with music: the globe dives to the first stop, the
route draws itself, an animated plane, car, motorbike, train or boat travels each leg, and a card pops up at every
stop. Two looks, cartoon and satellite, 16:9 or 9:16. Details: [skills/trip-film/SKILL.md](skills/trip-film/SKILL.md).

    uv run skills/trip-film/film.py make <content> <trip-id> films/<trip>.mp4 --look cartoon --roads

The example below is a made-up trip (`skills/trip-film/example/`, drawn postcards instead of photos):

| Cartoon | Satellite |
|---|---|
| ![Cartoon look](skills/trip-film/example/mittelmeer-cartoon.gif) | ![Satellite look](skills/trip-film/example/mittelmeer-satellite.gif) |

Full films with sound: [cartoon](skills/trip-film/example/mittelmeer-cartoon.mp4),
[satellite](skills/trip-film/example/mittelmeer-satellite.mp4). Music by Kevin MacLeod (incompetech.com), CC BY 4.0;
the other credits are in [audio-sources.json](skills/trip-film/audio-sources.json).
