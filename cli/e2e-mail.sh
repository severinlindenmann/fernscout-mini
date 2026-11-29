#!/bin/sh
# The weekly teaser with the real binaries, against a local server in log mode (nothing leaves this computer:
# the server writes every mail as an .eml file into its outbox folder). Covers: contact language and
# weekly/off going up, mini mail draft, the preview page, a test mail, Send (each person once, in their
# language), the personal link (signs in once, opens the day) and one-click unsubscribe.
# Dummy addresses only (example.ch). Uses MINI_TOKEN, so nothing touches the Keychain.
# Run from the repo root: sh cli/e2e-mail.sh
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cargo build -q -p server -p mini
BIN="$ROOT/target/debug"
W=$(mktemp -d "${TMPDIR:-/tmp}/mini-mail.XXXXXX")
export MINI_CONFIG_DIR="$W/config" MINI_LANG=en
TOKEN="e2e-$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')"
export MINI_TOKEN="$TOKEN"
SPORT=${SPORT:-18821}
PPORT=${PPORT:-18822}
URL="http://127.0.0.1:$SPORT/"
export MINI_URL="$URL"
ok() { printf '  ok   %s\n' "$1"; }
no() { printf '  FAIL %s\n' "$1"; FAILED=1; }
FAILED=0
cleanup() {
  [ -n "${SPID:-}" ] && kill "$SPID" 2>/dev/null || true
  [ -n "${PPID2:-}" ] && kill "$PPID2" 2>/dev/null || true
  [ -n "${KEEP:-}" ] && echo "kept $W" || rm -rf "$W"
}
trap cleanup EXIT
AUTH="Authorization: Bearer $TOKEN"
J='content-type: application/json'
wait_up() { for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do curl -sf "$1" >/dev/null 2>&1 && return 0; python3 -c 'import time; time.sleep(0.3)'; done; return 1; }
# the text part and headers of an .eml, decoded
eml() { python3 -c '
import email, sys
from email import policy
m = email.message_from_bytes(open(sys.argv[1], "rb").read(), policy=policy.default)
print("To:", m["To"]); print("Subject:", m["Subject"]); print("List-Unsubscribe:", m["List-Unsubscribe"] or ""); print("List-Unsubscribe-Post:", m["List-Unsubscribe-Post"] or "")
print(m.get_body(("plain",)).get_content())
print("HTML-IMAGES:", m.get_body(("html",)).get_content().count("<img"))
' "$1"; }

mkdir -p "$W/server" "$W/laptop"
cp -R "$ROOT/example/content/." "$W/laptop/"
# no MINI_SMTP_URL: log mode
HOST=127.0.0.1 PORT=$SPORT DATA_DIR="$W/server" WEB_DIR="$ROOT/server/web" MINI_SYNC_TOKEN="$TOKEN" \
  MINI_WEATHER_URL='http://127.0.0.1:9/{lat}/{lon}' "$BIN/server" >"$W/server.log" 2>&1 &
SPID=$!
wait_up "${URL}health" || { cat "$W/server.log"; exit 1; }

echo "--- readers, their language and teaser setting"
for p in '{"email":"anna@example.ch","name":"Anna"}' '{"email":"bela@example.ch","name":"Béla"}' '{"email":"cleo@example.ch","name":"Cleo"}'; do
  curl -s -X POST -H "$AUTH" -H "$J" -d "$p" "${URL}api/readers/approve" >/dev/null
done
cd "$W/laptop"
"$BIN/mini" sync >/dev/null
python3 - private/contacts.json <<'EOF'
import json, sys, time
f = sys.argv[1]; v = json.load(open(f))
for p in v["contacts"]:
    if p["email"] == "anna@example.ch": p["lang"] = "de"
    if p["email"] == "bela@example.ch": p["lang"] = "en"
    if p["email"] == "cleo@example.ch": p["mail"] = "off"
time.sleep(1.1)  # the file's time is the time of the change: newer than the approvals
json.dump(v, open(f, "w"), ensure_ascii=False, indent=1)
EOF
"$BIN/mini" sync --contacts-up | tee "$W/s1" | grep -i contact || true
curl -s -H "$AUTH" "${URL}api/sync/contacts" | python3 -c '
import json, sys
c = {p["email"]: (p.get("lang"), p["mail"]) for p in json.load(sys.stdin)["contacts"]}
assert c["anna@example.ch"] == ("de", "weekly") and c["bela@example.ch"] == ("en", "weekly") and c["cleo@example.ch"][1] == "off", c
' && ok "language and teaser setting went up with --contacts-up" || no "contacts lang/mail"

echo "--- mini mail draft"
"$BIN/mini" mail draft --offline | tee "$W/d1"
WK=$(sed -n 's|^Draft mail/\([0-9W-]*\) .*|\1|p' "$W/d1")
grep -q "(3 days" "$W/d1" && ok "the last 7 days: all 3 days of the example, week $WK" || no "days picked"
[ -f "mail/$WK/mail.json" ] && [ -f "mail/$WK/de.md" ] && [ -f "mail/$WK/en.md" ] && [ -f "mail/$WK/map.png" ] && ok "mail.json, de.md, en.md, map.png written" || no "draft files"
python3 -c "import json; m=json.load(open('mail/$WK/mail.json')); assert m['trip']=='beispielreise-2026' and m['photo'].startswith('media/beispielreise-2026/') and m['day'], m" && ok "trip, day and photo picked" || no "mail.json content"
head -8 "mail/$WK/de.md"
"$BIN/mini" mail send "$WK" --yes >"$W/todo" 2>&1 && no "sent with TODO in the text" || ok "refuses to send while a text says TODO"
# the skill writes the two sentences
python3 - "mail/$WK" <<'EOF'
import sys, re
d = sys.argv[1]
for l, t in [("de", "Drei Tage am See, mit Zug und viel Ruhe. Am zweiten Tag waren wir lange am Wasser."), ("en", "Three days by the lake, by train and with lots of quiet. On day two we stayed by the water for hours.")]:
    s = open(f"{d}/{l}.md").read()
    s = re.sub(r"TODO:.*", t, s)
    open(f"{d}/{l}.md", "w").write(s)
EOF

echo "--- mini mail preview"
"$BIN/mini" mail preview "$WK" --port "$PPORT" --to owner@example.ch >"$W/preview.log" 2>&1 &
PPID2=$!
P="http://127.0.0.1:$PPORT/"
wait_up "${P}api/state" || { cat "$W/preview.log"; exit 1; }
curl -s "${P}api/state" | python3 -c '
import json, sys
s = json.load(sys.stdin)
assert s["langs"] == ["de", "en"], s["langs"]
who = {p["email"]: (p["lang"], p["on"]) for p in s["people"]}
assert who["anna@example.ch"] == ("de", True) and who["bela@example.ch"] == ("en", True) and who["cleo@example.ch"][1] is False, who
assert not any(t["todo"] for t in s["texts"].values())
' && ok "preview: languages de+en, Anna German, Béla English, Cleo left out" || no "preview state"
curl -s "${P}mail/de.html?name=Anna" | grep -q "Hoi Anna," && curl -s "${P}mail/en.html?name=B%C3%A9la" | grep -q "Three days by the lake" && ok "preview: each language is the real mail" || no "preview mail html"
[ "$(curl -s -o /dev/null -w '%{http_code}' "${P}img/map.png")" = 200 ] && [ "$(curl -s -o /dev/null -w '%{http_code}' "${P}img/photo.jpg")" = 200 ] && ok "preview: map and photo load" || no "preview images"
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: text/plain' -d x "${P}api/send")" = 415 ] && ok "preview: Send only from its own page (JSON only)" || no "preview send guard"
curl -sf -X POST -H "$J" -d '{}' "${P}api/test" >/dev/null && ok "preview: Testmail an mich" || no "preview test"
# one mail per second: wait until the server is done
for _ in $(seq 1 40); do curl -s "${P}api/status" | grep -q '"running":false' && break; python3 -c 'import time; time.sleep(0.25)'; done
T=$(ls "$W/server/outbox/$WK" | wc -l | tr -d ' ')
[ "$T" = 2 ] && ok "test mail: 2 files (de, en) in the outbox" || no "test mail count $T"
for f in "$W/server/outbox/$WK"/*.eml; do eml "$f" > "$f.txt"; done
grep -l "Subject: \[Test" "$W/server/outbox/$WK"/*.txt | wc -l | grep -q 2 && grep -q "To: owner@example.ch" "$W/server/outbox/$WK/001-de-owner_example.ch.eml.txt" && ok "test mails go to the owner, marked [Test]" || no "test mail content"
rm -f "$W/server/outbox/$WK"/*

echo "--- mini mail send"
"$BIN/mini" mail send "$WK" --yes | tee "$W/send"
grep -q "Log mode: the server writes 2 mails (1 de, 1 en)" "$W/send" && ok "send: 2 mails, one per language" || no "send line"
ls "$W/server/outbox/$WK"
A=$(ls "$W/server/outbox/$WK"/*-de-anna_example.ch.eml) && B=$(ls "$W/server/outbox/$WK"/*-en-bela_example.ch.eml) && ok "Anna in German, Béla in English, nobody else" || no "outbox files"
[ "$(ls "$W/server/outbox/$WK" | wc -l | tr -d ' ')" = 2 ] || no "more than 2 mails"
eml "$A" > "$W/anna.txt"; eml "$B" > "$W/bela.txt"
cat "$W/bela.txt"
grep -q "Subject: Woche" "$W/anna.txt" && grep -q "Hoi Anna," "$W/anna.txt" && ok "Anna's mail is German with her name" || no "anna mail"
grep -q "List-Unsubscribe-Post: List-Unsubscribe=One-Click" "$W/bela.txt" && grep -q "HTML-IMAGES: 2" "$W/bela.txt" && ok "one-click unsubscribe header; only map and photo as images" || no "headers"
[ "$(wc -l < "mail/$WK/sent.jsonl" | tr -d ' ')" = 2 ] && ok "sent.jsonl came down (2 lines)" || no "sent.jsonl"
grep -q '"status": "sent"' "mail/$WK/mail.json" && ok "draft marked sent" || no "draft status"
"$BIN/mini" mail send "$WK" --yes >"$W/send2"; grep -q "writes 0 mails" "$W/send2" && ok "sending again sends nobody twice" || no "second send"

echo "--- the link signs in and opens the day"
K=$(grep -o 'mail/open?k=[0-9a-f]*' "$W/bela.txt" | head -1 | cut -d= -f2)
DAY=$(python3 -c "import json; print(json.load(open('mail/$WK/mail.json'))['day'])")
curl -s "${URL}mail/open?k=$K" | grep -q "?trip=beispielreise-2026&day=$DAY" && ok "the button's page opens day $DAY" || no "open page target"
[ "$(curl -s -o /dev/null -w '%{http_code}' "${URL}api/trips/beispielreise-2026.json")" = 200 ]
PUB=$(curl -s "${URL}api/trips/beispielreise-2026.json" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["entries"]))')
curl -s -c "$W/jar" -X POST -H "$J" -d "{\"key\":\"$K\"}" "${URL}api/auth/mail-key" | grep -q '"email":"bela@example.ch"' && ok "the key signs Béla in" || no "mail-key"
grep -q mini_session "$W/jar" && ok "session cookie set" || no "cookie"
GUEST=$(curl -s -b "$W/jar" "${URL}api/trips/beispielreise-2026.json" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["entries"]))')
[ "$GUEST" -gt "$PUB" ] && ok "signed in: $GUEST days instead of $PUB public ones" || no "guest view ($GUEST vs $PUB)"
curl -s -b "$W/jar" "${URL}api/me" | grep -q '"signedIn":true' && ok "api/me: signed in" || no "me"
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "$J" -d "{\"key\":\"$K\"}" "${URL}api/auth/mail-key")" = 401 ] && ok "a forwarded mail's key does not sign in a second time" || no "key reuse"

echo "--- unsubscribe"
U=$(grep -o 'unsubscribe?u=[0-9a-f]*' "$W/anna.txt" | head -1 | cut -d= -f2)
curl -s "${URL}mail/prefs?u=$U" | grep -q "Keine Teaser mehr" && ok "the footer link shows Anna's settings in German" || no "prefs page"
curl -s -X POST -d 'List-Unsubscribe=One-Click' "${URL}api/mail/unsubscribe?u=$U" | grep -q '"mail":"off"' && ok "one click: no more teasers" || no "unsubscribe"
"$BIN/mini" sync >/dev/null
python3 -c "import json; c={p['email']:p for p in json.load(open('private/contacts.json'))['contacts']}; assert c['anna@example.ch']['mail']=='off', c['anna@example.ch']" && ok "mini sync brings it down: Anna mail off" || no "contacts after unsubscribe"
# next week's draft (the example has no later days: a copy with another week name)
NX=2026-W52
mkdir -p "mail/$NX"; cp "mail/$WK"/*.md "mail/$WK/map.png" "mail/$WK/mail.json" "mail/$NX/"
python3 - "mail/$NX" <<'EOF'
import json, re, sys
d = sys.argv[1]; m = json.load(open(f"{d}/mail.json")); m["week"] = d.split("/")[-1]; m["status"] = "draft"; json.dump(m, open(f"{d}/mail.json", "w"))
for l in ("de", "en"):
    s = open(f"{d}/{l}.md").read(); open(f"{d}/{l}.md", "w").write(re.sub(r"TODO:.*", "Text.", s))
EOF
"$BIN/mini" mail send "$NX" --yes >"$W/send3"; grep -q "writes 1 mails (1 en)" "$W/send3" && ok "next week: Anna is left out" || no "next week"

echo
[ "$FAILED" = 0 ] && echo "e2e mail: all checks ok" || { echo "e2e mail: FAILED"; exit 1; }
