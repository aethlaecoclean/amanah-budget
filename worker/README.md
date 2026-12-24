# Qist Budget sync server

A small Cloudflare Worker (free plan) that does three jobs:
- **Accounts.** It checks passkeys and emails fallback codes. It stores passkey public keys, any fallback email addresses, and hashes of sign-in tokens and codes.
- **Encrypted sync.** It stores budget records that the app has already encrypted, so it can't read them.
- **Push notifications.** It sends your bill and Zakat reminders on time.

It uses Durable Objects (SQLite) for storage and a cron trigger every 15 minutes for reminders. Sync and notifications need no API keys or secrets: the notification signing key is generated automatically the first time it runs.

## Deploy from your phone (about 10 minutes)

1. Sign in at **dash.cloudflare.com**. Go to **Workers & Pages** (on a phone it may be under the ☰ menu, in *Compute*).
2. Tap **Create application**, then **Get started** next to **Import a repository**.
3. Choose your **GitHub** account and select the **amanah-budget** repository. Allow Cloudflare access to it if asked.
4. Configure:
   - **Project name:** `amanah-sync`. It must be exactly this, matching `wrangler.toml`.
   - **Root directory** (sometimes under *Advanced settings*, or called *Path*): `worker`
   - **Build command:** leave empty
   - **Deploy command:** `npx wrangler deploy` (the default)
5. Tap **Save and Deploy**, then wait about a minute for the build to finish.
6. If Cloudflare asks you to choose a **workers.dev subdomain**, pick any name.
7. Open the Worker and copy its address, e.g. `https://amanah-sync.yourname.workers.dev`. Opening it in your browser should show `{"ok":true,"service":"amanah-sync",...}`.

Then, in the app, go to **Settings → Sync & notifications**, paste the address and tap **Start syncing from this device**.

Every future change pushed to the GitHub repo redeploys the Worker automatically.

## Passkeys and emailed codes

`SIGN_IN` in both `wrangler.toml` files decides how people get in:
- `"passkey,email"`: a passkey, with an emailed code as the fallback.
- `"passkey"`: no emails.
- `"off"`: the app opens without signing in. Use this if something goes wrong; it also releases devices that are already locked.

Passkeys need no keys or accounts anywhere. If the app moves to a new address, change `APP_URLS` in both files. Everyone then has to set up again, because passkeys belong to an address. If you change what the app or server stores, update `privacy.html` to match.

### Emailed codes (Brevo, free for 300 emails a day, no card)
The app offers emailed codes only while Brevo accepts the key and the sender, so this can be done any time.
1. Sign up at **brevo.com**.
2. Under **Senders, Domains & Dedicated IPs → Senders**, add the address the codes come from and verify it. An address on your own domain is best. A Gmail address works, but Brevo swaps it for one of its own and codes are more likely to land in spam.
3. Under **SMTP & API → API keys**, create a key.
4. In Cloudflare, open **Workers & Pages → amanah-sync → Settings → Variables and Secrets** and add `BREVO_API_KEY` (the key) and `MAIL_FROM` (exactly the sender address). Pick type **Secret**, because plain variables are wiped by the next deploy, then tap **Deploy**. Never put these in this repository.
5. Open `https://amanah-sync.aethlaecoclean.workers.dev/v1/auth/status`. It should say `ok`. If not, it says what Brevo is refusing.

### Limits built in
A code works once, for 10 minutes, on the device that asked for it, with 5 tries. Each address gets 5 codes an hour, each internet connection 20 an hour, and the server sends 280 a day at most, so it can't go over Brevo's free allowance.

## Optional: lock it to your app
In the Worker's **Settings → Variables and Secrets**, add a **Secret** named `ALLOWED_ORIGIN` with the value `https://aethlaecoclean.github.io`. Browsers on other websites can then no longer use your server.

## Cost
Personal or family use fits comfortably within Cloudflare's free Workers plan.
