# Emakethe

Second-hand marketplace for Eswatini. Anyone can sign up, open a shop, list items, and buy from other shops.
One account can both buy and sell. Prices are in Emalangeni (E).

Run: `node server.js` (Node 22.5+, no npm install needed) → http://localhost:3000
Demo data: `node seed.js` (accounts below). Tests: `node tests/test.mjs` (functional), `node tests/test-signin.mjs` (mobile/Google sign-in, MoMo) and `node tests/qa-probe.mjs` (hostile inputs, races, sessions)
Install as an app: open the site on a phone → "Add to Home Screen". English / siSwati switch in the top bar.

## Demo accounts (password `demo1234`)
- `seller@demo.com`: shop with listings, subscribed
- `buyer@demo.com`: E500 wallet
- `point@demo.com`: pick-up desk staff at the Mbabane pick-up point

## How it works
- **Buying is free.** Only *selling* needs a seller subscription (the first 30 days after opening a shop are free, then E10 per 30 days; set `SUB_PRICE=5`..`10`),
  paid from the wallet. Without it a seller can't list, their items are hidden and can't be bought.
- **Collection:** buyers collect from the seller, or from a pick-up point. Every order has a 6-digit PIN
  (shown only to the buyer). The seller (or the pick-up desk) enters the PIN at handover, which completes the sale.
  Pick-up point orders must be paid from the wallet. 5 wrong PINs lock the order.
- **Wallet:** wallet payments are held until handover, then released to the seller; cancelling refunds.
  Top-ups are **simulated** (`NO_DEMO_TOPUP=1` disables them) until a real payment provider is connected.
- **Offers** (seller enables per item), **auctions** (bids hold wallet funds, anti-sniping 2-minute extension), **wishlist**.
- Pick-up points live in the `points` table (starter list, addresses to be confirmed). Give a user a `users.point_id` to make them desk staff.

## Sign-in and MTN MoMo: setup
Everything works in **demo mode** with no keys (SMS codes are shown on screen, MoMo is simulated; a number ending `0000` simulates a declined payment).
In production (`NODE_ENV=production`) anything not configured refuses to work rather than fake-succeeding. Set these environment variables:

| Feature | Variables |
|---|---|
| **Google sign-in** | `GOOGLE_CLIENT_ID`: Google Cloud Console > Credentials > OAuth client ID (Web). Add your site URL under "Authorized JavaScript origins". |
| **SMS codes** | `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_FROM`, **or** `SMS_WEBHOOK_URL` (+ optional `SMS_WEBHOOK_TOKEN`) to post `{to, message}` to any local SMS gateway |
| **MTN MoMo** | `MOMO_MODE=live`, `MOMO_BASE_URL`, `MOMO_TARGET_ENV`, `MOMO_CURRENCY=SZL`, `MOMO_COLLECTION_KEY/_USER/_APIKEY` (top-ups), `MOMO_DISBURSEMENT_KEY/_USER/_APIKEY` (withdrawals), `MOMO_CALLBACK_URL=https://your-site/api/momo/callback` |

The live Google, SMS and MoMo calls follow the providers' documented APIs but **have not been run against the real services** (no credentials
were available); the logic around them is tested with fakes. Before launch, test each in the provider's sandbox. Serve the site over HTTPS.
Holding customers' wallet balances may need a payments licence or a licensed partner: check with the Central Bank of Eswatini / a lawyer.

## Not built yet
Card payments, disputes, chat, notifications, admin panel, auto-renewing subscriptions.
The siSwati translations are a draft for a native speaker to review.
