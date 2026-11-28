# Expenses Tracker — Codex starter pack

Everything Codex needs to start building, and nothing from your real ledger.

## How to use

1. Create an empty folder (or the new GitHub repo) and unzip this pack into it, keeping the folder layout. `AGENTS.md` and `.agents/` must sit at the repo root (the `.agents` folder is hidden on macOS; press Cmd+Shift+. in Finder to see it).
2. Open the folder in Codex and say: "Read AGENTS.md and docs/PROJECT_PLAN.md, then start phase 0."
3. Codex will stop and ask you when a step needs your Google account or phone. In phase 0 it walks you through a one-time dev setup (test Sheet, Google Cloud project, `clasp login`) so it can push and self-test in Apps Script by itself afterwards. Run Codex on your own computer for this, not as a cloud task: the dev login can read your Gmail.

## What's inside

| Path | Contents |
| --- | --- |
| `docs/PROJECT_PLAN.md` | The full plan, exported from your doc |
| `docs/architecture.png` | Architecture diagram |
| `AGENTS.md` | Instructions Codex reads automatically, including the dev/test loop |
| `.gitignore` | Keeps credentials, build output and real emails out of git |
| `.agents/skills/expense-ui/SKILL.md` | UI design rules Codex loads for UI work |
| `fixtures/` | 35 synthetic Mandiri and Jenius emails (.eml) + `expected.json` |
| `reference/python/` | Your original parser and ledger CLI, cleaned |
| `reference/*.json` | Default categories, banks, payment methods; classification settings |
| `tools/` | Fixture generator and checker |

## What was removed or replaced, and why

- **Not included at all:** the ledger database and its 20+ backups, the receipt photo, notification queue and state, poll state, the `.env` helper scripts, the WebDAV snapshot script, the Telegram notification script, and the four agent skills (they describe your old server and chat setup).
- **In the reference code:** your name is no longer hard-coded; owner names come from the `EXPENSE_OWNER_NAMES` setting. Recipient names and account numbers in code comments, and your private AI gateway host, were replaced.
- **In the config:** your Gmail and Outlook addresses and the AI provider settings were dropped; only the bank sender addresses remain.
- **Fixtures:** every name, merchant, card digit, account number, reference and Message-ID is invented. The owner is "Andi Wijaya" (andi.wijaya@example.com).

## About the sample emails

They reproduce the layouts your Python tests covered, including the tricky ones: glued labels in the compact QR transfer, all four recipient-block layouts, Indonesian and English Jenius templates, foreign currencies and phone-number suffixes. Each has plain-text and HTML parts and an `Authentication-Results` header, so the sender check can be tested too.

They are reconstructions, not copies of real bank emails, so real emails may differ in markup. In phase 1, export 3–5 real emails per type from Gmail, run them through `npm run anonymize`, check the output yourself, and add them next to these.

`python3 tools/check_fixtures.py` runs your original parser over every fixture: all 35 match. Two outcomes are new behaviour the old parser didn't have: `unmatched` (unknown subject from a bank sender) and `unverified` (a forged sender).

## Development

With Node 22 or later and Python 3 installed, use `npm ci` and `npm test` to validate the rules. Run `npm run rules:index` if you edit files listed in the rule index.

Set up the private Apps Script project using the [Phase 0 guide](docs/PHASE_0.md). Run `npm run push:dev` to build and upload the private source. Run the fixture suite in Apps Script from `.build-dev/` using the `dev` credentials:

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user dev run devSelfTest
```

Run `npm run anonymize -- path/to/sample.eml` with an exported Gmail message. It writes a draft to the ignored `dev/anonymized/` directory. Use `--owner-funding` for a debit purchase funded by the account holder or `--self-transfer` for a transfer to the account holder. Review the entire draft before moving it into `fixtures/` and adding its expected result to `fixtures/expected.json`.

The reference parser is local-only. The [project plan](docs/PROJECT_PLAN.md#before-going-public) lists the source material to exclude before publishing.
