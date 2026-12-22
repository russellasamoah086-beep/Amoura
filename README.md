# Amoura

A chat and interaction hub that runs in the browser and installs like an app.

## Run it on your computer
1. Install Node.js 20 or newer (nodejs.org).
2. In this folder run: `npm install` (once), then `npm start`
3. Open http://localhost:3000

To try it alone, use a normal window for one account and a private window for another.

## Settings
Set these as environment variables (on Railway: your service, then Variables).

| Name | What it does |
|---|---|
| `DATA_DIR` | Where accounts and uploads are saved. On a host, point it at a volume, e.g. `/data` |
| `APP_URL` | Your site's address, e.g. `https://amoura-app-2wha.onrender.com`. Needed for reset emails |
| `EMAIL_USER`, `EMAIL_PASS` | Gmail sender address and 16-character Google App Password |
| `ADMIN_USERS` | Usernames allowed to see the Admin tab, e.g. `yourname` |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD` | Send password-reset emails through Gmail |
| `TURN_KEY_ID`, `TURN_API_TOKEN` | Cloudflare relay so calls work on strict networks |
| `PORT` | Default 3000 (hosts usually set it for you) |

### Admin
1. Create your own account on the site first.
2. Then set `ADMIN_USERS` to your username and restart.
3. An **Admin** tab appears. It lists reports (with a copy of any reported message), lets you
   dismiss them, suspend or delete people, and search users. Suspended people are signed out at once.
Names like "admin" and "support" cannot be registered.

### Password reset with Gmail
1. Use a Gmail account for Amoura (a separate one is best).
2. Turn on 2-Step Verification: myaccount.google.com, Security.
3. In the same Security area, search for "App passwords" and create one called Amoura.
   Google shows 16 letters. Spaces do not matter.
4. Set `EMAIL_USER` (the Gmail address), `EMAIL_PASS` (the 16-character Google App Password), and `APP_URL` (your deployed site URL).
5. People add a recovery email under My profile, then use "Forgot your password?" on the sign-in page.
Links work once and expire after an hour. Gmail limits sending to about 500 emails a day.
Any other mail service works with `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`.

### Calls on strict networks (Cloudflare relay)
1. Create a free Cloudflare account, open **Realtime**, then **TURN Server**, and create a key.
2. Copy the Key ID and its API token into `TURN_KEY_ID` and `TURN_API_TOKEN`.
3. Restart. The server now hands every call short-lived relay logins automatically.
Cloudflare includes 1,000 GB of relay traffic a month free, then charges per GB.
Without these settings, calls still work on most home networks using free STUN servers.
Another relay can be used with `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL`.

## Going live (Railway)
1. Put this folder on GitHub (private repository, do not upload `data` or `node_modules`).
2. Railway: New Project, Deploy from GitHub repo, pick it.
3. Add a **volume** mounted at `/data`, and set `DATA_DIR=/data`.
4. Set the other settings above, then Settings, Networking, **Generate Domain**, and put that
   address in `APP_URL`.
5. Run one copy of the server only.

## Install it as an app
Amoura is a web app that can be installed:
- **Android (Chrome):** menu, "Install app". Or My profile, "Install Amoura".
- **iPhone/iPad (Safari):** Share, "Add to Home Screen".
- **Windows/Mac (Chrome or Edge):** the install icon in the address bar.
It then opens full screen with its own icon. It needs the HTTPS address from your host.
Not included: store apps (Google Play, App Store) and notifications while the app is closed.

## Things to know before opening it to the public
- Data is one JSON file plus files on disk: back up `DATA_DIR`. Move to a real database as you grow.
- Messages are not end-to-end encrypted; the server owner could read them. Say so in your privacy policy.
- Reports keep the usernames and a copy of one reported message, even after an account is deleted.
- Deleting an account removes the person, their pictures, moments and every message in their chats.
- You still need a privacy policy, terms, and real age checks (the 18+ box is only a promise).
- Add rate limits behind your host's proxy if you expect many visitors.

## Files
- `server.js` back end, `lib/store.js` saving data, `lib/mail.js` email
- `public/app.js` screens, `public/calls.js` calls, `public/styles.css` look
- `public/sw.js`, `public/manifest.webmanifest`, `public/icons/` the installable app parts
