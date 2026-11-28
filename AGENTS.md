# AGENTS.md — Expenses Tracker on Apps Script

You are building a Gmail-only expense tracker and mobile-first dashboard on Google Apps Script, stored in the user's own Google Sheet.

## Read first

1. `docs/PROJECT_PLAN.md` is the source of truth. Decisions in it are final unless listed under "Open questions"; those have defaults you may use.
2. Work phase by phase (Roadmap section). Do not start a phase until the previous phase's exit criteria pass.
3. When a step needs the human (see "Your manual steps": Google sign-in, permissions, clasp login, real phones, real emails), stop and ask. Never work around it.

## What is in this repo at the start

| Path | What it is | How to use it |
| --- | --- | --- |
| `docs/PROJECT_PLAN.md`, `docs/architecture.png` | The plan | Read fully before phase 0 |
| `fixtures/mandiri/*.eml`, `fixtures/jenius/*.eml` | 35 synthetic bank emails, all names and numbers invented | Test inputs for the rule engine |
| `fixtures/expected.json` | Expected result per fixture; `outcome` is what the new app must do | Your Node tests must assert every entry |
| `reference/python/email_import.py`, `expenses.py` | The original Python parser and ledger CLI, personal data removed | Behaviour reference only. Port parsing, amount/date helpers, dedupe and classification logic. Do NOT port mail connectors, SQLite, the JSONL queue or the CLI |
| `reference/default_config.json` | Original categories, banks, payment methods, currencies | Seed data for the Categories, Banks and PaymentMethods tabs |
| `reference/classification_settings.json` | Prefix overrides, confirm prompts, policy, bank senders | Seed data for rules and settings |
| `tools/make_fixtures.py`, `tools/check_fixtures.py` | Generate fixtures; check them against the reference parser | `python3 tools/check_fixtures.py` must print 35/35 |
| `.agents/skills/expense-ui/SKILL.md` | UI design rules | Load for any UI work |

Fixtures use the owner name `ANDI WIJAYA`; set `owner_names` to it in tests.

## Commands (create them in phase 1)

- `npm test` — Node tests: rule engine against every fixture, transforms, classifier chain, dedupe, sanitizeCell.
- `npm run screenshots` — Playwright screenshots of every screen (phase 4 onward).
- `npm run anonymize -- <file.eml>` — scrub a real email into a fixture.
- `npm run push:dev` — build `.build-dev/` (src + dev manifest overlay + DevTools.js + generated DevFixtures.js) and `clasp push` it to the private DEV script.
- `clasp run --user dev devSelfTest` — run the self-test inside Apps Script; must return `ok: true`.
- `npm run push:template` — push plain `src/` to the public template (phase 5 only).

## Development loop (see "Development and testing loop" in the plan)

The human does a one-time setup in phase 0: DEV Sheet, Google Cloud project, OAuth desktop client, `clasp login --user dev --use-project-scopes ...`, API Executable deployment. Guide them step by step; never ask them to paste `client_secret.json`, `~/.clasprc.json` or tokens into the chat.

For every task:

1. `npm test` passes.
2. `npm run push:dev`.
3. `clasp run --user dev devSelfTest` returns `ok: true`.
4. UI work: `npm run screenshots`, reviewed against the expense-ui skill.
5. Anything needing the human (new OAuth scope → re-run `clasp login --use-project-scopes`, permission screen, phone check, real-email check): stop and say exactly what to do.

`devSelfTest` output must never include email text, merchants, amounts, names or account numbers: only counts, rule ids and error messages. It must not write to real tabs.

`executionApi` lives only in `dev/appsscript.dev.json`. CI fails if `src/appsscript.json` contains it.

A task is done only when steps 1–4 above pass (step 3 once phase 2 has started).

## Hard rules

- **No personal data, ever.** Never commit real emails, ledgers, names, card or account numbers, email addresses or API keys. New fixtures come only from `npm run anonymize` plus a human check. CI runs gitleaks.
- **Rules are data.** Bank parsing lives in `rules/*.json`. Never fetch or `eval` remote code.
- **Untrusted input.** Email text is untrusted: write it to the Sheet via `sanitizeCell()`, show it only via `textContent` or Ionic properties (no `innerHTML` with data), and import only mail whose Authentication-Results pass DKIM or DMARC for the bank's domain.
- **Owner only.** Web app runs as "execute as me, access only myself". No multi-user features.
- **Plain JavaScript, no bundler.** Apps Script V8 on the server; Ionic web components, Ionicons and Chart.js from CDNs with exact pinned versions on the client. No React, Vue or Angular.
- **Least privilege.** Only the OAuth scopes listed in the plan. Gmail access is read-only via the Advanced Gmail service.
- **Stay in scope.** Do not build anything in the plan's "Not in v1" list. Ask before adding anything not in the Features table.
- **Schema changes** go through `Migrations.js`; never edit an existing migration after release.
