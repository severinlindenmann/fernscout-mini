---
name: mini-setup-server
description: Put the fernscout-mini server online as an orch publish app (docker stack) with its settings - tokens, mail for sign-in codes, public address - then fill it with the first sync and check it, asking the owner before anything that costs money, goes public or touches a live server. Use when somebody says "set up the server", "deploy the blog", "put mini online", "new tokens", "the phone needs a GPS token", or when the hosted site has to be rebuilt.
---

# mini-setup-server

The hosted blog is the same Rust server as the preview, run by orch publish as a docker app (`server/app.toml`:
`stack = "docker"`, `store = "sqlite"`, `health = "/health"`, `auth = false` because the app signs readers in
itself). Content arrives later by sync; the server image never carries it.
`skills/mini-setup-server/setup.py` helps with the parts that can go wrong quietly: it checks the app folder and
the settings before a deploy (`preflight`), makes fresh tokens (`make-env`), and checks the running site (`verify`).
It never deploys, never spends money and never sends anything except to the address given to `verify`.

## Ask first (orch ask, with a recommendation)

| Step | Why it needs the owner |
|---|---|
| the first deploy, and any deploy to a running site | it is outside this computer; on a live site readers notice |
| `reach = "public"` / `--public` | it puts the blog on the internet |
| a mail account for sign-in codes (`MINI_SMTP_URL`) | costs money (a send-only address at a small provider, or a paid Proton plan) |
| a bigger server or more disk for photos | costs money |
| new tokens on a running site | the laptop and the phone must be paired again |
| deleting the app (`orch publish delete`) | removes the hosted copy, comments and readers |

Everything else (checks, a local rehearsal, writing the settings file) you just do.

## Settings

| Name | What | Where the value comes from |
|---|---|---|
| `MINI_SYNC_TOKEN` | the laptop's token for `mini sync` | `make-env`, then the password manager, then `mini login <url>` |
| `MINI_GPS_TOKEN` | the phone's token, can only send points | `make-env`, then the phone by QR code |
| `MINI_SECRET` | signs reader sessions | `make-env` |
| `MINI_PUBLIC_URL` | the app's https address ending in `/` (mail links, cookie path) | the address orch prints |
| `MINI_SMTP_URL`, `MINI_MAIL_FROM` | the mail account for sign-in codes | the owner's choice (costs money) |

Without `MINI_SMTP_URL` the server writes codes to its log only, so readers cannot sign in yet. All names and
defaults: `docs/api.md`, "Server settings".

## Steps

1. **Rehearse locally** (no asking needed): `setup.py make-env --out <scratch>/travel.env`, start the server
   binary with that file and an empty data folder, sync the example to it (skill `mini-sync`) and run
   `setup.py verify --url http://127.0.0.1:<port> --env <scratch>/travel.env`. See the worked example.
2. **Settings for real**: `setup.py make-env --out <scratch outside the repo>/travel.env --public-url <app address>`.
   Store the three values in the password manager right away (in this workspace: skill `proton-pass`, vault
   "Agents"). Never paste a value in a ticket, a commit or a reply; never put the file in the repo.
3. **Check before the deploy**: `setup.py preflight --app server --env <file>`. Fix every `BAD`. Read the `WARN`s
   to the owner (mail, public reach). Then stage the app in a folder named after the app (orch uses the folder
   name as the app name) and add the demo content the `Dockerfile` copies (`server/demo-content/` is not in the repo):
   `rsync -a --exclude target --exclude work server/ <scratch>/travel/ && cp -R example/content <scratch>/travel/demo-content/`,
   then `setup.py preflight --app <scratch>/travel --env <file>` again.
4. **Ask** the owner: `orch ask <ticket> "Deploy fernscout-mini as the orch app travel (private network only)?"
   --option "Deploy private" --option "Deploy public" --option "Not yet" --recommend "Deploy private"`; ask
   separately about the mail account if `MINI_SMTP_URL` is still missing.
5. **Deploy** after the yes: `orch publish app <scratch>/travel --private --permanent`, then the settings:
   `orch publish env set travel --from <file>`; `orch publish env list travel` shows the names only. The app
   restarts by itself. Then delete the local settings file.
   If `orch publish app` refuses over its secret scan (identifiers like `secret` or `sync_token` in the Rust
   source; open question on FERN-12), stop and ask the owner. Do not rename code to get past it.
6. **First content**: `mini login <app address>` (token from the password manager), then skill `mini-sync`.
7. **Verify**: `setup.py verify --url <app address> --env <file or MINI_TOKEN set>`; every line `ok`.
8. **Phone**: skill `pair-phone` pairs the iPhone app with the GPS token by QR code (FERN-14), send one point, check `api/now` as a reader.
9. **Backup**: the content's truth is the laptop folder (back it up with the laptop); every `mini sync` brings GPS,
   weather and comments back into it. Reader sign-ins and sessions live only in the server's SQLite: losing them
   means readers sign in again. Ask the owner whether that is enough or whether to copy `$DATA_DIR/mini.sqlite`
   on a schedule (orch automation).

## Worked example (example/)

Local rehearsal with the server binary and the example trip (no Docker on this Mac; the container runs the same
binary with the same settings):

```console
$ python3 skills/mini-setup-server/setup.py make-env --out /tmp/su/travel.env --public-url https://publish.example.org/a/travel/
wrote /tmp/su/travel.env (mode 600) with: MINI_SYNC_TOKEN, MINI_GPS_TOKEN, MINI_SECRET, MINI_PUBLIC_URL
$ python3 skills/mini-setup-server/setup.py preflight --app server --env /tmp/su/travel.env
WARN no demo-content/ in the app folder (the Dockerfile copies it)
WARN no MINI_SMTP_URL: sign-in codes only go to the server log, so readers cannot sign in yet (a mail account costs money: ask the owner)
ready to deploy
$ (set -a; . /tmp/su/travel.env; set +a; HOST=127.0.0.1 PORT=8799 DATA_DIR=/tmp/su/data server/target/release/server &)
$ python3 skills/mini-setup-server/setup.py verify --url http://127.0.0.1:8799 --env /tmp/su/travel.env
ok   health answers ok  (200)
ok   trip list for visitors  (200)
     visitors see 0 trip(s): none
…
all checks passed
$ MINI_TOKEN=… python3 skills/mini-sync/sync.py run --content example/content --url http://127.0.0.1:8799
sent 15, deleted 0, brought back 2, failed 0 (stand-in (mini not installed), 0.1 s)
server matches the folder
$ python3 skills/mini-setup-server/setup.py verify --url http://127.0.0.1:8799 --env /tmp/su/travel.env
ok   health answers ok  (200)
ok   trip list for visitors  (200)
     visitors see 1 trip(s): beispielreise-2026
ok   no costs for visitors
ok   sync needs a token  (401)
ok   sync token accepted  (15 files on the server)
ok   GPS token cannot sync  (401)
ok   sign-in answers  ({"allow":"invited","signedIn":false})
ok   live position needs a reader  (401)
all checks passed
```

`test_setup.py` checks that `preflight` catches a missing token, equal sync and GPS tokens, mail without
`MINI_PUBLIC_URL` and `auth = true`, that `make-env` refuses to write into the repo, and runs `verify` against
the real server.

Tests: `skills/run-tests.sh` (the `verify` test needs the server built, or `MINI_SERVER_BIN`).
