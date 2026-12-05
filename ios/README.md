# Mini GPS (iPhone)

A tiny SwiftUI app that records where the phone is a few times a day and sends
it in batches to the fernscout-mini server's GPS endpoint. No map, no content,
nothing read back. iOS 16+.

## Screens

- **Set up**: scan the setup QR code (or paste its text). Server address and
  phone key go into the Keychain (this device only, readable after first unlock
  so background relaunches can upload).
- **Status**: recording state, pause switch, last point (time, position,
  accuracy, mode), last upload, points waiting, "Send now".
- **About**: how it saves battery, server, forget this server, version.

## Setup code

Either a link or JSON, both with the blog's base URL and the server's
`MINI_GPS_TOKEN`:

    minigps://setup?server=https://publish.severin.io/a/travel&token=<key>
    {"server": "https://publish.severin.io/a/travel", "token": "<key>"}

The link also opens the app when tapped on the phone, after asking to confirm the full server address. Forgetting the server, or switching to another one, deletes the points still waiting. Plain `http` is only
accepted for local addresses (localhost, 127.0.0.1, 192.168.x, 10.x, .local).

## How it records (battery)

The pattern from fernscout's `ios/App/App/Recorder.swift`:

- significant location changes (~500 m) and visits wake the app, also after it
  was swiped away;
- GPS runs only while moving, at 100 m accuracy and a 100 m distance filter;
- on a visit arrival or an iOS pause, GPS stops and a 150 m fence around the
  spot restarts it on exit;
- Core Motion labels each point `on_foot`, `bike`, `car` or `unknown`;
- fixes worse than 2 km (cell guesses) are dropped.

Needs "Always" location to work in the background; the status screen says so
when it only has "While using".

## How it uploads

Points go into a JSON-lines queue in Application Support (not backed up). An
upload happens at most every 30 minutes, triggered by a new fix or by opening
the app (iOS gives background apps no timers). A batch is removed only after a
2xx. Failed batches stay and are retried; points older than 7 days are
dropped. A 401 shows "scan the setup code again".

Body, as `docs/api.md` (`POST api/gps`) defines it: `Authorization: Bearer <key>`
and a JSON array of rows `[t, lat, lon]` or `[t, lat, lon, "mode"]` (t in Unix
seconds), at most 2 000 per call (the server takes up to 20 000). Resending a
batch is safe; the server answers `{accepted, rejected, added}`. Accuracy is
kept on the phone only: the contract has no field for it. The row shape lives in
one place, `Point.wire` in `MiniGPS/PointQueue.swift`.

## Build and run

    cd ios
    xcodegen            # only after changing project.yml; the project is committed
    xcodebuild -project MiniGPS.xcodeproj -scheme MiniGPS \
      -destination 'platform=iOS Simulator,name=iPhone 17' CODE_SIGNING_ALLOWED=NO test

A device build needs a development team (`DEVELOPMENT_TEAM=<id>`); never write
it into the project.

## Try a simulated route against a local server

    (cd ../server && cargo build --release && cp -R ../example /tmp/mini-data \
      && PORT=8817 DATA_DIR=/tmp/mini-data ./run-local.sh)
    xcrun simctl install <udid> <DerivedData>/Debug-iphonesimulator/MiniGPS.app
    xcrun simctl privacy <udid> grant location-always io.severin.mini.gps
    xcrun simctl launch <udid> io.severin.mini.gps -uploadInterval 20
    xcrun simctl openurl <udid> "minigps://setup?server=http://127.0.0.1:8817&token=gps-test"
    xcrun simctl location <udid> start --speed=20 --distance=50 \
      47.3769,8.5417 47.3900,8.5150 47.4100,8.5000 47.4500,8.5600

`-uploadInterval <seconds>` shortens the 30-minute batch interval for tests.
Points land in `/tmp/mini-data/content/gps/<YYYY-MM>.jsonl`.

## Pairing UI test

The scheme `MiniGPSPairing` (target `MiniGPSUITests`) walks what a person does
after scanning: the setup link opens the app, "Use this server" is tapped, and
the status screen must show an upload within 2 minutes. It needs the local
server above, a route running and a **test** key (the link lands in the test log):

    xcrun simctl keychain <udid> reset        # start unpaired
    xcrun simctl privacy <udid> grant location-always io.severin.mini.gps
    xcrun simctl location <udid> start --speed=20 --distance=50 47.3769,8.5417 47.3900,8.5150
    TEST_RUNNER_SETUP_LINK="minigps://setup?server=http%3A%2F%2F127.0.0.1%3A8817&token=gps-test" \
      xcodebuild test -project MiniGPS.xcodeproj -scheme MiniGPSPairing -destination 'id=<udid>'

With the skill `skills/pair-phone` (PR #5) the link comes from its QR code and
the skill confirms the first point on the server side.

Not included: App Store or TestFlight.

## App Store screenshots

`StoreScreenshotsUITests` (scheme `MiniGPSPairing`) takes the four store
screenshots (setup, confirm, status after the first upload, about) as test
attachments. Same needs as the pairing test, on the 6.9-inch simulator
(1320 x 2868) with a fixed status bar and the demo server's link:

    xcrun simctl status_bar <udid> override --time 9:41 --batteryState charged --batteryLevel 100
    xcrun simctl location <udid> start --speed=20 --distance=50 46.9480,7.4474 46.9750,7.4100
    TEST_RUNNER_SETUP_LINK="<demo setup link>" xcodebuild test -project MiniGPS.xcodeproj \
      -scheme MiniGPSPairing -destination 'id=<udid>' -resultBundlePath shots.xcresult \
      -only-testing:MiniGPSUITests/StoreScreenshotsUITests
    xcrun xcresulttool export attachments --path shots.xcresult --output-path shots
