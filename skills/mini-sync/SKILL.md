---
name: mini-sync
description: Put new days and photos of a fernscout-mini content folder online and bring the phone's GPS and the weather back - privacy check first, a dry run the owner can read, then the sync, then a check that server and folder match. Use when somebody says "sync", "put it online", "upload today", "is the site up to date", or after a new day was approved for publishing.
---

# mini-sync

The laptop folder is the truth; the hosted site gets only content files (`config.json`, `guests.json`,
`trips/**`, `figures/**`, `gps/**`, `weather/**`), never code. `skills/mini-sync/sync.py` wraps the sync with the
checks around it:

- `plan`: a dry run. Lists new and changed files, files that would be deleted on the server, and the GPS and
  weather files that would come back. Changes nothing.
- `run`: privacy check (skill `mini-privacy-check`; anything to fix or look at stops it), then the sync, then the
  manifest again to prove server and folder match.

The sync itself is `mini sync` (FERN-15) when the `mini` command is installed. Until then `run` uses a small
stand-in with the same API steps: PUT new and changed files with their SHA-256, DELETE removed ones (more than 10
only with `--yes`), GET `gps/` and `weather/` back after the server merged them. The stand-in has no resume and
no parallel uploads; for a big first upload wait for `mini`.

## Rules

- **Token**: `mini login <url>` stores it in the Keychain (service `fernscout-mini`, account = the address);
  `sync.py` reads it from there, or from `MINI_TOKEN` for one command (e.g. `MINI_TOKEN=$(pass-cli …)`).
  Never print it, never write it to a file, a ticket or a commit.
- **Only after the owner's yes.** Drafts do not show online, but a day with `"status": "published"` goes live the
  moment its file lands. Show the owner the `plan` (in plain words: "2 new days, 33 photos, 1 deleted") before `run`.
- **Deletes**: more than 10 deletes, or deleting `config.json` / `guests.json`, needs `--yes`; a folder with no
  `config.json` and no trips is refused while the server has content (wrong `--content`). Never pass `--yes`
  without the owner seeing the list.
- **Private trips** (`"visibility": "private"` or `"sync": false` in `trip.json`) stay on the laptop. If such a
  trip was synced before, its files are still online and the plan says so; `run --remove-private` deletes them
  there (after the owner's yes).
- GPS and weather logs are never deleted on the server; they are merged by time on both sides.

## Steps

1. `python3 skills/mini-sync/sync.py plan --content <folder> --url <server>` and tell the owner what would go up
   and what would be deleted.
2. After a yes: `sync.py run --content <folder> --url <server> [--home LAT,LON,RADIUS_M]`. If the privacy check
   stops it, fix the findings (skill `mini-privacy-check`) and run again; `--skip-privacy` only when the owner
   looked at the findings and said they are fine.
3. Read the last lines: `sent …, deleted …, brought back …, failed …` and `server matches the folder`. Failed
   files: run again (sending is safe to repeat). Exit 0 = done and matching.
4. Optional: open the site as visitor and as reader (skill `mini-preview` shows the same pages locally).

## Worked example (example/)

A local server with an empty content folder stands in for the hosted site:

```console
$ HOST=127.0.0.1 PORT=8798 DATA_DIR=/tmp/sy/server MINI_SYNC_TOKEN=sync-test MINI_SECRET=x \
    server/target/release/server &
$ export MINI_TOKEN=sync-test
$ python3 skills/mini-sync/sync.py plan --content /tmp/sy/laptop --url http://127.0.0.1:8798
to http://127.0.0.1:8798/
  up:     15 new, 0 changed (0.8 MB; 3 new days, 6 photos)
          + config.json
          + figures/test-beispielreise.json
          + gps/2026-10.jsonl
          + trips/beispielreise-2026/entries/2026-11-01-tag-1-ankunft.json
          …
  delete: 0
  back:   0 GPS / weather files
$ python3 skills/mini-sync/sync.py run --content /tmp/sy/laptop --url http://127.0.0.1:8798
…
sent 15, deleted 0, brought back 2, failed 0 (stand-in (mini not installed), 0.0 s)
server matches the folder
$ python3 skills/mini-sync/sync.py run --content /tmp/sy/laptop --url http://127.0.0.1:8798
…
nothing to send, nothing to bring back
```

"Brought back 2": the server merged the GPS and weather logs line by line and the merged files came back.
`test_sync.py` runs this against the real server binary and also checks: a removed day is deleted on the server,
a GPS point the phone sent in the meantime lands in the laptop's `gps/` file, a trip with `"sync": false` is not
sent, a privacy finding stops the run before anything is sent, and a wrong token is refused.

Not yet tried: the `mini sync` path itself (the CLI is still being built in FERN-15). `sync.py` calls it as
`mini sync --dir <folder> --url <server> --json` and reads `sent`, `deleted`, `pulled`, `failed`, `ok` from its
JSON report, as FERN-15's work in progress prints it.

Tests: `skills/run-tests.sh` (needs the server built, or `MINI_SERVER_BIN`).
