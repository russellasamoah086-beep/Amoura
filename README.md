# Amoura

A chat and interaction hub that runs in the browser and installs like an app.

## Keeping the site always on (Render)

Render's free web service sleeps after 15 minutes without visitors, and everything saved on it (accounts, messages, pictures) is erased each time it sleeps, restarts or redeploys. To stop both, in the Render dashboard open the Amoura service and:

1. Change the instance type to **Starter** (paid, about $7 a month). Paid services do not sleep.
2. Under **Disks**, add a disk with mount path `/var/data` and size 1 GB (about $0.25 a month).
3. Under **Environment**, add `DATA_DIR` = `/var/data`, then save and redeploy.

Do all three together. Without the disk and `DATA_DIR`, data is still erased on every deploy. Anything saved before the change does not move across.

## Run it on your computer
1. Install Node.js 20 or newer (nodejs.org).
2. In this folder run: `npm install` (once), then `npm start`
3. Open http://localhost:3000

To try it alone, use a normal window for one account and a private window for another.

## Settings
Set these as environment variables in your Render service's Environment settings.

| Name | What it does |
|---|---|
| `DATA_DIR` | Where accounts and uploads are saved. On a host, point it at a volume, e.g. `/data` |
| `APP_URL` | Your site's address, e.g. `https://amoura-app-2wha.onrender.com`. Needed for reset links |
| `EMAIL_USER`, `EMAIL_PASS` | Gmail sender address and 16-character Google App Password (without spaces) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Optional Web Push configuration for notifications while the app is closed |
| `ADMIN_USERS` | Usernames allowed to see the Admin tab, e.g. `yourname` |
| `TURN_KEY_ID`, `TURN_API_TOKEN` | Cloudflare relay so calls work on strict networks |
| `PORT` | Default 3000 (hosts usually set it for you) |

### Admin
1. Create your own account on the site first.
2. Then set `ADMIN_USERS` to your username and restart.
3. An **Admin** tab appears. It lists reports (with a copy of any reported message), lets you
   dismiss them, suspend or delete people, and search users. Suspended people are signed out at once.
Names like "admin" and "support" cannot be registered.

### Password reset with Gmail
**On Render's free plan, use the relay.** Free services cannot reach Gmail's mail ports
(25, 465, 587), so `EMAIL_USER` and `EMAIL_PASS` alone never deliver there. Follow the steps
at the top of `gmail-relay.gs`, then set `MAIL_WEBHOOK_URL` and `MAIL_WEBHOOK_SECRET`.
Admins can check it with **Send me a test email** on the Admin page.

On a paid plan or another host, the App Password way works:
1. Use a Gmail account for Amoura (a separate one is best).
2. Turn on 2-Step Verification: myaccount.google.com, Security.
3. In the same Security area, search for "App passwords" and create one called Amoura.
   Google shows 16 letters. Spaces do not matter.
4. Set `EMAIL_USER` (the Gmail address), `EMAIL_PASS` (the 16-character Google App Password without spaces), and `APP_URL` (your deployed site URL). Amoura sends through `smtp.gmail.com` on port 587.
5. New accounts save their unique recovery email at signup. Existing accounts without one can enter it at sign-in; it is saved after the password is verified and only when the email is not already tied to another account. Users can update it under You, then Settings. On password reset, enter both the username and its saved email; codes are only sent when the two match, and the reset page confirms the address entered.
Codes work once and expire after an hour. If Gmail rejects the message, the page reports a send failure instead of claiming the code was sent. Successful deliveries are recorded in Render Logs. Gmail limits sending to about 500 emails a day.

### Priority messages and device access
1. Mark a friend important in the Mutuals list to pin their chat and prioritize their alerts.
2. For notifications while the app is closed, generate a VAPID key pair with `npx web-push generate-vapid-keys` and set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` (for example, `mailto:you@example.com`) in Render. Enable notifications under You, then Settings and install Amoura on supported devices.
3. Device lock-screen visibility depends on browser and operating-system notification settings. The notification's Reply action opens that friend's chat; web browsers do not support a portable typed reply directly from the lock screen.
4. Camera and microphone access is requested only when selected. Browser/device permission prompts control whether access is one-time or remembered; change saved access in device or browser settings. Photos and videos use the device's picker each time because websites cannot keep permanent access to a whole gallery.

### Calls on strict networks (Cloudflare relay)
1. Create a free Cloudflare account, open **Realtime**, then **TURN Server**, and create a key.
2. Copy the Key ID and its API token into `TURN_KEY_ID` and `TURN_API_TOKEN`.
3. Restart. The server now hands every call short-lived relay logins automatically.
Cloudflare includes 1,000 GB of relay traffic a month free, then charges per GB.
Without these settings, calls still work on most home networks using free STUN servers.
Another relay can be used with `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL`.

## Going live (Render)
1. Put this folder on GitHub (private repository, do not upload `data` or `node_modules`).
2. Create a Render Web Service from the repository and keep the existing `npm start` start command.
3. If using a persistent disk, mount it at `/data` and set `DATA_DIR=/data` so accounts and uploads persist across deploys.
4. Set the other settings above, then use your deployed service URL as `APP_URL`.
5. Run one copy of the server only.

## Install it as an app
Amoura is a web app that can be installed:
- **Android (Chrome):** menu, "Install app". Or You, Settings, "Install Amoura".
- **iPhone/iPad (Safari):** Share, "Add to Home Screen".
- **Windows/Mac (Chrome or Edge):** the install icon in the address bar.
It then opens full screen with its own icon. It needs the HTTPS address from your host.
After installation, Amoura offers an optional notification-permission prompt; you can also enable it later under You, Settings. Message alerts work while the site or installed app is open in the background. Push delivery after the app is fully closed needs a push service and is not included.

## Fun things
- **Stickers**: tap the sticker button in any chat or group; one tap sends. Your own pictures work too: from your phone, by pasting, or (Android, with Amoura installed) by choosing Amoura in another app's Share menu.
- **Glow streaks** (✨): counts the days in a row that two mutuals both send something.
- **This or That**: an either-or vote, from the + menu or the arrows button in a group.
- **Buzz**: shakes your mutual's screen. From the + menu.
- **Double-tap** a message to heart it, and react to a moment with one tap.

## Messages and privacy
- Reply to a specific message: swipe it to the right on a phone, or press **Reply**. Tap the quote to jump to the original.
- Moments disappear after 24 hours. New direct and group messages (including media and stickers) also disappear after 24 hours by default; uncheck **24h** before sending to keep a message.
- Friends can suggest one of the available chat backgrounds. The background changes for both people only after the other person accepts.
- **Online now** (on the Mutuals page) shows signed-in users who are not blocked; send a friend request and wait for them to accept before messaging or calling.

## Things to know before opening it to the public
- Data is one JSON file plus files on disk: back up `DATA_DIR`. Move to a real database as you grow.
- Messages are not end-to-end encrypted; the server owner could read them. Say so in your privacy policy.
- Reports keep the usernames and a copy of one reported message, even after an account is deleted.
- Deleting an account removes the person, their pictures, moments and every message in their chats.
- You still need a privacy policy, terms, and real age checks (the 18+ box is only a promise).
- Add rate limits behind your host's proxy if you expect many visitors.

## Files
- `server.js` back end, `store.js` saving data, `mail.js` password-reset email
- `app.js` screens, `calls.js` calls, `styles.css` look
- `sw.js`, `manifest.webmanifest`, and the icon PNGs are the installable app parts
