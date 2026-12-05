# mini: fernscout-mini on the laptop

```sh
cargo build --release -p mini          # from the repo root; the binary is target/release/mini
mini login https://publish.example.org/a/travel   # asks for the sync token (MINI_SYNC_TOKEN of the server)
cd ~/travel                             # your content folder (config.json, trips/, gps/, weather/, figures/)
mini preview --open                     # the site on http://127.0.0.1:8780/, from this folder
mini sync --dry-run                     # what would go up
mini sync                               # send it
```

## login

`mini login <url>` reads the token from the terminal (not shown) or from stdin
(`pass-cli item view … | mini login <url>`), checks it against `api/sync/manifest`, and only then saves it in the
macOS login Keychain (generic password, service `fernscout-mini`, account = the server address). The token is never
written to a file; `~/.config/fernscout-mini/config.json` only remembers the address. `mini logout` removes it.

`MINI_TOKEN` in the environment is used instead of the Keychain when set (CI, other systems).
`MINI_KEYCHAIN_SERVICE` and `MINI_CONFIG_DIR` change the Keychain service and the config folder (the tests use
their own, so they never touch the real item).

## sync

One run (plan, "What one sync does"; API in `docs/api.md`, "Sync"):

1. Scan `trips/`, `gps/`, `weather/`, `figures/`, `config.json`, `guests.json` (sha256, cached in `.mini/hashes.json`
   by size and mtime, so the second run reads no photo again). Hidden files and names with `\` or `:` are left out.
   A trip whose `trip.json` says `"visibility": "private"` or `"sync": false` stays on the laptop (and is removed
   from the server if it was there).
2. `GET api/sync/manifest` and diff by sha256.
3. `PUT` new and changed files, 4 at a time, streamed, each with `X-Sha256`.
4. `DELETE` files the server has and the folder no longer has. More than 10 need a yes (asked in the terminal,
   or `--yes`); so does any delete in a top folder (`trips/`, `figures/` …) that is empty here. A folder or file
   that cannot be read, a link to a folder or a link to a file outside the folder stops the sync before anything
   is sent.
5. GPS and weather logs (`gps/*.jsonl`, `weather/*.jsonl`, `weather/now.json`, `weather/forecast.json`): the server merges them by
   timestamp. When the laptop has nothing the server lacks, only the server's copy is downloaded; otherwise the
   laptop's file goes up, the server merges, and the merged copy comes back. The laptop's old file is kept in
   `.mini/backup/` first (lines without a timestamp are dropped by the merge), and a log that changed on the
   laptop during the sync is left for the next one. Logs only the server has (the phone
   sent them) are downloaded. A sync never deletes a log.
6. Comments and reactions: `GET api/sync/inbox` into `.mini/inbox.json` (read-only copy, shown by the preview).
7. The manifest is checked again.
8. Contacts (see below): the readers come down into `private/contacts.json`; changes made in the file go up with
   `--contacts-up`. Then one summary line, as on the sync sheet:

```
2 new days, 33 photos, config changed · 35 files · 28 MB · 41 s
Back: GPS and weather (1 file), 3 new comments
```

`--lang de` (or `MINI_LANG=de`) gives the German line: `2 neue Tage, 33 Fotos, Einstellungen geändert · 35 Dateien · 28 MB · 41 s`.
A sync with no change sends nothing (no `PUT`, no `DELETE`) and says `Everything in sync, nothing sent`.

**Breaks.** Each request is tried again after 1, 2, 4, 8, 15, 30, 30 and 30 s (network errors, 5xx, 429). If it
still fails the run stops, says `Interrupted: …`, and keeps `.mini/sync-state.json`. The next `mini sync` says
that the last one broke off and sends only what the server does not have yet (the server writes every upload to a
temp file and renames it, so a broken upload leaves nothing half). Exit code 2 when interrupted or a file was
refused, 1 for errors before anything was sent.

### Contacts: `private/contacts.json`

The site's readers as a private list on the laptop, for later skills (an e-mail to friends and family). Every
`mini sync` writes it from `GET api/sync/contacts` (docs/api.md, "Contacts"): one file, sorted by e-mail, the same
bytes for the same list.

```json
{"about": "Private: …", "contacts": [
  {"email": "anna@example.ch", "name": "Anna", "status": "active", "source": "server", "invitedBy": "owner",
   "firstSignIn": 1795939000, "lastSignIn": 1795939600, "lastSeen": 1795939600, "group": "family"}
]}
```

- `status`: `active` (may sign in), `pending` (asked for access, not invited), `removed` (blocked).
- `source`: `server` (as on the server), `guests.json` (on the invite list, never signed in), `local` (added in
  the file, not sent yet), `edited` (changed in the file, not sent yet).
- `invitedBy`: `owner` (you added or approved them, or they are in `guests.json`), `link` (they signed up
  through a group invite link, see below) or `self` (they asked).
- `group`: the group of the invite link they signed up through, or the one you gave them (`null`: none).
- `lang`: the reader's language for the weekly teaser (`de`, `en`, `hu` …; set when they sign in, you can
  change it). `mail`: `weekly` or `off` (no teaser; set by you or by their own unsubscribe).
- Times are Unix seconds. Fields you add yourself (`"note"`, `"phone"` …) are kept on every sync.

**Changing it.** Add a person (`email` and `name` are enough: they are then invited and may sign in), change a
name or a group (`a-z 0-9 -`, `""` for none), set `"status": "removed"` to block someone or `"active"` to let them in (also a `pending` request), or take
a person out of the list (that blocks them too). A plain `mini sync` sends none of it and says how many changes
wait; `mini sync --contacts-up` sends them. With `"contacts": {"syncUp": true}` in `config.json` additions and
edits go up on every sync, but blocks and removals still only with `--contacts-up`.

**Conflicts.** For one person the newer change wins: the server's last change (a sign-in under another name, an
access request, an approval) against the time the file was saved. The losing side is replaced and the summary
names the person. A block from you always holds. A reader who signs in again under another name replaces your rename (newest
wins). What the server had at the last sync is kept in
`private/.contacts-state.json` (same privacy as the list), so a change in the file can be told from a change on
the server. A rename alone never sends a status, so it never approves a request or lifts a block. An unknown
status (`"blocked"`) changes nothing and is reported; a new person with one is not sent. A file saved while the
sync runs is left alone for the next sync.

**Private.** `private/` is never scanned or uploaded (the server refuses the path anyway), never served by the
site or the preview, and mini writes `private/.gitignore` (`*`) so it stays out of any git repository; the folder
is `0700`, the file `0600`. When the address of a contact is in a file about to be uploaded (a day's text, a
caption), the sync says `Careful: … from your contacts is in …` (`guests.json` does not count: readers never get
it). A broken `contacts.json` is left alone and the sync goes on with a warning.

`--json` prints the whole result (also used by the preview). `--rehash` reads every file again instead of trusting
size and modification time (after copying files with their old dates). Redirects are never followed, so the token
cannot be carried to another address; give `mini login` the final address.

## preview

`mini preview` runs the site's own server (the `server` crate: same router, same `api/`, same pages from
`server/web/`) on 127.0.0.1, reading the content folder in place: a saved file shows on the next reload. Its own
state is in `.mini/preview/` (image cache, a SQLite with the comments from the last sync). Nothing in `.mini/` is
ever synced.

The page is shown **as guest** (a local reader "Vorschau" is signed in for every request: guest-only days, costs,
comments) or **as stranger** (every sign-in is stripped: the public view). The preview answers only to
`127.0.0.1`, `localhost` and `[::1]` with its own port in the `Host` header.

### Preview API (for the preview bar in the web UI)

Only on the preview, never on the hosted site. POSTs to `api/preview/*` need the header `X-Mini-Preview: 1`; any
write with a foreign `Origin` or `Sec-Fetch-Site: cross-site` is refused. The page's own sign-in is ignored (the view
comes from "view as"), `?g=` is refused, and `api/auth/signout` answers without ending the preview reader. Every response of the
preview carries `X-Mini-Preview: 1`, so the page can tell it runs locally.

| | |
|---|---|
| `GET api/preview` | `{"local": true, "as": "guest"\|"stranger", "folder": "travel", "remote": "https://…/", "signedIn": true, "syncing": false, "lastSync": {"finished": true, "planned": 35, "sent": 35, "started": …}}` |
| `POST api/preview/as` | `{"as": "guest"}` or `{"as": "stranger"}` |
| `GET api/preview/changes[?lang=de\|en]` | what a sync would send: `plan.upload[] {path, size, new}`, `plan.delete[]`, `plan.logs[]`, `plan.pull[]`, `plan.counts {daysNew, photos, settings, …}`, `plan.files`, `plan.bytes`, `text[]` (the summary line). `409` before `mini login`. |
| `POST api/preview/sync[?lang=][&yes=1]` | starts a sync → `202`. `yes=1` allows more than 10 deletions. `409` while one runs. |
| `GET api/preview/sync` | `{"running": true, "progress": {"phase": "upload", "filesDone": 12, "filesTotal": 35, "bytesDone": …, "bytesTotal": …}, "result": null}`; when done `result` is the report (`ok`, `sent[]`, `deleted[]`, `pulled[]`, `counts`, `newComments`, `bytes`, `secs`, `interrupted`, `text[]`). |

## mail

The weekly teaser (skill `skills/mini-mail`, server side docs/api.md "Weekly teaser mail"). A draft is
`mail/<ISO week>/` in the content folder (`mail.json`, `<lang>.md`, `map.jpg`, `sent.jsonl`); `mini sync` never
uploads it.

```sh
mini mail draft [--week 2025-W36] [--trip <id>] [--force] [--offline]
mini mail preview [<week>] [--open] [--to you@example.ch]
mini mail test [<week>] [--to you@example.ch]
mini mail send [<week>] [--yes] [--only a@example.ch,b@example.ch]
mini mail status [<week>]
```

- `draft` picks the days since the last teaser that went out (else the last 7), the day for the button and a
  photo (most hearts in `.mini/inbox.json`, else the newest day with a photo), writes `mail.json`, a first
  `<lang>.md` per language (config.json `languages` plus every contact's `lang`, `TODO` where the two sentences
  go) and draws `map.jpg`: the week's route, the day places and where you are now on quiet map tiles
  (config.json `mail.tiles`, default OpenStreetMap greyed out; `@2x` URLs are 512 px tiles; `{key}` in the URL is
  filled from MINI_TILES_KEY; `mail.quiet` and `mail.mapCredit` override; cached in `.mini/tiles/`). When a tile
  does not load the map is drawn without tiles and without a credit line; `--offline` does that on purpose. Existing texts are kept unless
  `--force`.
- `preview` serves the page on 127.0.0.1 (port 8790 or the next free one): recipients by language from
  `private/contacts.json` (uncheck a person, or give them another language for this mail), every language as the
  real mail at desktop and phone width, "Testmail an mich", "Text ändern" (opens the `.md`; the page reloads when
  it is saved), and Send with progress and Stop. It answers only requests for 127.0.0.1 and JSON posts.
- `test` sends every language to `--to` or config.json `"mail": {"testTo": "you@example.ch"}`.
- `send` asks first (or `--yes`), refuses while a text says `TODO`, waits for the server and writes
  `sent.jsonl`; `mail.json` then says `"status": "sent"`. Sending the same week again reaches only the ones left.
- Against a server without a mail account (log mode) the mails land in the server's `$DATA_DIR/outbox/<week>/`.

## Tests

```sh
cargo test -p mini          # unit tests + cli/tests/sync_e2e.rs (real server on a local port, example/content)
sh cli/e2e-example.sh       # the built binaries: login (Keychain, own service), sync twice, phone GPS, preview, logout
sh cli/e2e-contacts.sh      # the built binaries: readers come down, a local addition goes up with --contacts-up
sh cli/e2e-mail.sh          # the weekly teaser against a local server in log mode: draft, preview, test, send, link, unsubscribe
```

## Not done here

- Photos are sent as they are: no 2000/640 px copies (the server resizes on first view) and no EXIF location
  stripping or HEIC conversion yet (plan step 4).
- The preview bar itself is part of the web UI (FERN-17); it uses the Preview API above.

### Group invite links: `mini invite`

```
mini invite new family                 # New invite link for family: https://…/family/k7m2qx9pab
mini invite new altyca --code altyca-2027
mini invite list                       # group, how many signed up through it, active or stopped, link
mini invite stop family/k7m2qx9pab     # or the code, the whole link, or just `family` (all its links)
```

Send the link to the group. Whoever opens it can sign in with first name and e-mail, also when `config.json`
says `guest.allow: "invited"`, and is saved with that group: the next `mini sync` shows them in
`private/contacts.json` with `"group": "family"` and `"invitedBy": "link"`. They can come back later without the
link. A stopped link lets nobody new in; who came in through it stays in (block them in the contacts as usual).
A reader keeps the first group they got; change it in the contacts file and send it with `--contacts-up`.
Group names are 1-30 of `a-z 0-9 -` and cannot be a path of the site (`api`, `media` …). Details: docs/api.md,
"Invite links".
