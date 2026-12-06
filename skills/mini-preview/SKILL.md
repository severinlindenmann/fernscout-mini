---
name: mini-preview
description: Show a fernscout-mini content folder on this computer with the real server and pages, and check it the way a stranger and a signed-in family reader would see it, at phone width. Use when somebody says "show me the preview", "how does the new day look", "check it as guest", "does a visitor see this", or before every sync.
---

# mini-preview

The preview is the site: the same server and pages as the hosted blog, reading the local folder directly, on
`127.0.0.1` only. `skills/mini-preview/preview.py` starts it, checks it and stops it. It never writes into the
content folder: cache, database and keys go to `~/.cache/fernscout-mini/preview/<folder>-<hash>/`. No mail is
sent; the sign-in code for the preview reader is read from the server log.

When the `mini` command is installed (`mini preview`, FERN-15) the tool uses it; until then it runs the server
binary from `server/` (built with cargo on first use) or the one named in `MINI_SERVER_BIN`.

## Steps

1. Start: `python3 skills/mini-preview/preview.py start --content <folder> [--port 8790]`.
   It prints the address. In an orch workspace keep it as a service instead of a loose process:
   `orch services add "mini preview" --id mini-preview --ticket <id> -- python3 skills/mini-preview/preview.py start --content <folder> --foreground`.
2. Check: `preview.py check --content <folder>`. It signs in a preview reader, then for every trip compares what a
   visitor and a reader get with what the folder says (published days and photos, visibility rules), makes sure
   visitors get no costs, and tries to open every guest-only photo as a visitor (must be `404`). Exit 0 = every
   view matches the folder. It also prints a reader link (`?g=<token>`) for a browser.
3. Look: `preview.py shot --content <folder> --out <scratch folder> [--path '<page path>']` takes screenshots as
   visitor and as reader at phone width (390 × 844) and desktop (1280 × 800) with headless Chromium
   (`--use-mock-keychain --password-store=basic`). Open them (Read tool) and look: does the new day show, are the
   photos there, is anything guest-only on the visitor shots? Tell the owner what you saw, with the pictures.
4. Stop when done: `preview.py stop --content <folder>` (or `orch services stop mini-preview`).

A day that is missing from both views is usually a draft (`"status": "draft"`, counted in the `drafts` column)
or a file that is not valid JSON (run `new_day.py check`, skill `mini-new-day`).

## Worked example (example/)

```console
$ python3 skills/mini-preview/preview.py start --content example/content --port 8797
preview: http://127.0.0.1:8797/  (pid 8967, log ~/.cache/fernscout-mini/preview/content-a4c3ae87/server.log)
$ python3 skills/mini-preview/preview.py check --content example/content
trip                          visitor days/photos  reader days/photos  drafts
beispielreise-2026                          2 / 3               3 / 6  0

reader view in a browser: http://127.0.0.1:8797/?g=s1.…
all views match the folder
$ python3 skills/mini-preview/preview.py shot --content example/content --out /tmp/shots
ok   /tmp/shots/visitor-phone.png
ok   /tmp/shots/visitor-desktop.png
ok   /tmp/shots/reader-phone.png
ok   /tmp/shots/reader-desktop.png
$ python3 skills/mini-preview/preview.py stop --content example/content
stopped (pid 8967)
```

The demo trip is public with one guest day (day 2) and one guest photo on it: a visitor gets days 1 and 3 with
3 photos, a reader all 3 days with 6 photos, and the guest photo answers `404` to a visitor.
`test_preview.py` runs this on a copy, then turns day 3 into a draft and checks that both views drop it, and that
the server wrote nothing into the folder.

Known gap (29 Nov 2026): the pages in `server/web/` are still the prototype and load their map library from the
mockup folder, so the screenshots show an empty shell. The reader front end comes with FERN-17; until then the
`check` step is what tells whether a day is visible to the right people.

Tests: `skills/run-tests.sh` (needs the server built, or `MINI_SERVER_BIN`).
