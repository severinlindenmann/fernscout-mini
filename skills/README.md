# Claude skills for fernscout-mini

Each folder is one skill: a `SKILL.md` (what it is for, the rules, the steps, a worked example on `example/`)
and a small Python 3 tool that uses the standard library only. Copy or link a folder into `.claude/skills/` (or
your agent's skill folder) to use it; the tools are run from the repository root.

| Skill | For |
|---|---|
| [mini-new-day](mini-new-day/SKILL.md) | write a day from notes and photos, in the fernscout.ch format, as a draft |
| [mini-privacy-check](mini-privacy-check/SKILL.md) | before syncing: guest-only things made public, home places, photo GPS, contacts, faces |
| [mini-preview](mini-preview/SKILL.md) | the real server on the local folder, checked as visitor and as reader, phone screenshots |
| [mini-sync](mini-sync/SKILL.md) | privacy check, dry run, sync, then proof that server and folder match |
| [mini-setup-server](mini-setup-server/SKILL.md) | deploy as an orch publish app with its settings; asks before anything costly or public |
| [pair-phone](pair-phone/SKILL.md) | pair the Mini GPS iPhone app: check server and phone key, QR code in a window on this Mac, wait for the first point |
| [generate-figures](generate-figures/SKILL.md) | the walking traveller figures of a trip (`figures/*.json`), same files as fernscout.ch |
| [photobook](photobook/SKILL.md) | a printed book from a photo folder (trip or wedding) or a trip: clean-up, AI story, editor link with a live price, free Gelato draft order. Its tool is `photobook/` (TypeScript, Node), not Python |
| [trip-film](trip-film/SKILL.md) | an animated map film of a trip (MP4 with music and sounds), cartoon or satellite look, 16:9 or 9:16. Run with `uv run` (Playwright, ffmpeg, numpy), not standard library only |

`lib/mini_content.py` reads a content folder with the server's visibility rules and handles EXIF without a library.

Tests: `skills/run-tests.sh` (the preview, sync, setup and pair-phone tests start the real server and need
`server/target/release/server` built, or `MINI_SERVER_BIN`; they are skipped without it).
Later, in the same place: e-mail digest of a day.
