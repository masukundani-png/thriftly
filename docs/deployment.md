# Deploying Emakethe (Render)

**What:** Render runs `node server.js` for us on a rented server and gives it an `https://….onrender.com` address.
**Why:** a phone can't reach `localhost` on a PC, and the app needs its backend for logins, orders and the wallet.
**How:** push the code to a private GitHub repo, then let Render build it from `render.yaml`.

## Build process
None. There are no npm dependencies. Render runs `node --version` then `node server.js`. Needs Node 22.13+ (we test on 24); `render.yaml` sets `NODE_VERSION=24`.

## Infrastructure requirements
- One web service, **one instance only**. The database is a SQLite file, so two instances would each have their own data.
- A **persistent disk** mounted at `/data` holding the database (`/data/emakethe.db`) and uploaded photos (`/data/uploads`). Without it, every redeploy erases all users, orders and photos. Disks need a paid Render plan (about $7/month plus a small disk fee; check Render's current pricing).

## Environment variables
Names and meaning are in `thriftly/.env.example`. `render.yaml` already sets the required ones (`NODE_ENV`, `TRUST_PROXY`, `DB_FILE`, `UPLOADS_DIR`). Add secrets (Google, SMS, MoMo keys) in the Render dashboard under **Environment**, never in git.

## Database migrations
Tables are created and upgraded automatically on start (`server.js`). Back up before deploying a version that changes the schema.

## Deployment steps (first time)
1. Put the code on GitHub as a **private** repo (commands below).
2. Create a Render account (you do this: billing details are yours). Choose **New > Blueprint**, pick the repo; Render reads `render.yaml`.
3. Wait for the deploy to go green, then open the `.onrender.com` link on your phone.
4. Register your own account on the site (email + password). This is your owner/seller account.
5. Phone: open the link, browser menu > **Add to Home Screen**.

```bash
cd C:\Users\Sobho\Projects\thriftly
git add render.yaml docs thriftly
git commit -m "build: add Render deployment config"
gh repo create emakethe --private --source=. --push
```

## What works in production, and what doesn't yet
Production mode refuses to fake anything. Until you add the real keys:
- Email + password sign-up and login: **works**.
- Phone-number (SMS) sign-in, Google sign-in, MoMo top-up/withdraw: **return an error** (503) on purpose.
- There are **no demo accounts** and no demo top-ups, so wallets start at E0. Cash-on-collection purchases work without a wallet.
- Pick-up desk staff: give a user a `point_id` in the database (see README). There is no admin screen yet.

## Rollback
Render keeps previous deploys: **Events > Rollback**. Rolling back code does not roll back data, so schema-changing releases need a backup first.

## Monitoring and logs
Render dashboard > **Logs**. The health check hits `/api/meta`; Render restarts the service if it stops answering.

## Backups and recovery
The whole marketplace is two things on the `/data` disk: `emakethe.db` and `uploads/`. Turn on Render disk snapshots and also copy `emakethe.db` off the server regularly. Test a restore once before real money is involved.

## Before real users and real money
- [ ] Tests pass (`node tests/test.mjs`, `node tests/test-signin.mjs`, `node tests/qa-probe.mjs`)
- [ ] Real SMS, Google and MoMo keys tested in each provider's sandbox
- [ ] Legal check on holding wallet balances (Central Bank of Eswatini or a lawyer)
- [ ] Terms of service and privacy page
- [ ] Admin tooling to remove listings and suspend users
