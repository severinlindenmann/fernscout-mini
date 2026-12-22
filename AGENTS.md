# Rules for helpers in fernscout-mini
- Plan: docs/plan.html. Design: docs/DESIGN.md. Mockup (source of truth for the web UI): http://develop.nb.severin.io:8792/r7/ (files in ~/orch-dev/share/fernscout-mini/r7/).
- Work only in your own folder (server/, cli/, ios/, skills/ ...); change a shared file (docs/api.md, README) only with a short note in your ticket.
- The HTTP API contract lives in docs/api.md and is owned by the server ticket. Others read it; ask there for changes.
- Never commit real content, photos, tokens or secrets. example/ holds dummy data only. A real copy for local tests is at ~/orch-dev/fernscout-mini-stack/travel-stack/work (read only, never commit, never publish).
- Repo: github.com/severinlindenmann/fernscout-mini (private). Never push to main. No publish to the internet, nothing that costs money: ask the owner through orch ask.
- Headless Chromium always with --use-mock-keychain --password-store=basic.
- Work in your own git worktree and branch made from the newest main (git fetch; git worktree add ../fernscout-mini-<ticket> -b <ticket-id>-<short> origin/main), small commits.
- Web changes: run `web/test/verify.sh` before saying done (stamps, syntax, languages, then browser checks on phone and desktop: screens, German text in en/hu, overlaps, replay, accessibility, approved pictures). Paste its last lines into the ticket handover. Details: web/test/README.md.

## Pull requests (so they never pile up again)
In Dec 2026, 16 PRs sat open for a week: helpers were not allowed to merge, nobody was asked, new work was stacked
on open PR branches and the live app was built from side branches. So:
- Every PR goes to main. Never base a branch or a PR on another PR's branch, and never build or deploy from a
  side branch. The CI check `base-is-main` fails a PR that targets anything else.
- Need code from a PR that is not merged yet? Get that PR merged first (or wait for it), then branch from main.
- When the checks are green, merge your own PR into main yourself (`gh pr merge <n> --merge --delete-branch`), then pull
  main. Red: fix it; do not merge red, and do not leave it open.
- A merge into main goes live: right after the merge, run the Personal workspace's tools/deploy-travel.sh once; it
  deploys main to travel.severin.io and rolls back when the live page does not come up. A daily 03:00 run (PER-29) is
  only the fallback (owner's choice, 22 Dec 2026). So
  before you merge, also run `web/test/verify.sh` for web changes and look at the change in the browser.
- Before you hand a ticket over, none of your PRs are left open, except drafts the owner must look at first
  (say so in the ticket with the PR link).
- Going live is separate: the live app is built only from main, and publishing it needs the owner's OK through orch ask.
- Checks (`.github/workflows/ci.yml`, on every PR): `cargo test --workspace` and `sh skills/run-tests.sh`. Run both before you push; merge only when CI is green.
