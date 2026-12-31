# Blink

A local-first personal finance tracker that runs in your browser. Blink is built so logging an expense takes a few taps, and it keeps the ledger on your device. No account, no server, no analytics, no sync.

Wallets, budgets, charts, installments, recurring payments, debts, and savings goals live in IndexedDB. Install it as a PWA, use it offline after the first load, and back it up to a file: plaintext JSON or CSV, or a passphrase-encrypted `.blink` backup.

![Blink dashboard with synthetic demo data](docs/screenshots/dashboard.png)

**Status:** local-only release. Live demo: [blinkdemo.vercel.app](https://blinkdemo.vercel.app). Cross-device sync is not implemented. Encrypted backups are local files, not cloud storage. Blink has not had an independent security audit. It is a free side project, so keep your own backups.

## Why local only

Blink has no backend, so there is no server that can read your transactions, budgets, or debts. Cloud sync was designed and rejected before release: with readable rows in a database, the operator could see every entry.

The trade-off is that you manage backups, and data does not move between devices on its own. Sync needs end-to-end encryption, a threat model, and a crypto review before it belongs in a finance app. It is not in this release.

## Features

**Entry**
- Quick add for expense, income, or transfer in a few taps, with remembered wallet and category chips.
- Receipt photos downscaled and stripped of EXIF/GPS before local storage.

**Planning**
- Wallets and cards: balances, transfers, opening balances, statement cycles, payment tracking, cashback, and savings "apartados".
- Nested categories with weekly, monthly, and yearly budgets.
- Installments and recurring payments: schedules, progress, remaining balance, payoff month, early payment, and auto-logging.
- Savings goals, debts, payment agenda, monthly commitments, and 30-day projections.

**Review**
- Bar charts over week, month, and year, plus a category breakdown and any three-letter currency code.
- Light and dark themes.

**Data and install**
- PWA install and offline shell after the first visit.
- Backups: passphrase-encrypted `.blink` files, plaintext JSON and CSV, restore from JSON or `.blink`, and a read-only books integrity check.

## What makes this different

- No accounts, no login, no API routes, no analytics. The ledger stays in your browser's IndexedDB.
- Receipt photos are re-encoded and stripped of EXIF/GPS before they are saved.
- Backups can be plaintext JSON/CSV or passphrase-encrypted `.blink` files (AES-256-GCM, scrypt). Plaintext exports are labeled as readable by anyone who gets the file.
- Money math runs on the raw transaction set with per-operation cent rounding; one currency per wallet, no silent FX conversion.
- Sync was dropped before release because readable rows in a hosted database would let the operator see every transaction. If it returns, it has to be end-to-end encrypted.

## Run locally

Requires Node.js 20+ and npm.

```bash
npm install
npm run dev      # http://localhost:3000
```

Open http://localhost:3000, tap +, log an expense, then open Settings and try "Download encrypted backup (.blink)" to see the passphrase flow.

Checks:

```bash
npx tsc --noEmit
npm run lint
npm test
npm run build
```

The suite covers 30 test files, including `lib/local-only.test.ts`, which asserts there are no API routes and no runtime network calls, and `lib/encrypted-backup.test.ts`, which covers the RFC 7914 scrypt vector, wrong passphrase, tamper rejection, and header authentication.

No environment variables, database, or external account are needed. There is no server API; the app is a client-rendered Next.js shell backed by IndexedDB and localStorage.

Deploy to a Next.js/Node host over HTTPS (Vercel or similar), or run locally on `localhost`. Plain HTTP LAN origins do not expose `crypto.randomUUID`, `crypto.subtle`, or service workers; use HTTPS for LAN or phone testing. Running on a public host is supported; the public demo runs at [blinkdemo.vercel.app](https://blinkdemo.vercel.app).

## Privacy and data handling

- Blink sends no ledger data anywhere. Rows, settings, and receipt photos stay in this browser's IndexedDB and localStorage.
- Blink has no analytics, accounts, login, password reset, or server API.
- Receipt photos are re-encoded, EXIF/GPS stripped, and stored locally with the transaction.
- Local data is not encrypted at rest. Your browser profile and device protect it. Use a screen lock and full-disk encryption.
- Plaintext exports (`.json`, `.csv`) are readable by anyone who gets the file. Store them like a bank statement.
- Encrypted backups (`.blink`) protect the backup file only. Encryption happens in the browser before download. A weak passphrase can still be guessed offline, so use a long unique passphrase or a password manager. The passphrase is not stored or transmitted; lose it and the backup cannot be recovered.
- Clearing site data removes the ledger from this browser. Export a backup first.
- On iOS, a home-screen web app and a Safari tab on the same origin use separate storage. Move data between them with a backup file, ideally `.blink`.
- No cross-device sync in this release.
- Blink has not had an independent security audit. The `@noble/hashes` library it uses for scrypt has its own project review history; Blink's backup format has not been separately reviewed.

## Backups

Pick based on where the file goes:

| Use | File | Readable? |
|---|---|---|
| Store in a cloud drive, email, or USB stick | Encrypted `.blink` | No. Needs your passphrase to restore |
| Restore on this device, or inspect the data | Plaintext `.json` | Yes. Anyone with the file can read it |
| Open in a spreadsheet | Plaintext `.csv` | Yes. Anyone with the file can read it |

Export from Settings. Restore accepts `.json` or `.blink`. For `.blink`, Blink decrypts locally first. A wrong passphrase or damaged file shows an error and leaves existing local data untouched. After decryption you still confirm before the backup replaces current data.

Encrypted backup details:

- Encryption: AES-256-GCM with a fresh random 96-bit IV per backup.
- Key derivation: scrypt (`N=65536`, `r=8`, `p=1`, 64 MiB memory, 16-byte random salt) using `@noble/hashes`.
- Passphrase: at least 10 characters, never stored or transmitted. Losing it means the backup cannot be recovered.
- Format, version, KDF parameters, and salt are authenticated as AES-GCM additional data, so tampering fails closed.
- Receipt photos are included only when "Include receipt photos" is checked; otherwise they stay on the device.

The encryption protects the backup file. It does not encrypt live data in the browser and does not replace a screen lock on your device.

## Screenshots

All screenshots use synthetic demo data only.

| | |
|---|---|
| ![Dashboard](docs/screenshots/dashboard.png) | ![Quick add](docs/screenshots/quick-add.png) |
| ![Cards in dark mode](docs/screenshots/cards.png) | ![Budgets](docs/screenshots/budgets.png) |
| ![Stats](docs/screenshots/stats.png) | ![Installments](docs/screenshots/installments.png) |
| ![Recurring payments](docs/screenshots/recurring.png) | ![Mobile dashboard in dark mode](docs/screenshots/mobile.png) |

## Tech stack

Next.js 16 (App Router), React 19, Tailwind CSS v4, Dexie (IndexedDB), lucide-react, `@noble/hashes`, Vitest. No chart library, no backend, no analytics.

## Project layout

- `app/page.tsx`: app shell, tabs, dashboard, and money-memo chain
- `app/layout.tsx`, `app/manifest.ts`, `app/icon*`, `app/apple-icon.tsx`: metadata and PWA icons
- `components/`: QuickAdd, Managers, Charts, PaymentAgenda, MonthlyCommitments, Icons
- `lib/db.ts`: Dexie schema and local write hooks
- `lib/balances.ts`, `lib/stats.ts`, `lib/format.ts`, `lib/audit.ts`: pure money, stats, backup, and integrity logic
- `lib/encrypted-backup.ts`: client-side AES-256-GCM + scrypt backup encryption/decryption
- `lib/installments.ts`, `lib/recurring-payments.ts`, `lib/goals.ts`, `lib/agenda.ts`, `lib/projections.ts`: local feature logic
- `lib/fixtures/synthetic-legacy-backup.json`: synthetic regression fixture; no real user data

## Feedback and security

Open an issue for bugs or ideas. Do not paste real bank data, real backups, or receipts into issues.

For a security problem, use the contact method on the GitHub profile instead of opening a public issue with details.

## License

MIT. See `LICENSE`.

Third-party: Next.js, React, Tailwind CSS, Dexie, lucide-react, `@noble/hashes`. Screenshots use synthetic data only.
