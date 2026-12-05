# Rules for helpers in fernscout-mini
- Plan: docs/plan.html. Design: docs/DESIGN.md. Mockup (source of truth for the web UI): http://develop.nb.severin.io:8792/r7/ (files in ~/orch-dev/share/fernscout-mini/r7/).
- Work only in your own folder (server/, cli/, ios/, skills/ ...); change a shared file (docs/api.md, README) only with a short note in your ticket.
- The HTTP API contract lives in docs/api.md and is owned by the server ticket. Others read it; ask there for changes.
- Never commit real content, photos, tokens or secrets. example/ holds dummy data only. A real copy for local tests is at ~/orch-dev/fernscout-mini-stack/travel-stack/work (read only, never commit, never publish).
- Repo: github.com/severinlindenmann/fernscout-mini (private). Push only your own branch and open a pull request; never push to main, never merge. No publish to the internet, nothing that costs money: ask the owner through orch ask.
- Headless Chromium always with --use-mock-keychain --password-store=basic.
- Work in your own git worktree and branch (git worktree add ../fernscout-mini-<ticket> -b <ticket-id>-<short>), small commits, PR to main.
- Web changes: run `web/test/verify.sh` before saying done (stamps, syntax, languages, then browser checks on phone and desktop: screens, German text in en/hu, overlaps, replay, accessibility, approved pictures). Paste its last lines into the ticket handover. Details: web/test/README.md.
