# Web checks (`verify.sh`)

One command a helper runs before saying a web change is done: `web/test/verify.sh`. It needs Node and a server with
sign-in (branch FERN-12-travel-test or later): the repo's own `server/` when it has it, else
`MINI_SERVER=/path/to/server`. The first run installs Playwright and its Chromium.

| Step | What fails it |
|---|---|
| stamps | a changed .js/.css whose `?v=` in index.html is old (run `web/stamp.sh`) |
| syntax | a page script that does not parse |
| languages (code) | a key of the German tables missing in en or hu; German UI text written into app.js (`i18n-static.js`, uses a JS parser). The owner's laptop sync panel is excepted between `i18n-owner-start` / `i18n-owner-end`. |
| screens | page error, failed request, sideways scroll, "undefined"/"NaN"/…, a control without a name, a phone tap target under 44 px; today's look and draft E, every tab, trips, Alle Reisen |
| fit | on a small phone (320, 360 px; de, en, hu) a control or text runs past the screen edge or out of a parent that hides overflow (home, every tab, an opened day down to its last button) |
| languages (screen) | German UI text visible or read out in en/hu (trip content is allowed) |
| overlaps | two map marks touching at zoom 7–12 (photo pins, day numbers, live dot and label); floating controls covering each other |
| replay | real clicks on play/speed/pause keep the right state; card and bar show the same day; camera moves at most 90 px per frame and does not zoom in and out; the replay starts at the start of the line; on a slow connection every card photo is ready when its card shows |
| accessibility | an axe-core WCAG 2 A/AA problem rated serious or critical |
| pictures | home, trips and Alle Reisen differ from the approved pictures in `specs/__screens__/` |

Test data: `fixture.js` builds the repo's example content plus a running 6-day trip with fixed dates (27 Nov – 2 Dec
2026, dummy photos from example/), and the browser clock starts at 2 Dec 2026 18:00 and keeps running (a frozen clock would stop Leaflet's camera
animations, so the replay checks would see nothing move); the clock on screen is masked in the pictures. Map tiles are replaced by empty tiles (no outside calls). `serve.sh` starts the server with that data
on port 8873; sign-in mails go to `test-results/server.log`.

- `PW_CHROMIUM=<path to a Chromium> ./verify.sh` uses a Chromium already on the machine instead of downloading one.
  Without it the checks use the Chromium Playwright already has and download one only when it is missing, for at most
  5 minutes (`PW_INSTALL_SECONDS=600` for longer); a download that fails or takes longer stops the checks with a red
  `browser` line.
- `PORT=8874 ./verify.sh` when 8873 is taken (the checks start their own server and never reuse one).
- Phone tap targets of 24–44 px are listed in `test-results/tap-targets.txt` (design notes, not failures).
- `FULL=1 ./verify.sh` runs phone and desktop in light and dark (default: phone dark, desktop light).
- `./verify.sh specs/replay.spec.js` runs only some checks.
- A picture changed on purpose: `./verify.sh --update-snapshots`, look at the new pictures, say why in the ticket.
- Report of the last run: `npx playwright show-report`.

Still for a person: whether it feels right (pace, calm), Hungarian wording, approving new pictures, real phones.
A design round by a second model on the screenshots helps too (ask Codex with the screenshots and this list:
overlap, cut text, mixed languages, spacing, contrast).
