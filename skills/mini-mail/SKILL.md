---
name: mini-mail
description: Write and send the weekly teaser mail of a fernscout-mini trip - where we are (map with the week's route and a pin), one photo, two sentences, a button that signs the reader in and opens the day - in every reader's own language. Makes the draft, opens a local preview of what goes to whom, and sends only after the owner presses Send. Use when somebody says "weekly mail", "teaser", "write the mail to the family", "send this week's update", or once a week while a trip is running.
---

# mini-mail

One short mail per week while travelling. The skill writes the draft on the laptop, the owner looks at it in a
local preview (every language as the real mail, who gets which one), and only the owner's Send makes the server
mail it: one mail per second, each person once per draft, in their language, with a personal sign-in link and an
unsubscribe link. No tracking pixel, no counters.

Everything runs through the `mini` command (cli/): `mini mail draft | preview | test | send | status`. The
server side is `api/mail/*` (docs/api.md, "Weekly teaser mail").

## The draft

`mail/<ISO week>/` in the content folder (never uploaded by `mini sync`):

| File | What |
|---|---|
| `mail.json` | week, trip, `day` (the entry id the button opens), `photo` (`media/<trip>/<day folder>/<file>`), `from`/`to`, `map`, `mapCredit`, `status` (`draft` / `sent`) |
| `<lang>.md` | one per language: `subject:` (inbox), `title:` (the short heading, without the week: that is in `header:`), `header:`, `button:` (the day's name), `caption:` (under the photo), `stats:`, `signature:`, `translated: yes/no`, then a line `---` and the two sentences |
| `map.jpg` | the week's route, a dot per day's place, a ring where the week began and a red dot where you are now; 1200×560 JPEG |
| `sent.jsonl` | from the server: who got it, when, which language, sent or error |

## Rules

- **Only what signed-in readers can see.** Published days only, never a private trip, day or photo, never costs,
  never something from `private/`. The server refuses a photo that is not in a published day.
- **Nothing goes out without the owner's Send.** Never run `mini mail send` on your own. Show the preview; the
  owner presses Send there (or says "send it", then `mini mail send <week>` with the list read back to them).
- **Languages**: every contact has `lang` in `private/contacts.json` (stored when they sign in: the language of
  the site; the owner can change it there, `mini sync --contacts-up` sends it). A draft gets the languages of
  config.json `languages` plus every language a contact asked for. German and English come from the days
  (`title`/`content`, `translations.en`); every other language you translate and mark `translated: yes`, so the
  preview shows it as translated and somebody who reads it can check before sending. A reader whose language the
  draft does not have gets English, else German.
- **Teasers off**: `"mail": "off"` in a contact (or the reader's own unsubscribe) means no teaser; they can still
  read the site.
- **Tone**: the owner's voice from the days, plain and warm, no emoji, no superlatives the days do not say.
  Subject = "Woche N: <place> – <two or three things>". Exactly two sentences.
- **No real addresses** in the repo, tests or examples: `example.ch`.

## Steps

1. `mini sync` first, so `private/contacts.json` (languages, who said no) and `.mini/inbox.json` (hearts) are current.
2. `mini mail draft` (or `--week 2025-W36`, `--trip <id>`): picks the days since the last teaser that went out
   (else the last 7 days), the button's day and photo (the most-hearted day with a photo, else the newest), the
   stats line, draws `map.jpg` (tiles: config.json `mail.tiles`, default OpenStreetMap made grey and quiet; a
   CARTO Positron URL with `{key}` gives a nicer map once MINI_TILES_KEY is set; `--offline` without
   tiles) and writes a first `<lang>.md` per language with `TODO` where the sentences go.
3. Read the days of the week (`trips/<trip>/entries/*.json` listed in `mail.json` `days`) and write in each
   `<lang>.md`: the subject, a short `title` (4 to 7 words, no week number), the two sentences, and check `button`, `caption` and `stats` read well (inflect
   the place in Hungarian: "most Kata Beachen"). Pick another photo or day in `mail.json` when a better one fits
   (it must be a published photo of that week). `mini mail send` refuses while a text still says `TODO`.
4. `mini mail preview --open`: show the owner the page. It lists every recipient by language (uncheck someone,
   or change their language for this mail), shows each language at desktop and phone width, "Testmail an mich"
   sends every language to config.json `mail.testTo` (links there open the day but sign nobody in), "Text
   ändern" opens the `.md` file and the preview reloads when it is saved.
5. The owner presses Send. The dialog shows the progress (one per second); Stop cancels after the current mail.
   Afterwards `sent.jsonl` is written and `mail.json` says `sent`. `mini mail status <week>` shows it again and
   lists failed addresses; sending the same draft again sends only to the ones that did not get it.

## Log mode (no mail account yet)

Until the mail account exists (MINI_SMTP_URL unset or `log`), the server writes every mail as an `.eml` file to
`$DATA_DIR/outbox/<week>/` instead of sending it, and the CLI says "log mode, nothing sent". Open one with Mail
or `python3 -m email` to check it.

## Worked example (example/)

`sh cli/e2e-mail.sh` runs the whole flow against a local server in log mode on a copy of `example/content`:
contacts with languages, draft, preview, test mail, Send, the personal link signing in and opening the day,
unsubscribe, and the next week leaving the unsubscribed reader out.
