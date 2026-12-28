# Running the SplitBill beta

A friends-and-family beta without the App Store or Google Play:

- **iPhone:** friends use the web app and add it to their home screen. No Apple account needed.
- **Android:** friends install an app file (APK) from a download link. No Google Play account needed.
- **Sign-in and invites go by email** until texting (Twilio) is approved. Then add the Twilio keys and texts turn on.

The server runs as one small Docker container with a disk for the database and receipt photos. These steps use
[Fly.io](https://fly.io). Render and Railway work too: they build the same `Dockerfile`; mount a disk at `/data`
and set the same secrets.

## 1. Accounts you need

| Account | What for | Cost |
|---|---|---|
| Fly.io | Runs the server. Needs a card on file. | About $3–7/month for one small machine and a 1 GB disk |
| SendGrid (or another email service) | Sign-in codes, invites, settle-up emails | Free tier |
| A domain (recommended) | A sender address emails come from, and a nicer link than `*.fly.dev` | About $10–20/year |
| Anthropic API key | Reading receipt photos and the voice assistant | Pay per use; with Haiku 5.5, well under a cent per receipt |
| Expo (expo.dev) | Builds the Android app in the cloud | Free tier |

About the email sender: SendGrid only sends from an address you verify. Sending "from" a Gmail or Yahoo address
through SendGrid usually lands in spam, because those providers reject mail sent on their behalf. Use an address at
your own domain (for example `hello@yourdomain.com`), and follow SendGrid's **Domain Authentication** steps to add
its DNS records.

## 2. Put the server online (Fly.io)

Install the Fly command-line tool (<https://fly.io/docs/flyctl/install/>), then run these from the repository folder.

Sign in:

```bash
fly auth login
```

Create the app from `fly.toml`. When asked, pick a name, such as `splitbill-beta`. The web address will be
`https://<name>.fly.dev`.

```bash
fly launch --copy-config --no-deploy
```

Create the disk for the database and receipt photos, in the same region as `primary_region` in `fly.toml`:

```bash
fly volumes create splitbill_data --size 1 --region sjc
```

Make the two encryption keys. **Save both in your password manager before going further.** If they're lost, every
name, email and phone number in the database can't be read again, by anyone.

```bash
openssl rand -base64 32
```

Run that twice, once for each key, then store them as Fly secrets. Secrets are encrypted by Fly and never go in the code:

```bash
fly secrets set PII_ENCRYPTION_KEY="<first key>" PII_INDEX_KEY="<second key>"
```

The email, receipt-reading, voice-assistant and link settings (use your app's address for both links).
`PUBLIC_URL` is what puts the **pay page** links in settle-up messages; without it they go out without links.
The Anthropic key turns on receipt reading and the voice assistant (both use Claude Haiku 5.5 by default):

```bash
fly secrets set SENDGRID_API_KEY="<key>" EMAIL_FROM="hello@yourdomain.com" ANTHROPIC_API_KEY="<key>" APP_DOWNLOAD_URL="https://<name>.fly.dev" PUBLIC_URL="https://<name>.fly.dev"
```

The voice assistant spends at most about $10 a day across everyone. To change that, or to switch the assistant off
quickly if something goes wrong (it restarts the server in a few seconds, no rebuild):

```bash
fly secrets set ASSISTANT_DAILY_BUDGET_USD="20"
```

```bash
fly secrets set ASSISTANT_ENABLED="false"
```

Deploy:

```bash
fly deploy
```

Check it's up: `https://<name>.fly.dev/health` should show `{"ok":true}`, and `https://<name>.fly.dev` shows the
sign-in screen. Sign in with your email to make your own account first.

Optional: use your own domain with `fly certs add app.yourdomain.com`, then add the DNS record Fly shows you.
Update `APP_DOWNLOAD_URL` and `PUBLIC_URL` to match (pay links already sent keep the old address, which still works).

## 3. iPhone friends: add the web app to the home screen

1. Open `https://<name>.fly.dev` in **Safari** (not Chrome; only Safari can add it to the home screen on iPhone).
2. Tap **Share** (the square with an arrow), then **Add to Home Screen**, then **Add**.
3. Open SplitBill from the new icon. It opens full screen, like an app.

What's different from the native app: no contacts picker (type the name and email instead). Receipt photos work:
Safari offers to take a photo or pick one.

Android friends can use the web app too: Chrome offers **Install app** from its menu.

## 4. Android friends: build the app file

Put the server address in `app/eas.json`: replace both `https://REPLACE-WITH-YOUR-SERVER-ADDRESS` with
`https://<name>.fly.dev`. (A build made without this shows "This build isn't connected to a server yet".)

Then, from the `app` folder:

```bash
npx eas-cli@latest login
```

```bash
npx eas-cli@latest init
```

```bash
npx eas-cli@latest build --platform android --profile beta
```

`init` links the project to your Expo account (it adds a project ID to `app.json`; commit that). The build runs in
Expo's cloud and takes about 10–20 minutes. When it finishes you get a link and a QR code. Send friends the link.
On their phone they:

1. Open the link and download the APK.
2. Tap it, and allow installing apps from their browser when Android asks.
3. Open SplitBill and sign in with their email.

## 5. Inviting people

While texting is off:

- People sign in with their **email**. Signing in with a phone number shows "Sign-in by text isn't turned on yet".
- Every invite needs an **email**. Inviting someone by phone alone shows "Add an email address for …". Someone who
  already has an account can be invited by phone, because their email is on file.
- Invites, settle-up results and payment notices all go by email.

## 6. Turning on texts later

Once Twilio has approved your number (US texting needs A2P 10DLC or toll-free verification, usually 1–3 weeks):

```bash
fly secrets set TWILIO_ACCOUNT_SID="<sid>" TWILIO_AUTH_TOKEN="<token>" TWILIO_FROM_NUMBER="+1..."
```

Fly restarts the server, and phone sign-in, phone invites and texts start working. Nothing needs rebuilding.

## 7. Updates

- **Server and web app:** `fly deploy`. iPhone friends get the new version the next time they open it.
- **Android app:** screens changed? Run the `eas build` command again and send the new link; installing it over the
  old one keeps them signed in. Server-only changes need no new Android build.

## 8. Backups

Fly takes daily snapshots of the disk; check how long they're kept under the volume in the Fly dashboard. The
encryption keys are not in those snapshots, so keep them in your password manager as well: a snapshot is
useless without them.

## Limits built in

- Sign-in codes: one per email or phone every 30 seconds, 5 an hour, and 30 an hour from one network address. Each
  code expires after 10 minutes or 5 wrong tries. Text costs can't run away if someone abuses the sign-in form.
- The server refuses to start without the two encryption keys.
- In production, sign-in codes never appear on screen: they only go out by email or text.

Limits can be changed with secrets if needed: `CODE_RESEND_SECONDS`, `CODES_PER_CONTACT_HOUR`,
`CODE_REQUESTS_PER_IP_HOUR`, `CODE_CHECKS_PER_IP_10MIN`.
