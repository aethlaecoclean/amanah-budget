# Qist Budget sync server

A small Cloudflare Worker (free plan) that does three jobs:
- **Accounts.** It checks Google sign-ins and emails sign-up codes. It stores email addresses, plus hashes of sign-in tokens and codes.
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

## Turn on sign-up

Sign-in needs two things: the keys below for each method, and `SIGN_IN` in both `wrangler.toml` files. Set it to `"google,email"`, or just one of them, once the keys are saved and Google is published. **When that change deploys, the app asks everyone to sign in**, so test it yourself straight away.

Add keys in Cloudflare under **Workers & Pages → amanah-sync → Settings → Variables and Secrets → Add**. Always pick type **Secret** (plain variables are wiped by the next deploy), then tap **Deploy**. Never put these keys in this repository.

### Email codes (Brevo, free for 300 emails a day, no card)
1. Sign up at **brevo.com**.
2. Under **Senders, Domains & Dedicated IPs**, add your own domain and the DNS records Brevo shows you, then add a sender on it, such as `qist@yourdomain`. A Gmail sender also works, but Brevo swaps the address for one of its own and codes are more likely to land in spam.
3. Under **SMTP & API → API keys**, create a key.
4. Add two secrets: `BREVO_API_KEY` (the key) and `MAIL_FROM` (the sender address).

### Continue with Google (free)
1. At **console.cloud.google.com**, create a project called *Qist Budget*.
2. Open **Google Auth Platform**, enter the app name and your email, and choose **External**.
3. On **Branding**, fill in every field below and save. Google hides the publish button until this page is complete. The three pages must be live first, so merge and deploy the app before this step.
   - App name: `Qist Budget`
   - User support email and developer contact: your own email. People signing in can see the support email.
   - App logo: leave empty. Adding one means Google has to review the app.
   - Application home page: `https://aethlaecoclean.github.io/amanah-budget/about.html`
   - Privacy policy link: `https://aethlaecoclean.github.io/amanah-budget/privacy.html`
   - Terms of service link: `https://aethlaecoclean.github.io/amanah-budget/terms.html`
   - Authorised domains: `aethlaecoclean.github.io` and `aethlaecoclean.workers.dev`
4. On **Audience**, choose **Publish app**. Until then only test users can sign in. The app only asks for the email address, so Google's app review isn't required, though Google may show the web address instead of the app's name.
5. Under **Clients**, create a client of type **Web application** with this authorised redirect URI, using your Worker's address:
   `https://amanah-sync.aethlaecoclean.workers.dev/v1/auth/google/callback`
6. Add two secrets: `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

If you change what the app or server stores, update `privacy.html` to match. If the app moves to a new address, change `APP_URLS` in both `wrangler.toml` files.

### Check the keys before switching on
Open `https://amanah-sync.aethlaecoclean.workers.dev/v1/auth/status`. Both methods should say `ok`. If not, it says which key Google or Brevo is refusing. This works while `SIGN_IN` is `"off"`.

### Limits built in
A code works once, for 10 minutes, on the device that asked for it, with 5 tries. Each address gets 5 codes an hour, each internet connection 20 an hour, and the server sends 280 a day at most, so it can't go over Brevo's free allowance. To switch sign-in off again, set `SIGN_IN` back to `"off"`.

## Optional: lock it to your app
In the Worker's **Settings → Variables and Secrets**, add a **Secret** named `ALLOWED_ORIGIN` with the value `https://aethlaecoclean.github.io`. Browsers on other websites can then no longer use your server.

## Cost
Personal or family use fits comfortably within Cloudflare's free Workers plan.
