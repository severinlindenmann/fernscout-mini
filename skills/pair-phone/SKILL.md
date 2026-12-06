---
name: pair-phone
description: Pair the Mini GPS iPhone app (ios/) with a fernscout-mini server - check the server and the phone key, show the setup QR code on this Mac, then wait until the phone's first point arrived. Use when somebody says "pair phone", "pair my iPhone", "set up the GPS app", "show the QR code for the phone", "the phone stopped sending" after new tokens, or as step 8 of mini-setup-server.
---

# pair-phone

The iPhone app is set up by scanning a code that carries the blog's address and the phone key (the server's
`MINI_GPS_TOKEN`, which can only send points). `skills/pair-phone/pair_phone.py` does the whole pairing:

1. **Checks the server**: `health`, then `api/gps` without a key (must be 401; 503 means the server has no
   `MINI_GPS_TOKEN`), then with the key and an empty batch (200, stores nothing). A wrong key stops here, before a
   useless code is shown.
2. **Shows the QR code** of `minigps://setup?server=<url>&token=<key>` in a Preview window on this Mac, drawn
   by Core Image (`qr.swift`, nothing to install). The image file lives a few seconds in a private temporary
   folder and is deleted; the window stays open.
3. **Waits for the first point** (up to 5 min) when the laptop's sync token is at hand (`mini login`, or
   `MINI_TOKEN`): it watches the server's `gps/` files and says when the phone's first batch landed.

The same address rules as the app apply (https, plain http only for local addresses, no user name, `?` or `#`,
ASCII host names), so a code it shows is one the phone takes.

## Rules

- **The QR code never goes into the conversation.** It contains the phone key: never Read the image, never print
  the link, never draw the code as text in the terminal, never put it in a ticket, screenshot or chat. It is
  shown only in the Preview window on this Mac, for the person to scan with the phone in hand. If the person is
  not at this Mac, say so and stop; do not send the code anywhere.
- **The key**: from the password manager (in this workspace skill `proton-pass`, vault "Agents") into
  `MINI_GPS_TOKEN` for this one command, or `--env <settings file>` from skill mini-setup-server. Never on the
  command line, never echoed.
- New keys on a running site (the phone must be paired again) are an owner decision: see mini-setup-server.
- Pairing on the phone asks the person to confirm the server address. Switching to another server deletes
  the points still waiting there (the app says so).

## Steps

```console
$ MINI_GPS_TOKEN=$(pass-cli …) python3 skills/pair-phone/pair_phone.py pair --url https://publish.example.org/a/travel
ok   server answers  (health 200)
ok   api/gps needs a key  (401)
ok   phone key accepted  (200, empty batch, nothing stored)

QR code for https://publish.example.org/a/travel open in Preview on this Mac; phone key from MINI_GPS_TOKEN in the environment (not shown, temporary file deleted).
On the iPhone: Mini GPS → scan the code → allow location (Always). Close the Preview window afterwards.
waiting up to 5.0 min for the phone's first point …
ok   first point arrived  (gps/2026-11.jsonl)
```

Tell the person: open Mini GPS, scan, confirm the server, allow location "Always". The first point is sent as
soon as the phone has a fix. If none arrives, the app's Status tab says why (permission, offline, 401).

`check --url <url>` runs only step 1 (e.g. after new keys, to see whether the phone's key still works);
`--no-wait` skips step 3.

## Worked example (local)

Start the server with test keys (`MINI_GPS_TOKEN=gps-test`, `MINI_SYNC_TOKEN=sync-test`, `PORT=8817`), then
`MINI_GPS_TOKEN=gps-test MINI_TOKEN=sync-test python3 skills/pair-phone/pair_phone.py pair --url http://127.0.0.1:8817`.
In the iOS Simulator there is no camera: open the same link with `xcrun simctl openurl <udid> "minigps://setup?…"`
built from the test key (never a real key).

Tests: `test_pair_phone.py` (address rules; against the real server: a good key, a wrong key, a switched-off
endpoint, the QR code read back to the exact link, the key never in the output, the first point seen).
Needs `server/target/release/server` or `MINI_SERVER_BIN`; skipped without it.
