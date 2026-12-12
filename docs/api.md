# fernscout-mini HTTP API

The contract between the server (`server/`), the `mini` CLI (`cli/`), the iPhone app (`ios/`) and the web pages.
The server ticket owns this file; other parts read it and ask there for changes.

All paths are **relative**: the app may run under a prefix (for example `https://publish.severin.io/a/travel/`),
so clients join them to their base URL and never assume `/` is the root. Everything is JSON (UTF-8) unless stated.

## Conventions

| | |
|---|---|
| Errors | Status code plus `{"error": "<plain text>"}`. |
| `401` | Missing or wrong token or session. |
| `403` | Not allowed here (path outside the sync folders, feature turned off). |
| `404` | Missing. Also returned for things that exist but are guest-only, so a visitor cannot tell them apart. |
| `503` | The endpoint is off because its token is not set on the server. |
| Times | Unix seconds (UTC) unless the field is a date string from the content files. |
| Caching | JSON from the content folder: `ETag` and `Cache-Control: no-cache` (public) or `private, no-cache` (signed-in reader), with `Vary: Cookie, Authorization`. Send `If-None-Match` to get `304`. Media: `public, ...` only for photos a stranger may see, `private, ...` for guest-only ones. Everything else from `api/`: `private, no-store`. Every error answer: `no-store`. |

### Who is calling

| Caller | How it proves it | Gets |
|---|---|---|
| Visitor | nothing | public trips, days and photos only; no costs or budget |
| Reader (signed in by e-mail) | cookie `mini_session`, or `Authorization: Reader <token>` (`Bearer` works too), or `?g=<token>` as a fallback where cookies are not available | everything a visitor gets, plus guest-only trips, days and photos, costs, comments, reactions, live position |
| Laptop (`mini sync`) | `Authorization: Bearer <MINI_SYNC_TOKEN>` (or `?t=`) | `api/sync/*` (contacts too), `api/readers*`, deleting any comment |
| Phone | `Authorization: Bearer <MINI_GPS_TOKEN>` (or `?t=`) | `POST api/gps` only |

The sync token cannot post GPS points and the GPS token cannot sync.

## Server settings (environment)

| Name | Meaning | Default |
|---|---|---|
| `HOST`, `PORT`, `DATA_DIR` | set by orch | `127.0.0.1`, `8000`, `.data` |
| `MINI_SYNC_TOKEN` | laptop token | unset: sync endpoints answer `503` |
| `MINI_GPS_TOKEN` | phone token | unset: `api/gps` answers `503` |
| `MINI_SECRET` | signs reader sessions and code hashes | unset: random key kept in `$DATA_DIR/secret.key` |
| `MINI_SMTP_URL` | mail account for sign-in codes: `smtps://user:pass@host:465` or `smtp://user:pass@host:587?tls=required` | unset or `log`: the code and link are written to the server log instead of mailed (development) |
| `MINI_MAIL_FROM` | sender, e.g. `Sevi + Viki <travel@example.org>` | required when `MINI_SMTP_URL` is set |
| `MINI_PUBLIC_URL` | base URL used in the mailed link and the cookie path, e.g. `https://publish.severin.io/a/travel/` | required with `MINI_SMTP_URL` (the server will not start without it); log mode only: `http://<Host header>/` |
| `MINI_MAIL_PER_HOUR` | sign-in mails per hour for the whole server | `100` |
| `MINI_IP_PER_HOUR` | sign-in attempts per client address per hour (every `start`, every failed `verify` / `link`); IPv6 counts per /64 | `30` |
| `MINI_TRUSTED_PROXIES` | comma list of proxy addresses or ranges (`10.213.0.0/16`) whose `X-Forwarded-For` is believed (loopback always is); the client is the right-most entry that is not a trusted proxy, else the TCP peer. On orch publish: `10.213.0.0/16` (the app's network gateway; publish passes exactly the visitor) | none |
| `MINI_MAX_FILE_MB`, `MINI_MAX_VIDEO_MB` | upload limits (video = `.mp4 .mov .m4v .webm`) | `25`, `500` |
| `MINI_WEATHER_URL` | weather URL template with `{lat}` `{lon}` (open-meteo `current` format) | open-meteo forecast |
| `MINI_WEATHER_MIN_SECS` | minimum seconds between weather fetches | `600` |
| `MINI_FORECAST_URL` | forecast URL template for `api/weather`, with `{lat}` `{lon}` (open-meteo format with `current`, `hourly`, `daily`, `timezone=auto`) | open-meteo, 6 days |
| `MINI_FORECAST_MIN_SECS` | minimum seconds between forecast fetches | `1800` |
| `MINI_MAIL_GAP_MS` | milliseconds between two weekly teaser mails; never less than 1000 | `1000` |
| `MINI_SEED_DEMO=1`, `DEMO_DIR`, `WEB_DIR` | container demo seed and static folder | |

### config.json keys the server reads

`title`, `tagline`, `languages` (or `locales`), `currency` (or `baseCurrency`), `visibility` (`public` | `guest`,
default for trips without one, default `guest`), `live.enabled`, `live.delayHours` (6), `live.precision`
(`town` | `exact`), `live.hideAround[] {lat, lon, radiusM}`, `live.public` (`false` hides the place from visitors,
default shown), `live.publicPrecision` (`city` = nearest big city, the default, | `exact`), `guest.allow` (`invited` | `anyone`, default
`invited`), `guest.sessionDays` (365), `guest.comments` and `guest.reactions` (`false` turns them off).
Changes take effect on the next request.

`plan.json` next to `config.json` is the plan of the next big trip (see `GET api/plan.json`).

`guests.json` next to `config.json` is the invite list for `guest.allow: "invited"`:
`["anna@example.com", {"email": "bela@example.com", "name": "Béla"}]` or `{"guests": [...]}`. It syncs like
content and is never sent to readers.

---

## Health

### `GET health`
`200 ok` (text). Used by orch.

## Trips (visitor or reader)

### `GET api/index.json`
The trip list, newest first.

```json
{
  "title": "Beispielreise", "tagline": "…", "locales": ["de", "en"], "currency": "CHF",
  "trips": [{
    "id": "beispielreise-2026", "title": "…", "tagline": "…", "from": "2026-11-01", "to": "2026-11-03",
    "cover": "media/beispielreise-2026/tag-1-ankunft/cover.jpg", "countries": ["CH"], "people": ["Test"],
    "vis": "public", "days": 3, "photos": 6, "center": [46.8, 7.7], "hasTrack": true,
    "route": [[46.95, 7.45], [46.8, 7.9], [46.9, 7.6]],
    "costTotalCHF": 120.5, "budget": {"total": 300, "currency": "CHF"}
  }],
  "plan": true
}
```
`costTotalCHF` and `budget` only for readers. Guest-only trips are missing for visitors.

- `plan`: `true` when `GET api/plan.json` has a plan for this caller. The page asks for the plan only then.
- `center`: where the trip happened, for its pin on the map of all trips: the middle of the busiest cluster of
  days (every day counts; days more than 500 km from the busiest one are left out, so one photo at the home
  airport does not move it), 4 decimals. `null` when no day has a place.
- `route`: a thin line through the trip for the trip list and the map of earlier trips, `[[lat, lon], …]`
  with 3 decimals and at most 40 points. Per date it follows that date's track pieces, else the places of its
  entries (by time); then it is simplified (about 1 km). It is built from the same view as the trip JSON, so a
  visitor's line has public days only. Missing when fewer than 2 points are left.

### `GET api/trips/<id>.json`
One trip (`.json` is optional). `404` for a missing trip and, for visitors, for a guest-only one.

```json
{
  "id": "…", "title": "…", "tagline": "…", "intro": "…", "accent": null, "from": "2026-11-01", "to": "2026-11-03",
  "vis": "public", "cover": "media/…", "people": ["Test"], "countries": ["CH"],
  "budget": {…}, "costTotalCHF": 120.5,
  "booked": [{"label": "Flug Zürich–Bern", "amount": 80, "category": "flights", "currency": "CHF"}],
  "entries": [{
    "id": "2026-11-02-tag-2-am-see", "date": "2026-11-02", "time": "10:00", "tz": "Europe/Zurich",
    "title": "Am See", "title_en": "At the lake", "text": "…", "text_en": "…",
    "place": "Seeberg", "country": "Schweiz", "cc": "CH", "ll": [46.8, 7.9],
    "weather": {"code": 3, "tempMax": 12, "tempMin": 4, "precipitation": 0, "windMax": 10},
    "costs": [{"amount": 50, "currency": "CHF", "category": "…"}],
    "transport": {"mode": "bus", "from": null, "to": null}, "tags": [], "vis": "guest",
    "media": [{"src": "media/beispielreise-2026/tag-2-am-see/p0.jpg", "v": "00a1b2c3d4", "type": "image",
               "caption": "Bild 1", "w": null, "h": null, "vis": "guest"}]
  }],
  "track": [{"day": "2026-11-01", "mode": "train", "pts": [[46.95, 7.45], …]}],
  "figures": "figures/beispielreise-2026.svg?v=00a1b2c3d4"
}
```
`figures`: where the drawing of the travellers is (`GET figures/<name>.svg`), with a version that changes
with the file; `null` when there is none. It is the file `trip.json` names in `"figures"` (a plain file name in
`figures/`), else `figures/<trip id>.svg`, else `figures/party-default.svg`, whichever exists first.
Built from the folder (`trips/<id>/trip.json`, `entries/*.json` with `status: "published"`, `track.json`,
`media/`) on each request and cached until a file changes, so a synced day shows at once.
`booked`: costs paid before the trip (flights, hotels booked ahead), from `trip.json` `costs.items`; always a list
(empty when there are none). `costTotalCHF` counts the CHF costs of the days and of `booked`.
Visitors get no `budget`, `costTotalCHF`, `booked` or entry `costs`, and only entries and media whose `vis` is `public`;
`track`, `countries` and `cover` are built from those public days only (the route of a date that also has a
guest entry stays hidden; `hasTrack` is false when no public piece is left). In the content files a `visibility`
other than missing, `public` (or `trip` on days and media) counts as guest, so a typo never makes anything public.
Entry `id` is the entry file name without `.json`; comments and reactions use it as `day`.

`film` (PER-147): the trip's film, one summary video, or `null`:
`{"src": "media/<id>/film/film.mp4", "v": "<v>", "poster": "media/<id>/film/poster.jpg?v=<v>" or null, "vis": "guest"}`.
It is the first video in `trips/<id>/media/film/` (a file named `film.*` first, `.mp4 .mov .m4v .webm`), with
`poster.jpg`/`poster.png` beside it. Readers only, unless `film.json` there says `{"visibility": "public"}` and
the trip is public (a film may show guest days). Load it as `<src>?v=<v>` (media below, with `Range`).

## Plan of the next big trip (visitor or reader)

### `GET api/plan.json`
From `plan.json` in the content folder (synced like `config.json`).
```json
{
  "vis": "guest",
  "stops": [{"c": "TH", "n": "Bangkok", "lat": 13.75, "lon": 100.5, "d": 4, "from": "03-01", "to": "03-04",
             "tx": 33.3, "tn": 25.0, "rain": 10, "sun": 10.9}],
  "options": [{"c": "KR", "n": "Südkorea", "lat": 37.57, "lon": 126.98, "from": "04-14",
               "when": "Mitte April – Anfang Mai", "why": "…", "tx": 18.4, "tn": 8.8, "rain": 27}]
}
```
`stops`: the places in order: country code `c`, name `n`, `lat`/`lon`, days `d`, `from`/`to` as `MM-DD`,
usual highest and lowest temperature `tx`/`tn` (°C), chance of a rainy day `rain` (%), sun hours `sun`.
`options`: places that may still be added, with `when` and `why` in words. Optional `n_en`, `when_en`, `why_en`,
`note`, `note_en`. Only these fields are passed on; a stop or option without numeric `lat`/`lon` is left out.

The file is `{"visibility": …, "stops": […], "options": […]}` or a bare list of stops. Visibility works as for a
trip: missing → `config.json` `visibility` (default `guest`), `public`, any other value → guest. Visitors get a
guest-only plan as `404`, and in a public plan they get no stop or option that has its own `visibility` other
than `public`. `404` also when there is no plan file, it does not parse, or no stop is left. Cached like the trip
JSON (`ETag`, `no-cache` / `private, no-cache`).

`film` (PER-147): the film of the planned trip, as for a trip, from the folder `plan/` (not from `plan.json`:
`travel-budget site-plan` rewrites that file), served at `media/plan/<file>`; `null` when there is none, and for
visitors unless the plan is public and `plan/film.json` says `{"visibility": "public"}`.

## Traveller figures (visitor or reader)

### `GET figures/<name>.svg`
The drawing of a trip's travellers, from `figures/` in the content folder (made by fernscout's figure renderer
from `figures/*.json`; only `.svg` files are served, never the `.json`). Use the trip's `figures` field.
- A visitor gets it when a public trip shows it; a reader when any trip shows it. `party-default.svg` is for
  everyone. Everything else, including files no trip names: `404`, the same as a missing file.
- `Content-Type: image/svg+xml`, `ETag`, `X-Content-Type-Options: nosniff`, and a `Content-Security-Policy`
  with `sandbox` so the file opened on its own runs no script.
- `Cache-Control`: with `v` → `public|private, max-age=31536000, immutable`; without → `public|private, no-cache`.

## Media (visitor or reader)

### `GET media/<trip>/<day>/<file>[?w=320|640|1280|2000][&v=<v>]`
Use `src` and `v` from the trip JSON: `<src>?w=1280&v=<v>`. `320` is for photo pins on the map.

- `w` set and the file is JPEG or PNG: a resized JPEG (never upscaled, EXIF orientation applied), made once on
  first request and kept in `$DATA_DIR/cache`. `ETag`, `If-None-Match` → `304`. Other `w` values: `400`.
- No `w`, or a video / WebP: the file as it is, with HTTP `Range` (`206`), `Last-Modified` and `Accept-Ranges`.
- `Cache-Control`: with `v` → `public|private, max-age=31536000, immutable` (`v` changes when the file
  changes); without `v` → `max-age=300, must-revalidate`. `private` for guest-only media.
- Guest-only media for a visitor, or a missing file: `404`. An image that cannot be decoded: `415`.

### `GET media/plan/<file>[?v=<v>]`
The plan's film and its poster (`plan/` in the content folder), as they are, with `Range`; `Cache-Control` as
above. A visitor gets only the film and poster of a public film of a public plan; anything else: `404`.

## Sign-in by e-mail

A reader gives a first name and an e-mail address. The server mails a 6-digit code and a link; both work once
and for 15 minutes, and either one signs in. The session lasts `guest.sessionDays` (365).

Every open code of an address works (a second request does not void the first mail). A wrong code counts
against all open codes of that address; the mailed links are not affected by wrong codes.

Limits: 5 codes per address per hour (`429`), 5 wrong tries per code (then the code is dead),
`MINI_IP_PER_HOUR` attempts per client address (`429`), at most `MINI_MAIL_PER_HOUR` mails for the whole
server (`429`). Known and unknown addresses get the same answer.

Who may sign in (`config.json` `guest.allow`):
- `invited` (default): addresses in `guests.json` right now, or approved with `POST api/readers/approve`.
  Other addresses get the usual answer but no mail, and show up as `pending` in `GET api/readers` (an access
  request, at most 1000 kept). Dropping an address from `guests.json` stops new sign-ins; sessions already
  open run on until they expire or `DELETE api/readers/<email>` ends them.
- `anyone`: every address that receives the mail.
- In both modes: whoever comes through a group invite link that still works (see "Invite links").

A removed reader can never sign in (until approved again) and their sessions end at once.

### `POST api/auth/start`
```json
{"name": "Anna", "email": "anna@example.com", "lang": "de", "invite": "k7m2qx9pab"}
```
`lang`: `de` (default), `en` or `hu`, the language of the mail. `invite` (optional): the code of a group invite
link; without it the `mini_invite` cookie set by opening the link counts. The site sends the language it shows; any
two-letter code is also kept as the reader's language for the weekly teaser (`lang` in the contacts). `name`
(optional, PER-19): only a sign-up through an invite link must send it; without it the server uses the name it knows
(reader list, then guests.json) and an empty name never replaces a known one.
→ `200 {"sent": true, "expiresIn": 900}` for every valid request. `400` bad address, or no name on an invite sign-up;
`429` limit.

The mail contains the code and the link `<MINI_PUBLIC_URL>?signin=<token>`.

### `POST api/auth/verify`
```json
{"email": "anna@example.com", "code": "615389"}
```
→ `200 {"token": "s1.…", "name": "Anna", "email": "anna@example.com", "expires": 1827475200}` and
`Set-Cookie: mini_session=<token>; Path=<path of MINI_PUBLIC_URL, else />; Max-Age=<sessionDays × 86400>; SameSite=Lax; HttpOnly[; Secure]`
(`Secure` when `MINI_PUBLIC_URL` is https; the path keeps other apps on the same host from receiving it). `401 wrong or expired code` otherwise.

### `POST api/auth/link`
```json
{"token": "<the value of ?signin= from the mailed link>"}
```
Same answer as `verify`; `401` when the link is used or expired. The page reads `?signin=` and posts it (a
plain `GET` would be used up by mail scanners that open links).

### `GET api/me`
- signed in: `{"signedIn": true, "name": "Anna", "email": "anna@example.com", "allow": "invited"}`
- session ran out: `{"signedIn": false, "expired": true, "name": "Anna", "email": "anna@example.com", "allow": "invited"}`
  (for "Willkommen zurück, Anna" with one button that calls `api/auth/start` again)
- otherwise: `{"signedIn": false, "allow": "invited"}`
- not signed in and holding a working invite link (cookie): also `"invite": {"group": "family"}`, so the page can
  say that anyone may sign in here. A wrong code counts as a wrong link guess (see "Invite links").

### `POST api/auth/signout`
Ends this session and clears the cookie. → `{"signedIn": false}`

## Readers (sync token, for the owner)

### `GET api/readers`
```json
{"allow": "invited", "readers": [
  {"email": "anna@example.com", "name": "Anna", "status": "active", "created": 1795939000, "lastSeen": 1795939600, "sessions": 1},
  {"email": "eve@example.com", "name": "Eve", "status": "pending", "created": 1795939100, "lastSeen": null, "sessions": 0}
]}
```
`status`: `active` | `pending` (asked, not invited) | `removed`. Also `group` (or `null`), `invitedBy` (`owner` | `link` | `self`),
`firstSignIn`, `lastSignIn` (Unix seconds or `null`) and `updated` (time of the last change, see "Contacts").

### `POST api/readers/approve`
`{"email": "eve@example.com", "name": "Eve"}` (`name` optional) → `{"email": "…", "status": "active"}`.
The reader then asks for a code again.

### `DELETE api/readers/<email>`
→ `{"email": "…", "status": "removed", "sessionsEnded": 1}`. Open codes for the address are dropped too.

## Contacts (sync token, for `mini sync`)

The readers for the owner's private list on the laptop (`private/contacts.json`, see cli/README.md). Kept in
SQLite with the readers; e-mail addresses never reach other readers.

### `GET api/sync/contacts`
```json
{"allow": "invited", "now": 1795940000, "contacts": [
  {"email": "anna@example.ch", "name": "Anna", "status": "active", "invitedBy": "owner", "firstSignIn": 1795939000,
   "lastSignIn": 1795939600, "lastSeen": 1795939600, "created": 1795938000, "updated": 1795939000},
  {"email": "bela@example.ch", "name": "Béla", "status": "active", "invitedBy": "owner", "firstSignIn": null,
   "lastSignIn": null, "lastSeen": null, "created": null, "updated": 0, "from": "guests.json"}
]}
```
Sorted by e-mail. `status`: `active` (may sign in) | `pending` (asked for access) | `removed` (blocked).
`invitedBy`: `owner` (added or approved by the owner, or in `guests.json`) | `link` (signed up through a group
invite link) | `self` (asked on their own, or signed in under `guest.allow: "anyone"`). `group`: the reader's
group (`null` for none), set by the invite link they signed up through or by the owner. `firstSignIn` stays; `lastSignIn` moves with every sign-in.
Addresses only in `guests.json` come with `"from": "guests.json"` and `updated: 0`.

`lang` is the reader's language (`null` = not known; set at sign-in from the site's language, by the reader with
`POST api/me/prefs` or the teaser's settings page, or by the owner). `mail` is `weekly` (gets the weekly teaser)
or `off`.

`updated` is the time of the last change to the person: added, approved, blocked, renamed, an access request,
a new language or teaser setting, or a sign-in that changed the name or the status. A sign-in under the same
name is no change.

### `PUT api/sync/contacts`
```json
{"changes": [
  {"email": "carla@example.ch", "name": "Carla", "updated": 1795941000},
  {"email": "anna@example.ch", "name": "Anna M.", "updated": 1795941000},
  {"email": "eve@example.ch", "status": "removed", "updated": 1795941000}
]}
```
At most 1000 changes (`413`). Each: `email`, optional `name`, optional `group` (1-30 of `a-z 0-9 -`, upper case
is lowered; `""` or `null` takes the group away; anything else is an `error`), optional `status` (`active` lets the person in,
also a pending request; `removed` blocks; `pending` is ignored, only the reader can ask), optional `lang`
(two letters) and `mail` (`weekly` | `off`), and `updated`, the
time the change was made on the laptop (a time in the future counts as now).
- A new address is added as invited by the owner (`active`, so it may sign in now) or straight away `removed`.
- **Newest wins**: a change older than or as old as the person's `updated` is not applied
  (`"reason": "changed on the server since"`). A block (`status: "removed"`) always applies; an older name sent
  with it is dropped.
- A block ends the person's sessions and open codes, as `DELETE api/readers/<email>`.

→ `{"results": [{"email": "carla@example.ch", "applied": true}, {"email": "…", "applied": false, "reason": "…"},
{"email": "bad", "applied": false, "error": "not a valid e-mail address"}], "contacts": [<as GET>], "now": …}`

## Invite links (sync token, for `mini invite`)

The owner makes a link per group, e.g. `<MINI_PUBLIC_URL>family/k7m2qx9pab`. Whoever opens it may sign in, also
under `guest.allow: "invited"`, and is saved with the group (`invitedBy: "link"`, `group: "family"` in
"Contacts"). They are approved by it, so they can come back later without the link. A reader who has a group
already keeps it. A stopped link lets nobody new in (a sign-in started through it before the stop fails too);
who came in through it keeps access and group. Block a reader as usual.

`GET <group>/<code>` (no token): a working link answers `303` to `../` with
`Set-Cookie: mini_invite=<code>; Path=<as the session cookie>; Max-Age=604800; SameSite=Lax; HttpOnly[; Secure]`;
a stopped link `303` with the cookie cleared; anything else is a web file as before (`404`). Sign-in takes the
code from that cookie or from `invite` in `POST api/auth/start`; a finished sign-in clears the cookie. Wrong
codes are counted per network up to `MINI_IP_PER_HOUR` (a count of their own, apart from sign-in tries); over
the limit a link answers `404`.

Group names: 1-30 of `a-z 0-9 -`, not starting with `-`, and not a path of the site (`api`, `media`, `health`,
`content`, `private`, `assets`, `static`, `index`, or a file or folder of the web pages). Codes: 10 random
characters, or the owner's own (8-40 of `a-z 0-9 -` with at least one letter and one digit). At most 200 links.

### `GET api/invites`
```json
{"links": [{"group": "family", "code": "k7m2qx9pab", "path": "family/k7m2qx9pab",
  "url": "https://example.org/a/travel/family/k7m2qx9pab", "created": 1796212800, "stopped": null, "signups": 2, "active": true}]}
```
Newest first, stopped ones too. `signups`: readers who got their group from this link.

### `POST api/invites`
`{"group": "family"}` or `{"group": "family", "code": "sommer-2027"}` → `201` with the link as above. `400` bad
or reserved group or a weak code, `409` code taken or 200 links reached.

### `DELETE api/invites/<code>`
(also `<group>/<code>`) → `{"code": "…", "group": "family", "active": false, "signups": 2}`; `404` no such link.

## Comments and reactions (reader)

Kept in SQLite (`$DATA_DIR/mini.sqlite`), not in the content folder. The name shown is the signed-in reader's;
e-mail addresses are never shown to other readers. Text is stored as typed: **the page must escape it**.
`trip` and `day` must name a published entry (`404` otherwise). `403` when turned off in `config.json`.

### `GET api/comments?trip=<id>[&day=<entry id>]`
→ `[{"id": 7, "day": "2026-11-02-tag-2-am-see", "name": "Anna", "text": "Schön!", "ts": 1795939700, "mine": true}]`, oldest first.

### `POST api/comments`
`{"trip": "<id>", "day": "<entry id>", "text": "1..2000 characters"}` → the new comment (same shape).

### `DELETE api/comments/<id>`
By its author (reader session) or the owner (sync token). → `{"id": 7, "deleted": true}`, `404` if missing or not yours.

### `POST api/react`
`{"trip": "<id>", "day": "<entry id>", "kind": "heart"}` toggles the reader's heart on a day (only `heart`
exists). With `"photo": "<file name>"` (the last part of a media `src` of that entry) it toggles the heart on
that one photo or video instead; `404` when the entry has no such file.
→ `{"day": "…", "heart": 2, "mine": true, "names": ["Anna", "Béla"]}` (plus `"photo": "p0.jpg"` for a photo)

`names`: the first names of the readers behind the hearts, oldest first, at most 200 (the names readers
gave at sign-in, as shown with comments; never e-mail addresses).

### `GET api/reactions?trip=<id>`
→ `{"<entry id>": {"heart": 2, "mine": true, "names": ["Anna", "Béla"]}, "<entry id>/<photo file>": {…}}`

Day hearts under the entry id, photo hearts under `<entry id>/<file name>` (neither contains `/`).

## Live position (reader)

### `GET api/now`
The newest GPS point at least `live.delayHours` old, never the live one.
- `{"enabled": true, "delayHours": 6, "t": 1795918000, "lat": 46.96, "lon": 7.46, "weather": {"t": …, "temp": 8.5, "code": 2, "wind": 5.0}}`
- `lat`/`lon` are snapped to a ~2 km grid unless `live.precision` is `exact` (the example config sets `exact`).
- `{"enabled": true, "delayHours": 6, "position": null, "hidden": true}` inside a `hideAround` circle,
  `"position": null` without `hidden` when there is no point yet, `{"enabled": false}` when live is off.
- `weather` is the logged weather at or before that time (within 24 h), else `null`.

### `GET api/live` (anyone, PER-20)
The place for visitors who are not signed in (the dot on the start page). Same delay and `hideAround` as `api/now`.
- `{"enabled": true, "delayHours": 6, "t": 1795917600, "lat": 46.905, "lon": 18.058, "place": "Siófok", "cc": "HU", "precision": "city"}`
- By default the point becomes the nearest big city within 300 km (`server/src/cities.rs`), else a 1-degree grid
  with `"place": null, "precision": "region"`. `live.publicPrecision: "exact"` gives the `api/now` point and the name
  of a city within 60 km (or `null`). `t` is cut to the hour; no weather.
- `"position": null` inside a `hideAround` circle or without a point yet; `{"enabled": false}` when `live.enabled`
  or `live.public` is `false`.

### `GET api/weather`
The forecast for the place readers see, kept by the server in `weather/forecast.json`. The reader's browser
never calls the weather service; the page's weather tab, its "Jetzt" line and its clock all read this.
```json
{"t": 1795939654, "lat": 46.95, "lon": 7.45, "from": "fix", "stale": false,
 "forecast": {"utc_offset_seconds": 3600, "current": {…}, "hourly": {…}, "daily": {…}, …}}
```
- The place: the `api/now` position (delayed, snapped, never inside `hideAround`) while the live trip runs
  and that position is not older than the trip's last placed day (`"from": "fix"`); else the last placed day
  of the live trip (`"from": "diary"`). The live trip is the running one, else the newest that has started.
- The place is decided on every request, so a change to `live.enabled`, `hideAround` or `precision` counts at
  once. `lat`/`lon` in the answer are always that place, never the one kept in the file.
- `forecast` is the weather service's answer (open-meteo: `current`, 6 days of `hourly` and `daily`,
  `utc_offset_seconds` of the place) without its own `latitude`, `longitude` and `elevation`. `t` is when it
  was fetched.
- Fetched only when a reader asks and the kept one is older than `MINI_FORECAST_MIN_SECS` (30 min) or more than
  10 km from the place: many readers cost one call. One fetch at a time; after a failed one the server waits a
  minute before the next.
- When the weather service does not answer, the kept forecast is served with `"stale": true` while it is under
  a day old and within 10 km; otherwise `{"forecast": null}` (the page then shows the diary's weather).

## Phone

### `POST api/gps` (GPS token)
Body: `[[t, lat, lon, mode?, alt?], …]` or `{"fixes": [...]}`, at most 20 000 points per call.
`t` Unix seconds, `mode` a string such as `on_foot`, `bike`, `car` (or `null`), `alt` metres.
→ `{"accepted": 3, "rejected": 1, "added": 2}` (`added` = points the server did not have; sending a batch
twice is safe). Points go into `gps/<YYYY-MM>.jsonl` by month (UTC). Points with impossible coordinates or
times are rejected.

For the newest point the server then fetches the current weather (open-meteo) in the background and writes it
to `weather/<YYYY-MM>.jsonl` and `weather/now.json`:
`{"t": 1795939594, "lat": 46.951, "lon": 7.452, "temp": -2.3, "code": 45, "wind": 3.4, "day": 1, "fetched": 1795939654}`.
It skips the fetch when the point is not newer than `now.json` or the last fetch is under
`MINI_WEATHER_MIN_SECS` old.

## Print files (photobook, PER-89)

For a photobook order: the owner's Mac uploads a book's PDFs under a random id, the printer (Gelato) downloads them
from a public link, and the link stops working 24 hours after its first file arrived. Kept in `$DATA_DIR/print/<id>/`,
never in the content folder: never synced, listed or served as media. The id is the secret part of the link
(22-64 characters of `A-Z a-z 0-9 _ -`, made with 128 bits or more); file names are lowercase `*.pdf`.

### `PUT api/print/<id>/<file>.pdf` (sync token)
Body: the PDF (must start with `%PDF-`, up to 1 GB; optional `X-SHA256`). → `{"path": "print/<id>/<file>.pdf",
"size": 123, "sha256": "…", "expires": 1796212800}`. `400` bad id or name, `413` too large, `415` not a PDF,
`422` sha256 mismatch. Later files of the same id keep the first file's expiry.

### `GET print/<id>/<file>.pdf` (public)
The file (`application/pdf`, HTTP Range, `no-store`, `X-Robots-Tag: noindex`), or `404` when unknown or expired
(expired folders are deleted then).

### `DELETE api/print/<id>` (sync token)
→ `{"deleted": true}`: the files go at once.

## Sync (sync token, for `mini sync`)

Paths are relative to the content folder. Allowed: `trips/**`, `gps/**`, `weather/**`, `figures/**`, `plan/**`,
`config.json`, `guests.json`, `plan.json`. Never `private/**` (the owner's contacts) or `.mini/**`. No empty parts, no part starting with `.` (so no `..`), no `\`, `:` or NUL:
`400`. Anything else: `403`.

### `GET api/sync/manifest`
```json
{"files": [{"path": "config.json", "sha256": "…", "size": 412, "mtime": 1795930000}, …]}
```
Sorted by path, `guests.json` and `plan.json` included. Hidden files and temp files are left out. Compare `sha256` with the local files to find new,
changed and deleted ones.

### `GET api/sync/file/<path>`
The file as stored (with `Range`). Used to pull `gps/*` and `weather/*` back after a merge.

### `PUT api/sync/file/<path>`
Body: the file bytes. Optional header `X-Sha256: <hex>`; a mismatch is refused with `422` and nothing changes.
Written to a temp name and renamed, so readers never see half a file. Limits: `MINI_MAX_FILE_MB` (25), videos
`MINI_MAX_VIDEO_MB` (500): `413`. A path that is a folder: `409`.
→ `{"path": "…", "size": 123, "sha256": "…"}`

**Log files merge instead of overwrite.** For `gps/*.jsonl`, `weather/*.jsonl`, `weather/now.json` and
`weather/forecast.json`:
- `.jsonl`: each line is keyed by its timestamp (array element 0, or field `t`). The result is the union of
  the server's and the uploaded lines, sorted by time. For the same timestamp the longer (richer) line wins;
  equal length keeps the server's. Lines that do not parse are dropped.
- `weather/now.json` and `weather/forecast.json`: the one with the newer `t` stays.
- → `{"path": "…", "merged": true, "added": 1, "size": 456, "sha256": "…"}`. The laptop then `GET`s the file to
  have the same copy as the server. These files are never deleted by a sync.

### `DELETE api/sync/file/<path>`
→ `{"path": "…", "deleted": true}`, `404` if missing. Empty folders above it are removed.

### `GET api/sync/inbox[?since=<ts>]`
Comments and reactions for the laptop's read-only copy (`.mini/inbox`).
```json
{"comments": [{"id": 7, "trip": "…", "day": "…", "name": "Anna", "text": "…", "ts": 1795939700}],
 "reactions": [{"trip": "…", "day": "…", "photo": null, "kind": "heart", "name": "Béla", "ts": 1795939710}],
 "now": 1795940000}
```
`photo` is the file name for a heart on one photo, else `null`. Pass the last `now` as `since` next time to get
only what is new.

## Weekly teaser mail

A short mail per week (skill `mini-mail`, `mini mail`): map with the week's route, one photo, two sentences, a
button to the day. The laptop sends the draft, the server mails it: one mail per `MINI_MAIL_GAP_MS` (at least a
second), each person once per draft (`week`), in their language, HTML (tables, inline styles, dark mode) plus a
plain-text part. No tracking pixel, no counters: the log says only `sent` or `error`. Without `MINI_SMTP_URL`
(log mode) every mail is written to `$DATA_DIR/outbox/<week>/<n>-<lang>-<address>.eml` instead.

**Who gets it**: every `active` reader the owner let in (or in `guests.json`) whose `mail` is not `off`, minus
the ones who got this week already. Their language: `lang` if the draft has it, else `en`, else `de`, else the
draft's first language.

### `POST api/mail/send` (sync token)
```json
{"week": "2025-W36",
 "mail": {"trip": "thailand-2025", "day": "2025-09-06-phang-nga-bucht", "photo": "media/thailand-2025/2025-09-06-phang-nga-bucht/a.jpg",
          "from": "2025-09-01", "to": "2025-09-07", "mapCredit": "© OpenStreetMap"},
 "texts": {"de": "<de.md>", "en": "<en.md>"},
 "map": "<PNG or JPEG, base64>",
 "only": ["anna@example.ch"], "langs": {"anna@example.ch": "en"},
 "test": false, "to": ["owner@example.ch"]}
```
- `texts`: one `<lang>.md` per language: `subject:`, `title:` (the heading; empty = the subject), `header:`, `button:`, `caption:`, `stats:`, `signature:`,
  `translated:` lines, then `---` and the text. Subject and text are required.
- `day` must be a published day of `trip`; `photo` must be an image in a published day (`400` otherwise): only
  what a signed-in reader may see goes into a mail. The photo (cropped to 3:2, 1072×715; a portrait photo keeps
  its upper part) and the map get public
  addresses `api/mail/img/<40 hex>.jpg|png` that cannot be guessed (an HMAC of the secret, the week and the bytes).
- `only` (optional): send only to these of the recipients. `langs` (optional): another language for some of them,
  for this mail only.
- `test: true` with `to` (1 to 5 addresses): every language to each of them, subject `[Test <lang>] …`, links
  that open the day but sign nobody in, no unsubscribe link, nothing in the log.
- `409` while another send runs.

→ `{"week": "2025-W36", "test": false, "total": 11, "alreadySent": 1, "languages": {"de": 6, "en": 2, "hu": 3},
"logMode": true, "secondsPerMail": 1.0}`. Sending runs in the background.

### `GET api/mail/status?week=<week>` (sync token)
```json
{"week": "2025-W36", "logMode": true,
 "job": {"week": "2025-W36", "test": false, "total": 11, "done": 4, "failed": 0, "running": true, "cancelled": false, "started": 1795940000, "finished": null},
 "log": [{"email": "anna@example.ch", "name": "Anna", "lang": "de", "status": "sent", "error": null, "t": 1795940001}]}
```
`job` is the running or last send of that week (`null` after a server restart). `log` is every person of that
week: `sent`, `sending` or `error`. `mini mail status` writes it to `mail/<week>/sent.jsonl`.

### `POST api/mail/cancel` (sync token)
Stops after the mail being sent now. → `{"cancelled": true}`. Sending again sends only to the ones left.

### `GET api/mail/img/<name>`
The photo or map of a sent draft. Public (mail programs cannot sign in), `Cache-Control: public, immutable`.

### What is in each mail
- The button and the photo: `<base>mail/open?k=<key>`; the "whole week" link: the same with `&to=week`.
  The key is personal, random, kept only as a hash, valid 30 days and **once**.
- The footer: `<base>mail/prefs?u=<token>` (stop teasers, change language; `&lang=xx` for the other
  languages of the draft), and the headers `List-Unsubscribe: <<base>api/mail/unsubscribe?u=<token>>` and
  `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058).

### `GET mail/open?k=<key>[&to=week]`
A small page (no-store, no referrer) that takes the key out of the address, then: already signed in → opens the
day; else posts the key to `api/auth/mail-key` and opens the day, with `&signin=1` when the key no longer works.
Mail scanners that only open links use nothing up. It opens `<base>?trip=<id>&day=<entry id>` (the week:
`<base>?trip=<id>&from=<date>`); **the web front end opens that day** (and shows the sign-in on `signin=1`).

### `POST api/auth/mail-key`
`{"key": "<key>"}` → like `api/auth/verify` (session for `guest.sessionDays`, cookie, `{"token", "name", "email",
"expires"}`). `401` for a key used before, expired, unknown, or for someone who may no longer sign in: a
forwarded mail never signs in a second person; they sign in with a code instead.

### `POST api/mail/unsubscribe?u=<token>`
One click (body ignored) → `{"mail": "off"}`; `404` unknown token. The person can still read the site.

### `GET mail/prefs?u=<token>[&lang=xx]` and `POST api/mail/prefs`
The settings page from the footer: teasers on or off, language (`de`, `en`, `hu`). Opening it changes nothing;
its buttons post `{"u": "<token>", "mail"?: "weekly"|"off", "lang"?: "de"}` → `{"mail": "off", "lang": "de"}`.
A change never lets anyone in: for someone only in `guests.json` the new row is not approved, so taking them off
the list still stops their sign-in.

### `POST api/me/prefs` (reader)
`{"lang"?: "en", "mail"?: "weekly"|"off"}`: the language the reader picked on the site, or teasers on or off.

## Pages

Any other path is served from the static web folder (`WEB_DIR`), `index.html` for folders.
