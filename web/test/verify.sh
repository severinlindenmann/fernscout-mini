#!/bin/sh
# One command a helper runs before saying a web change is done. Cheap checks first; the browser checks start their
# own test server with fresh test data (serve.sh). Exit code 0 = everything green.
#   ./verify.sh                  phone dark + desktop light
#   FULL=1 ./verify.sh           all four (phone/desktop x light/dark)
#   ./verify.sh --update-snapshots   after a change on purpose to the approved pictures (say why in the ticket)
#   ./verify.sh specs/replay.spec.js  only some checks
cd "$(dirname "$0")"
fail=0; row() { printf '%-34s %s\n' "$1" "$2"; }
echo "== fernscout-mini web checks"
# 1 stamps: every ?v= in index.html is the hash of its file (else phones keep the old file for a year)
stale=""; for f in api.js kit.js icons-more.js app.js style.css map.css ui.css data.css; do
  h=$(shasum "../$f" | cut -c1-8); grep -q "$f?v=$h\"" ../index.html || stale="$stale $f"; done
if [ -n "$stale" ]; then row "stamps" "RED: run web/stamp.sh ($stale )"; fail=1; else row "stamps" "ok"; fi
# 2 syntax of the page scripts
bad=""; for f in api.js kit.js icons-more.js app.js sw.js; do node --check "../$f" 2>/dev/null || bad="$bad $f"; done
if [ -n "$bad" ]; then row "syntax" "RED:$bad"; fail=1; else row "syntax" "ok"; fi
# 3 languages (static)
# first run: packages and the full Chromium (channel 'chromium' in the config; no headless-shell download)
[ -d node_modules ] || { npm install --no-audit --no-fund >/dev/null 2>&1 && npx playwright install chromium --no-shell >/dev/null 2>&1; }
if out=$(node i18n-static.js 2>&1); then row "languages (code)" "ok"; else row "languages (code)" "RED"; echo "$out" | sed 's/^/    /'; fail=1; fi
[ $fail = 0 ] || { echo "stopped before the browser checks"; exit 1; }
# 4 browser checks: screens, languages on screen, overlaps, replay, accessibility, pictures
npx playwright test "$@"; pw=$?
if [ $pw = 0 ]; then row "browser checks" "ok"; else row "browser checks" "RED (report: npx playwright show-report)"; fail=1; fi
exit $fail
