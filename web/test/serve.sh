#!/bin/sh
# Test server for the checks: fresh test data, the repo's web/ folder, sign-in mails written to the log.
# Uses MINI_SERVER (a built server binary) when set, else builds ../../server once. The checks sign in by mail code,
# so the server needs the sign-in routes (branch FERN-12-travel-test or later); older servers stop here with a hint.
set -e
cd "$(dirname "$0")"
OUT=${OUT:-$PWD/test-results}; mkdir -p "$OUT"
node fixture.js "$OUT/data" >/dev/null
BIN=${MINI_SERVER:-../../server/target/release/server}
if [ ! -x "$BIN" ]; then
  command -v cargo >/dev/null || PATH="$HOME/.rustup/toolchains/stable-aarch64-apple-darwin/bin:$PATH"
  (cd ../../server && CARGO_PROFILE_RELEASE_STRIP=false cargo build --release -q)  # no strip: rust-objcopy may miss libLLVM on dev Macs
fi
if ! grep -aq 'api/auth/start' "$BIN"; then
  echo "serve.sh: $BIN has no sign-in (api/auth/start). Set MINI_SERVER to a build of FERN-12-travel-test or later." >&2; exit 1
fi
export HOST=127.0.0.1 PORT=${PORT:-8873} DATA_DIR="$OUT/data" WEB_DIR="$(cd .. && pwd)"
export MINI_SYNC_TOKEN=sync-test MINI_GPS_TOKEN=gps-test MINI_GUEST_CODE=test-guest MINI_SECRET=test-secret-only
export MINI_SMTP_URL=log MINI_IP_PER_HOUR=10000 MINI_MAIL_PER_HOUR=10000 MINI_WEATHER_URL=http://127.0.0.1:9/
exec "$BIN" >"$OUT/server.log" 2>&1
