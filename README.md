# Qist Budget

*Qist* (قسط) means a fair share. This is a zero-based budgeting app with Zakat & Sadaqah tracking. Anyone can set it up for free with a passkey (Face ID, fingerprint or device PIN), and nothing opens until they do. After that it runs on your own device, online or offline, with no fees and no external libraries. Your budget is stored in your browser's IndexedDB, and an encrypted backup goes to the sync server so a lost device doesn't mean a lost budget.

## What's inside

```
amanah-budget/
├── index.html        App shell
├── manifest.json     Lets you install it to your home screen
├── sw.js             Service worker (offline cache)
├── serve.py          Local server (Python standard library only)
├── css/styles.css    Light & dark theme, mobile-first
├── js/app.js         All screens: Budget, Transactions, Zakat, Goals, Reports, Settings
├── js/db.js          IndexedDB storage
├── js/csv.js         Bank CSV parser + CommBank/NAB/ANZ/Westpac detection
├── js/charts.js      SVG charts (no libraries)
├── js/trips.js       Umrah & Hajj trip budgets
├── js/utils.js       Money, dates, Hijri conversion
├── js/sync.js        Encrypted sync + notifications
├── js/auth.js        Setting up, unlocking and getting a budget back
├── js/passkey.js     Face ID / fingerprint / PIN (WebAuthn)
├── worker/           Cloudflare server: accounts, sync & push
└── icons/            App icons
```

---

## 1. Run it on your computer

You need Python 3 (macOS and most Linux systems already have it; on Windows get it from python.org and tick "Add to PATH").

```bash
cd amanah-budget
python serve.py          # Windows: py serve.py
```

Open **http://localhost:8080**. On `localhost`, offline mode and "Install app" (the ⊕ icon in Chrome or Edge's address bar) work straight away.

> No Python? `npx serve -l 8080 .` (Node.js) or `python -m http.server 8080` also work.
> Please don't open `index.html` by double-clicking it: browsers block service workers and modules on `file://` addresses.

## 2. Open it on your phone (same Wi-Fi)

1. Leave `serve.py` running. It prints a line like `On your phone: http://192.168.1.23:8080`.
2. Type that address into your phone's browser (Safari on iPhone, Chrome on Android).
3. If it doesn't load, allow Python through your computer's firewall:
   - **Windows:** accept the "Allow access" prompt for *Private networks*.
   - **macOS:** System Settings → Network → Firewall → Options → allow Python.

The app works fully at this address **while your computer is on**. But browsers only allow offline caching and proper installation over **HTTPS** (or on `localhost`). For an app that works when your computer is off, do step 4. It takes about 10 minutes, once.

## 3. Important: each device has its own data

The phone and the computer each keep **separate** copies of your data. Pick one device as your main budget (most people use the phone). To move data between devices: **Settings → Export full backup (JSON)**, send the file over, then **Restore from backup** on the other device.

Your data is also tied to the exact address you open, e.g. `https://192.168.1.23:8443`. If your computer's IP address changes, the app will look empty. Your data isn't lost: go back to the old address, or restore a backup. To prevent this, give your computer a fixed IP with a *DHCP reservation* in your router's settings.

## 4. Full offline install on your phone (HTTPS)

You'll use **mkcert**, a free tool that makes a certificate your devices trust.

**a. Install mkcert on your computer**
- macOS: `brew install mkcert`
- Windows: `winget install FiloSottile.mkcert` (or `choco install mkcert`)
- Linux: your package manager, or the binary from github.com/FiloSottile/mkcert/releases

**b. Create a certificate** (use the IP that `serve.py` printed):
```bash
cd amanah-budget
mkcert -install
mkcert -cert-file cert.pem -key-file key.pem 192.168.1.23 localhost 127.0.0.1
```

**c. Make your phone trust it.** Run `mkcert -CAROOT` to find the folder that holds `rootCA.pem`.
- **iPhone:** AirDrop or email `rootCA.pem` to yourself and open it. Then Settings → *Profile Downloaded* → Install. Then Settings → General → About → **Certificate Trust Settings** → switch on full trust for the mkcert root.
- **Android:** copy `rootCA.pem` to the phone. Settings → Security → Encryption & credentials → Install a certificate → **CA certificate**. Menu names vary by brand; search Settings for "certificate".

**d. Start the HTTPS server**
```bash
python serve.py --https --port 8443
```
Open `https://192.168.1.23:8443` on your phone. You shouldn't see a security warning.

**e. Install it**
- **iPhone (Safari):** Share button → **Add to Home Screen**.
- **Android (Chrome):** ⋮ menu → **Install app** (or *Add to Home screen*).

Once it's installed, open it once while connected so it can cache everything. After that it works with the computer off, in flight mode, anywhere. Settings shows a ✓ when your browser has marked the storage as persistent.

> Keep the `rootCA-key.pem` file in mkcert's CAROOT folder private. Never share that key file.

## 5. Back up regularly

Browsers can delete stored data if you clear site data, uninstall the app, or (on iPhone) leave a *non-installed* site unused for a long time. Installed home-screen apps are protected. Still, use **Settings → Export full backup** every month or so, and keep the file somewhere safe (cloud drive, email to yourself).

## 6. Updating the app

If you change any file, bump `CACHE` at the top of `sw.js` (e.g. `qist-v3.5.1`). Then open the app twice on each device: once to download the new version, and once to use it.

---

## Unlocking and backup

- **Try it first.** Anyone can open Qist and start filling in a budget. Once they've saved their first entry (planned income, a transaction, a bill and so on) it asks them to sign up to carry on, and keeps what they entered. *Log in* is on Home and in Settings from the start.
- **Sign up** with one tap and your Face ID, fingerprint or device PIN. That makes a *passkey*, and turns on the encrypted backup. Qist locks when you close it or leave it for 5 minutes, and unlocks offline.
- **Recovery code.** You're shown a 25-character code once at setup, and it's always in Settings. It is the sync code: it encrypts the backup, and also joins other devices.
- **New device, same Apple, Google or password manager account:** tap *Log in*, then *Use my passkey*. The passkey opens the backup by itself.
- **Different kind of phone, or lost passkey:** use the recovery code. Without the passkey and the code, nobody can open the backup.
- **Emailed code (fallback).** It gets you past the lock, but can't open a backup on a new device, because the server can't read it. Add the email under *Settings → Your account*.
- **Existing budgets are kept.** The first account set up on a device takes over the budget already saved there. Another account on the same device gets its own.
- **What the lock protects:** it controls who can open the app. It doesn't encrypt what's saved on the device itself, so keep a screen lock on your phone.

Passkeys that open the backup need iOS 18.4, a recent Android with Chrome, macOS 15 or an updated Windows 11. On anything older the lock may still work, with the recovery code for restoring. Passkeys belong to the app's web address, so moving it to a new domain means everyone sets up again.

How it works: the passkey's PRF secret locks a copy of the recovery code, which is stored with the account. The server holds public keys and that locked copy, and can't open either the copy or the backup. Setup on the server side is in **[worker/README.md](worker/README.md)**.

---

## 7. Sync between devices & notifications (optional)

Your budget can sync, end-to-end encrypted, between your phones (and your spouse's), and the app can send bill and Zakat reminders as notifications. You need your own free Cloudflare sync server: follow **[worker/README.md](worker/README.md)**, which takes about 10 minutes and works from a phone.

Then, in the app:
1. On the phone that has your budget: **Settings → Sync & notifications** (already on if you set up a passkey). Paste your server address and tap **Start syncing from this device**. You'll get a **recovery code**: save it in your password manager.
2. On each other device: install the app, paste the same address, tap **Join with a recovery code** and enter the code.
3. Turn on **Notifications on this device**. On iPhone this only works in the app opened from its Home Screen icon, on iOS 16.4 or later.

How it works:
- Every record is encrypted on your phone with a key made from your sync code. The server stores only unreadable data.
- Sync runs when you open the app, every minute while it's open, and a few seconds after each change. Offline changes sync when you're back online.
- If two phones change the same item, the most recent change wins. New items from both phones are always kept.
- The reminder text (e.g. "Rent · $2,100 due tomorrow") is stored on your server so it can be sent on time. Turn off *Show names & amounts* to send generic reminders instead.
- If you lose the sync code, the synced copy can't be recovered. Each device still keeps its own full copy, and your backups still work.

---

## Quick tour

**Renamed in 3.0:** Amanah Budget is now Qist Budget. Your data, backups, sync code and sync server all carry over, so the repository, the `amanah-sync` server name and the storage names stay as they were. Old backup files still restore. An icon already on your home screen may keep the old name; don't delete it just to refresh the name without making a backup first, because on iPhone removing the app removes its data.

**Home & Qist assistant (new in 2.0):** The Home tab greets you, shows the date in both calendars, and works out what's **safe to spend today**. A bar compares how much you've spent with how much of the pay period has gone, and the share flow shows your income dividing into the shares you planned, filling as you spend or set money aside. **Your priorities** keeps every main feature on Home: debt, house, Umrah & Hajj, groceries, emergency fund, Zakat and bills. They can't be closed. Tap *Arrange* and Qist asks what matters most, then puts them in that order on Home and in Goals. Below that are insights picked for you, which leave by themselves once they no longer apply. Tap **✦** anywhere to chat with **Qist**, which works fully offline. For example:
- *"spent $42 at Coles"* or *"$6 coffee yesterday"* logs spending.
- *"got paid 2800"* logs income.
- *"how much on fuel this month?"* or *"left in groceries?"* answers from your budget.
- *"can I afford $120 shoes?"* checks the category, and offers to move money in if it's short.
- *"move $50 from clothing to eating out"* rebalances your plan.
- *"remind me to pay rego $850 on 15 Jan"* sets a reminder.
- *"set my priorities"* rearranges your features, and *"I want to be debt free"* sets up a debt snowball.
- *"when is Zakat due?"*, *"upcoming bills"*, *"how am I doing?"*, *"net worth"* and *"debt-free date"* give quick overviews.

**Streaks & badges:** Check in daily, either by logging a transaction or tapping *All logged*, to build a streak. You earn badges for milestones like your first zero-based budget, a $1,000 emergency fund, or paying your Zakat in full.

**Reminders:** *Settings → Reminders* has a daily check-in, a weekly review, a "plan next budget" nudge and an optional Jumu'ah Sadaqah reminder. These arrive as notifications when sync is on, or you can add them to your Calendar.

**Budget:** Pick Monthly, Fortnightly or Weekly. Type a *Planned* amount for each category, and the **Left to Budget** banner updates live. When it reaches $0.00, every dollar has a job. **Copy previous** brings forward last period's plan. Tap a category name to rename it, move it, delete it, or turn on:
- **Sinking fund / rollover:** unspent money carries into the next period. Set a *starting balance* for money you'd already saved before using the app.
- **Zakatable asset:** counts the fund's balance in your Zakat calculation.

**Transactions:** Use **+** to add one, and *Split across categories* to divide one receipt (e.g. Groceries + Household). Search and filter by text, category, type and dates. **Import CSV** reads statements from CommBank, NAB, ANZ and Westpac (or any bank, if you map the columns yourself). It recognises re-imported rows and skips them, flags *possible* duplicates of things you entered by hand, and remembers merchant → category rules.

**Zakat:**
1. Enter today's gold or silver price per gram, or type the Nisab directly, and choose the basis.
2. Tag zakatable funds, and add assets and liabilities (cash, gold, halal shares; short-term debts to deduct).
3. Set the date your wealth first reached the Nisab. The app counts down 354 days and shows Gregorian and Hijri dates.
4. **Fund Zakat** plans annual Zakat ÷ 12, 26 or 52 into your Zakat Sinking Fund for the current period.
5. **Record Zakat paid** logs each payment and can also post it to your budget. When your Hawl completes, **lock** the due amount so the payments you make don't shrink the figure. Then start the next Hawl.

Sadaqah is logged separately from Zakat.

**Goals:** Set a target and date (e.g. a $60,000 house deposit) and link the goal to a sinking fund. The goal shows the amount needed per month, fortnight and week. The "If I save $X per month" calculator shows when you'd reach it.

**Umrah & Hajj (Goals tab):** Tap *Plan Umrah* or *Plan Hajj*, then enter who is going, when, and a package price. Qist fills in the other usual costs as estimates for you to edit, and creates a sinking fund to save in.
- **Plan it this month** puts the amount you need into your budget. The amount follows your pay cycle.
- **Pay** on any cost records a deposit or payment as a normal transaction from the fund. Paid money still counts towards the trip.
- Hajj dates come from the Umm al-Qura calendar and can move by a day.

**Bills & recurring (new in 1.1):** Open *Budget → Coming up → Bills & recurring* or *Transactions → ↻ Recurring*. Add rent, salary, phone, insurance and subscriptions:
- **Auto** items are added to your transactions on their due date, the next time you open the app.
- **Bill** items show in *Coming up* until you tap **Mark paid**. You can change the amount for bills that vary, like electricity.
- **↻ From bills** fills this period's plan from your recurring items.
- **📅 Add to Calendar** exports your bills and your Zakat due date with alerts. Your phone reminds you even when the app is closed and you're offline.

**Debt payoff (Goals tab):** Add each debt with its minimum payment and interest rate (0 for interest-free). Choose *Snowball* (smallest balance first) or *Avalanche* (highest rate first) and enter any extra you can pay. The planner shows your debt-free date, the payoff order and the interest saved.

**Encrypted backup:** *Settings → 🔒 Encrypted backup*. Your data is locked with your passphrase (AES-256) before it leaves the phone. Then save it to iCloud Drive or Google Drive from the share sheet. To restore, use *Restore from backup* and enter the passphrase. A forgotten passphrase can't be recovered.

**Reports:** Spending by category, planned vs actual by group, Zakat paid vs remaining, and net worth, savings and zakatable wealth over time. The app saves one snapshot per day.

*The Zakat module does the arithmetic: 2.5% of net zakatable wealth held above the Nisab for one lunar year. Scholars differ on how to treat superannuation, shares, debts and jewellery. Check with a scholar or your local Zakat organisation for your own situation.*
