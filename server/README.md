# travel-stack (fernscout-mini backend prototype)

Rust (axum + tokio + tower-http + rusqlite bundled) app for `orch publish` (stack docker, store sqlite).
Content is a folder under `$DATA_DIR/content` (trips/, gps/, weather/, figures/, config.json), read at request time, no build step.

## Env
| var | meaning |
|---|---|
| HOST, PORT, DATA_DIR | set by orch (defaults 127.0.0.1, 8000, .data) |
| MINI_SYNC_TOKEN | Bearer token for api/sync/* (unset = endpoints answer 503) |
| MINI_GPS_TOKEN | Bearer token for POST api/gps |
| MINI_GUEST_CODE | family code for POST api/guest |
| MINI_SECRET | HMAC key for guest tokens (unset = random key kept in $DATA_DIR/secret.key) |
| MINI_MAX_FILE_MB / MINI_MAX_VIDEO_MB | upload limits, 25 / 500 (video = mp4 mov m4v webm) |
| MINI_WEATHER_URL, MINI_WEATHER_MIN_SECS | open-meteo URL template ({lat} {lon}), min seconds between fetches (600) |
| MINI_SEED_DEMO=1 | copy the demo content in the image into an empty content folder |
| WEB_DIR, DEMO_DIR | static folder (/app/web), demo content (/app/demo-content/content) |

## Endpoints (all relative, no base-path prefix)
- `GET health`, `GET api/index.json`, `GET api/trips/<id>.json`: public view without a token (no costs, budget, guest days/photos; guest-only trips are 404), full view with a guest token.
- `GET media/<trip>/<day>/<file>?w=640|1280|2000&v=<hash>[&g=<guest token>]`: resized JPEG cached in `$DATA_DIR/cache`, ETag, immutable. Videos and `?w`-less requests: Range supported.
- `GET api/sync/manifest`, `GET|PUT|DELETE api/sync/file/<path>` (Bearer sync token; optional `X-Sha256` on PUT).
- `POST api/gps` (Bearer gps token) body `[[t,lat,lon,mode?,alt?],...]`; fetches weather in the background.
- `GET api/now` (guest): position delayed by `config.json live.delayHours` (default 6), snapped to a ~2 km grid, with the weather logged for that time.
- `POST api/guest {code,name}` -> `{token}` + cookie `mini_guest`. Guest token is accepted as cookie, `?g=`, or `Authorization: Guest <token>`. `GET api/me`.
- `GET|POST api/comments`, `POST api/react`, `GET api/reactions?trip=` (guest only, SQLite `$DATA_DIR/mini.sqlite`). Text is stored raw: the front end must escape it.

## Two-way merge rule for gps/*.jsonl and weather/*.jsonl
PUT on these paths does not overwrite: lines are keyed by timestamp (array element 0, or `t`), the union is written sorted;
for the same timestamp the longer (richer) line wins, ties keep the server's. `weather/now.json` keeps the newer `t`. The reply has `merged:true`;
the laptop should GET the file back afterwards.

## Run
    cargo build --release && ./target/release/server --check
    ./run-local.sh                          # 127.0.0.1:8801, work/data (gitignored copy of real content)
    DATA_DIR=$PWD/work/demo-data MINI_SEED_DEMO=1 DEMO_DIR=$PWD/demo-content/content ... ./target/release/server
    ./smoke.sh http://127.0.0.1:8801        # API checks
    python3 loadtest/load.py http://127.0.0.1:8801 <guest token> 20
    docker build -t travel . && docker run --rm --read-only -u 61000 -p 127.0.0.1:8801:8000 -e HOST=0.0.0.0 -v travel-data:/data -e DATA_DIR=/data -e MINI_SEED_DEMO=1 -e MINI_GUEST_CODE=demo travel
