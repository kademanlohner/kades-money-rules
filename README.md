# Kade's Money Rules

A private, single-user money and accountability app.
**IF IT IS OPTIONAL, IT WAITS.**

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/kademanlohner/kades-money-rules)

## What it does
- Strict 30-day reset, WAIT list, purchase checker, daily check-in, bills, goals, debts.
- Read-only bank data through SimpleFIN (balances and purchases, usually once a day).
- Reminders through Web Push (no money details on the lock screen).
- Passkey sign-in (fingerprint or screen lock). A one-time recovery code for a lost phone.

It **cannot** move money, block a checkout, freeze cards, cancel subscriptions, or trade.

## Where data lives
- Your own Cloudflare account: a D1 database (app data, bank data, reminder subscriptions, passkey public keys).
- The SimpleFIN access link stays on the server. It is never sent to the browser or logged.
- No bank passwords are ever stored. Demo data stays on the device only.

## Setup
1. Click **Deploy to Cloudflare** above. Sign in with GitHub.
2. When asked for `SETUP_CODE`, type a private code you will remember for a few minutes (for example 6 numbers).
3. Open the app link Cloudflare gives you, on your Android phone, in Chrome.
4. Type the setup code, then lock the app with your fingerprint. Save the recovery code.
5. In the app: My money → Bank connections → paste a SimpleFIN setup token.
6. Settings → Turn reminders on → Send a test reminder.

## Development
```
npm install
cp .dev.vars.example .dev.vars   # set SETUP_CODE
npm run dev
npm test                         # money-rule tests
```
All balances, budgets and rule checks are plain code in `public/engine.js`. No AI changes numbers.
