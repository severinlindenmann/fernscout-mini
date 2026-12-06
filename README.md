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
| `skills/` | Claude skills: new day, preview, sync, privacy check, setup server, generate figures |
| `example/` | a small demo content folder (no real data) |
| `deploy/` | orch publish / Docker files |
| `docs/` | plan, design rules, API |

Content format: the same as fernscout.ch (`config.json`, `trips/<id>/trip.json`, `entries/`, `media/`, `gps/`, `weather/`, `figures/`).
