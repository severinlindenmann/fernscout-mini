#!/bin/sh
# mini login, preview and sync with the real binaries against a local server and a copy of example/content.
# Uses its own Keychain service (fernscout-mini-e2e) and config folder, removes both at the end.
# Run from the repo root: sh cli/e2e-example.sh
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cargo build -q -p server -p mini
BIN="$ROOT/target/debug"
W=$(mktemp -d "${TMPDIR:-/tmp}/mini-e2e.XXXXXX")
export MINI_KEYCHAIN_SERVICE=fernscout-mini-e2e MINI_CONFIG_DIR="$W/config" MINI_LANG=en
unset MINI_TOKEN MINI_URL 2>/dev/null || true
TOKEN="e2e-$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')"
SPORT=${SPORT:-18801}
PPORT=${PPORT:-18780}
URL="http://127.0.0.1:$SPORT/"
ok() { printf '  ok   %s\n' "$1"; }
no() { printf '  FAIL %s\n' "$1"; FAILED=1; }
FAILED=0
cleanup() {
  [ -n "${SPID:-}" ] && kill "$SPID" 2>/dev/null || true
  [ -n "${PPID2:-}" ] && kill "$PPID2" 2>/dev/null || true
  "$BIN/mini" logout "$URL" >/dev/null 2>&1 || true
  rm -rf "$W"
}
trap cleanup EXIT

mkdir -p "$W/server" "$W/laptop"
cp -R "$ROOT/example/content/." "$W/laptop/"
HOST=127.0.0.1 PORT=$SPORT DATA_DIR="$W/server" WEB_DIR="$ROOT/server/web" MINI_SYNC_TOKEN="$TOKEN" MINI_GPS_TOKEN=gps-e2e \
  MINI_WEATHER_URL='http://127.0.0.1:9/{lat}/{lon}' "$BIN/server" >"$W/server.log" 2>&1 &
SPID=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do curl -sf "${URL}health" >/dev/null 2>&1 && break; python3 -c 'import time; time.sleep(0.3)'; done

echo "--- login"
if echo "wrong-token" | "$BIN/mini" login "$URL" >/dev/null 2>"$W/err"; then no "a wrong token is refused"; else grep -q "401" "$W/err" && ok "a wrong token is refused" || no "wrong token message: $(cat "$W/err")"; fi
echo "$TOKEN" | "$BIN/mini" login "$URL" && ok "login" || no "login"
[ "$(security find-generic-password -s fernscout-mini-e2e -a "$URL" -w)" = "$TOKEN" ] && ok "token is in the Keychain" || no "token in Keychain"
grep -rq "$TOKEN" "$W/config" "$W/laptop" && no "token written to a file" || ok "token is in no file"

echo "--- sync"
cd "$W/laptop"
"$BIN/mini" sync --dry-run | tail -1
"$BIN/mini" sync | tee "$W/s1"
grep -q "14 files" "$W/s1" && ok "first sync sends 14 files" || no "first sync"
"$BIN/mini" sync | tee "$W/s2"
grep -qx "Everything in sync, nothing sent" "$W/s2" && ok "second sync sends nothing" || no "second sync"

echo "--- phone sends GPS, laptop edits a day"
NOW=$(date +%s)
curl -s -X POST -H "Authorization: Bearer gps-e2e" -H 'content-type: application/json' -d "[[$((NOW-600)),47.37,8.54,\"on_foot\"]]" "${URL}api/gps"; echo
sed -i '' 's/"title": "Am See"/"title": "Am See, neu"/' trips/beispielreise-2026/entries/2026-11-02-tag-2-am-see.json
MINI_LANG=de "$BIN/mini" sync | tee "$W/s3"
grep -q "^1 Tag geändert · 1 Datei" "$W/s3" && ok "only the edited day goes up" || no "edited day"
grep -q "^Zurück: GPS und Wetter" "$W/s3" && ok "the phone's GPS comes back" || no "gps back"
[ -f "gps/$(date -u +%Y-%m).jsonl" ] && ok "gps/$(date -u +%Y-%m).jsonl is on the laptop" || no "gps file"
"$BIN/mini" sync --json | python3 -c 'import sys,json; r=json.load(sys.stdin); sys.exit(0 if not r["sent"] and not r["logsSent"] and not r["deleted"] else 1)' && ok "and again nothing is sent" || no "third sync"

echo "--- preview"
"$BIN/mini" preview --port "$PPORT" >"$W/preview.log" 2>&1 &
PPID2=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do curl -sf "http://127.0.0.1:$PPORT/health" >/dev/null 2>&1 && break; python3 -c 'import time; time.sleep(0.3)'; done
P="http://127.0.0.1:$PPORT"
[ "$(curl -s "$P/" | shasum)" = "$(shasum < "$ROOT/server/web/index.html")" ] && ok "preview serves the site's pages" || no "pages"
curl -s "$P/api/trips/beispielreise-2026" | grep -q "Am See, neu" && ok "preview shows the local edit" || no "local edit"
curl -s "$P/api/preview" | grep -q '"signedIn":true' && ok "preview knows the server" || no "api/preview"
sed -i '' 's/"title": "Am See, neu"/"title": "Am See, nochmals"/' trips/beispielreise-2026/entries/2026-11-02-tag-2-am-see.json
curl -s "$P/api/preview/changes?lang=en" | grep -q "Would send: 1 day changed" && ok "preview lists the change" || no "changes"
curl -s -X POST -H "X-Mini-Preview: 1" "$P/api/preview/sync" >/dev/null
for _ in 1 2 3 4 5 6 7 8 9 10; do curl -s "$P/api/preview/sync" | grep -q '"running":false' && break; python3 -c 'import time; time.sleep(0.3)'; done
curl -s "$P/api/preview/sync" | grep -q '"ok":true' && ok "the Sync button syncs" || no "preview sync"
"$BIN/mini" sync | grep -qx "Everything in sync, nothing sent" && ok "nothing left after the preview's sync" || no "after preview sync"

echo "--- logout"
"$BIN/mini" logout >/dev/null && ! security find-generic-password -s fernscout-mini-e2e -a "$URL" >/dev/null 2>&1 && ok "logout removes the token" || no "logout"
[ $FAILED = 0 ] && echo "all checks ok" || { echo "some checks FAILED"; exit 1; }
