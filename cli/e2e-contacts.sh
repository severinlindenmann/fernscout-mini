#!/bin/sh
# Contacts with the real binaries: readers on a local server come down into private/contacts.json, a person
# added in the file goes up only with --contacts-up and can then sign in. private/ is never served.
# Dummy addresses only (example.ch). Uses MINI_TOKEN, so nothing touches the Keychain.
# Run from the repo root: sh cli/e2e-contacts.sh
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cargo build -q -p server -p mini
BIN="$ROOT/target/debug"
W=$(mktemp -d "${TMPDIR:-/tmp}/mini-contacts.XXXXXX")
export MINI_CONFIG_DIR="$W/config" MINI_LANG=en
TOKEN="e2e-$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')"
export MINI_TOKEN="$TOKEN"
SPORT=${SPORT:-18811}
URL="http://127.0.0.1:$SPORT/"
export MINI_URL="$URL"
ok() { printf '  ok   %s\n' "$1"; }
no() { printf '  FAIL %s\n' "$1"; FAILED=1; }
FAILED=0
cleanup() {
  [ -n "${SPID:-}" ] && kill "$SPID" 2>/dev/null || true
  rm -rf "$W"
}
trap cleanup EXIT
AUTH="Authorization: Bearer $TOKEN"
J='content-type: application/json'

mkdir -p "$W/server" "$W/laptop"
cp -R "$ROOT/example/content/." "$W/laptop/"
HOST=127.0.0.1 PORT=$SPORT DATA_DIR="$W/server" WEB_DIR="$ROOT/server/web" MINI_SYNC_TOKEN="$TOKEN" \
  MINI_WEATHER_URL='http://127.0.0.1:9/{lat}/{lon}' "$BIN/server" >"$W/server.log" 2>&1 &
SPID=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do curl -sf "${URL}health" >/dev/null 2>&1 && break; python3 -c 'import time; time.sleep(0.3)'; done

echo "--- readers on the server"
curl -s -X POST -H "$AUTH" -H "$J" -d '{"email":"bela@example.ch","name":"Béla"}' "${URL}api/readers/approve"; echo
curl -s -X POST -H "$J" -d '{"email":"anna@example.ch","name":"Anna"}' "${URL}api/auth/start"; echo

echo "--- mini sync pulls them"
cd "$W/laptop"
"$BIN/mini" sync | tee "$W/s1"
grep -q "Contacts: 2 in private/contacts.json (2 new from the server)" "$W/s1" && ok "2 contacts come down" || no "contacts line"
python3 - "$W/laptop/private/contacts.json" <<'EOF' && ok "sorted, with status and source" || no "file content"
import json, sys
c = json.load(open(sys.argv[1]))["contacts"]
assert [(p["email"], p["status"], p["source"], p["invitedBy"]) for p in c] == [("anna@example.ch", "pending", "server", "self"), ("bela@example.ch", "active", "server", "owner")], c
EOF
[ "$(tail -1 private/.gitignore)" = "*" ] && ok "private/.gitignore keeps it out of git" || no "gitignore"
cat private/contacts.json

echo "--- private/ is never served"
for p in private/contacts.json api/sync/file/private/contacts.json; do
  code=$(curl -s -o "$W/body" -w '%{http_code}' -H "$AUTH" "${URL}$p")
  [ "$code" != 200 ] && ! grep -q example.ch "$W/body" && ok "$p -> $code" || no "$p served ($code)"
done
curl -s -H "$AUTH" "${URL}api/sync/manifest" | grep -q '"private/' && no "manifest lists private/" || ok "manifest has no private/"

echo "--- a person added in the file stays local without --contacts-up"
python3 - private/contacts.json <<'EOF'
import json, sys
f = sys.argv[1]; v = json.load(open(f))
v["contacts"].append({"email": "carla@example.ch", "name": "Carla", "group": "family"})
json.dump(v, open(f, "w"), indent=2)
EOF
"$BIN/mini" sync | tee "$W/s2"
grep -q "1 contact change(s) not sent" "$W/s2" && ok "not sent without the flag" || no "unsent line"
curl -s -H "$AUTH" "${URL}api/sync/contacts" | grep -q carla && no "carla went up" || ok "server does not have her"

echo "--- mini sync --contacts-up sends it"
"$BIN/mini" sync --contacts-up | tee "$W/s3"
grep -q "Contacts sent: 1 added" "$W/s3" && ok "sent" || no "sent line"
curl -s -H "$AUTH" "${URL}api/sync/contacts" | python3 -c '
import json, sys
c = {p["email"]: p for p in json.load(sys.stdin)["contacts"]}
assert c["carla@example.ch"]["status"] == "active" and c["carla@example.ch"]["invitedBy"] == "owner", c' && ok "server has Carla, invited by the owner" || no "server list"
grep -q '"group": "family"' private/contacts.json && ok "own field kept" || no "own field"

echo "--- Carla can sign in now"
curl -s -X POST -H "$J" -d '{"email":"carla@example.ch","name":"Carla"}' "${URL}api/auth/start" >/dev/null
python3 -c 'import time; time.sleep(0.5)'
CODE=$(grep -A8 "carla@example.ch" "$W/server.log" | grep -oE '\b[0-9]{6}\b' | tail -1 || true)
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "$J" -d "{\"email\":\"carla@example.ch\",\"code\":\"$CODE\"}" "${URL}api/auth/verify")
[ "$code" = 200 ] && ok "sign-in with the mailed code" || no "sign-in ($code)"
"$BIN/mini" sync >/dev/null
python3 -c '
import json, sys
c = {p["email"]: p for p in json.load(open(sys.argv[1]))["contacts"]}
assert c["carla@example.ch"]["firstSignIn"], c' private/contacts.json && ok "first sign-in comes down" || no "first sign-in"

[ "$FAILED" = 0 ] && echo "all ok" || { echo "FAILED"; exit 1; }
