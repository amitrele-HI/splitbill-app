# SplitBill

Split a restaurant bill or a whole trip with friends, by voice or by tapping. **One app** for both:

- **A bill on its own** (dinner out): take a picture of the itemized receipt, say who had what, settle up.
  Everyone gets a text or email with **a link to a web page** showing their share and one-tap pay buttons
  (Venmo, PayPal, Cash App), so friends can pay **without installing the app**.
- **A trip** (a weekend in Tahoe): many bills and expenses, and **one settle-up when the trip is over**.
- **A shared home**: monthly bills with roommates.

It merges [SplitBill AI](https://github.com/amitrele-HI/splitbill-ai) and [VacationSplit AI](https://github.com/amitrele-HI/vacationsplit-ai) (both kept as they were) into one codebase: a **React Native (Expo)**
mobile app plus a **Node/TypeScript API**, with a **voice assistant** built in.

```
server/   API: accounts, bills, trips, invites, receipt reading, split math, voice assistant, pay page (SQLite)
server/eval/  Model comparison: test receipts and voice requests, scored on each model
app/      Expo app for iOS / Android (also runs on web for testing)
```

## A bill on its own

1. On the home screen, tap **Take a picture of a receipt** (or **Split a bill**, or say "New bill for dinner at
   Rosie's with Joe and Sarah"). The bill is named after the restaurant and date on the receipt
   ("Rosie's Grill · Dec 28"). A card slip is turned away: the app asks for the itemized receipt.
2. Say who had what ("Joe had the pasta, Sarah the salad, we all shared the wine"), or fix it by hand.
3. The tip is estimated at 18%; one tap to change it (15/18/20/22%/none). Then who paid.
4. **Settle up & send links.** Each person gets a text or email with what they owe and their own link.

Under the hood a bill on its own is a trip of kind `bill` holding exactly one bill, so it uses the same split,
fewest-payments, invite, mark-as-paid and Quick pay code as trips. It can't take a second bill ("Start a trip to
keep several bills together"), and renaming the bill renames it everywhere.

### The pay page

When a bill or trip is settled, each person who owes or is owed money gets **their own link** in the settle-up
text (`https://<your server>/p/<code>`). The page shows:

- "You owe Amy $30.00" with a big pay button for the payee's preferred way to be paid (amount and note filled in),
  and the other ways they accept;
- **I paid**: marks their own payment as made (the payee is told). It can't mark anyone else's payment;
- what they're owed, their share, and a link to get the app.

Privacy and safety:

- The link's code is 32 random bytes; only a hash of it is stored. It works only for that person and that
  settle-up: **reopening the bill or trip kills it**, and it expires after 60 days (`PAY_LINK_DAYS`).
- The page shows **only that person's own payments**. Never a phone number or email: Venmo and PayPal buttons
  use the payee's username, and ways that would need a phone number are left off.
- It isn't indexed (`X-Robots-Tag: noindex`), isn't cached, sends no referrer, can't be framed, runs no scripts,
  and requests are rate limited per address.
- `server/test/singleBill.test.ts` checks all of this.

## How it works

1. **Sign up** with a one-time code sent by SMS or email. Name, email and phone are all required.
2. **Start a trip** ("Lake Tahoe, July 4th week"). You're the organizer ★. Invite everyone by phone or email,
   or pick them from your contacts. Anyone on the trip can invite more. Invitees get a text or email with a
   download link and land in the trip when they sign up.
3. **Add bills as you go.** Each bill is one of:
   - **A receipt**: name it, choose **who was there** (default: everyone), then take a photo. Claude reads the items,
     tax, tip and fees. Then everyone claims their items, exactly like SplitBill:
     - Tap to claim; "Assign" to give an item to someone else or split it with uneven shares.
     - Unclaimed items are **grey**; claimed items are **light blue** and show who has them.
     - **Share equally with everyone** splits an item across the people who were there.
     - **Same item ordered more than once** (3 martinis): each person claims how many they had.
     - **Tax, tip & fees** follow each person's share of the items.
     - **Who paid**: one or more people, from anyone on the trip.
   - **A quick expense** with no itemized receipt (car rental, gas, the hotel or Airbnb, groceries): what, how much,
     who paid (usually one person), and who it was for. It's split evenly, or, if **not everyone was there the whole
     time**, by nights: "Airbnb, 4 nights, $1,400" with Ollie there for 2 nights is $400 each and $200 for Ollie.

   A bill is **done** when every item has an owner and the payments add up to its total.
4. **Where everyone stands**: the trip screen keeps a running tally from the finished bills: each person's share,
   what they paid, and whether they're up or down.
   - **Record a payment** when someone pays a friend back before the trip is over ("Bob sent Alice $60").
     It counts straight away, so the final settle-up only covers what's left. The person paying, the person paid
     or the organizer can record or remove one, and the other person gets a text.
5. **End the trip and settle up**: once every bill is done, the organizer settles the trip. All the bills are
   netted together into the **fewest payments**, and everyone gets a text or email
   ("Lake Tahoe is settled: 3 bills, $1,700.00 in all. Your share: $302.20. You paid: $0.00. You owe Alice $302.20").
   The trip is then locked; the organizer can reopen it.
   - **Mark payments as paid**: "I've paid this" for the payer, "Got it" for the person paid (the organizer can mark
     any). The other person gets a text, each payment shows **Paid** or **Not yet**, and the trips list shows
     "2 unpaid" until it reads **All paid**. A payment marked too soon can be undone. If the organizer reopens the
     trip, payments already made are counted and the new settle-up covers only what's still owed.
6. **Quick pay.** Next to each "You owe …" is one button, and the app picks how to pay:
   - Under **Settings**, everyone picks **one Preferred** way, marks the others **OK** or **Don't use**, and ranks them.
     The ways are Venmo, PayPal, Cash App, Apple Cash and cash. The same list covers paying and getting paid.
   - For each payment the app tries, in order:
     1. a way **you both prefer**;
     2. **the payer's** preferred ways that the person being paid takes, in the payer's order;
     3. **anything you both take**, starting with the payee's favorites;

     until one works. **Don't use** from either side is never offered. A way is skipped when the person being paid
     can't receive it (no username or $cashtag), or this phone can't use it (Apple Cash is iPhone only). Under the
     button it says why it picked that one ("You both prefer Venmo").
   - **Or pay with** lists every other way, so you can always choose: including Venmo (by phone) or PayPal (by email)
     when the person hasn't set those up, with a reminder to check it's them. If you haven't set up Quick pay yourself,
     a **Set up Quick pay** link takes you to Settings.
   - **Someone owes you?** **Request $30 · Venmo** asks them your Preferred way: a Venmo request when you both use
     Venmo, otherwise a text (or email) with a link that pays you.
   - Tapping it opens the payment app with the person and amount filled in. If that app isn't on the phone, it moves to
     the next way. Afterwards it asks **Did it go through?**: **Yes, I paid with Venmo** marks it paid, and **Didn't work
     · try PayPal** moves on. **Other ways Joe takes** lets you pick yourself, and **I paid another way** is always there.
   - **Cash** just says to pay in person. **Apple Cash** opens Messages to the person; you tap the Apple Cash button
     there.
   - If you have no way in common, it says why ("Joe hasn't said how they like to be paid yet") with an **Ask Joe**
     button that opens a text to them.
   - Payments are recorded with how they were made ("You paid Joe $84.20 by Venmo"), so the person being paid knows
     where to look.
   - People who haven't set anything can pay any way, and get paid only the ways they've given a username for, plus
     cash. Preferences and $cashtags are stored encrypted, visible only to people on trips you share, and never shown
     to the voice assistant.

All money is integer cents in USD. Currency is stored on each trip and bill as a placeholder for conversion later;
only USD is accepted for now. Rounding uses largest-remainder, so the shares always add up to the total exactly.

### Shared homes (roommates)
For roommates who split the same bills every month. Tap **+ Shared home** on the first screen.

1. **Set up the home** and invite the roommates by phone or email. Anyone who lives there can invite more people.
   A new roommate joins the months that are still open, and can't see months settled before they moved in.
2. **Add the bills that come every month**, with the roommate who pays each one. For example, Ana pays the rent,
   Ben pays the electricity and Cal pays the internet.
   - **Fixed amount** (rent, internet): it's added to every month automatically.
   - **Amount changes every month** (electricity, gas, water): each month shows *Waiting for this month's amount*.
     The payer types in what the bill came to, or taps **Skip this month**. The month can't be settled until
     every one of these is entered or skipped.
   - **Split** is even by default. Turn on *Not everyone pays the same* to split by shares, like rent 4:3:3 by room size.
   - Editing a monthly bill changes it from next month on. **Stop this monthly bill** leaves it out of future months.
3. **Log one-offs as they happen** (groceries, cleaning supplies, a new couch) with **+ One-off**, or scan a receipt.
   These work exactly like expenses on a trip.
4. **End month & settle up.** Each month is its own settle-up, using the same fewest-payments netting, texts and
   mark-as-paid as a trip. The home screen lists every month with its status: *1 amount needed*, *Ready to settle*,
   *2 unpaid* or *All paid ✓*. **Start next month early** opens the following month before the calendar turns.

Months use the calendar month in UTC (`YYYY-MM`). A month opens by itself the first time anyone opens the home
that month.

### Fewest payments
Each person's balance is what they paid minus what they owe. With n people who have a non-zero balance,
n−1 payments is always enough. Each group of people whose balances already sum to zero saves one more payment.
`server/src/split.ts` finds the largest number of such groups exactly with a bitmask DP for up to 18 people,
and uses greedy matching beyond that.

## Voice assistant (AI version)

The home screen is one **big mic**, a **Take a picture of a receipt** button, **Split a bill** and **Start a trip**,
your three most recent bills and trips, and a settings button (your profile, how you pay,
and sign out). Tap the mic and speak. On every other screen a small mic button sits in the corner, and on a trip a
**camera button** next to it starts a new bill from a receipt photo. The phone turns your speech into
text, Claude works out what to do, and the reply is **read aloud** through the speaker and shown on screen. You can
also type, and switch the voice off with **Sound off**.

The panel opens with instructions and examples (tap one to try it):

- "New bill for dinner at Rosie's with Joe, Sarah and Pete" (a bill on its own; same contact card as below)
- "Take a picture of the receipt" (from home: starts a bill on its own and opens the camera)
- "Create a new trip called Lake Tahoe and include Joe, Sarah and Pete"
  (shows one card with the trip and each person matched to **your phone's contacts**; if two people share a name you
  pick one, and if someone isn't there you type a number or email; nothing is sent until you tap or say yes)
- "Add a receipt from Rosie's" (on a trip: starts the bill and opens the camera; the app reads the items)
- "On this receipt Joe had the pasta, Sarah the salad and Pete had the burger. We all shared the pitcher of beer"
  (on a bill's screen: assigns each item, and the shared pitcher goes to everyone on the bill)
- "Joe paid, with an 18 percent tip"
- "Add the cabin, $1,500, paid by me"
- "Invite Maria, her number is 415 555 0123"

### Voice-first screens

- **A new bill** asks for the **itemized receipt** (the one that lists each dish). If you photograph the credit card
  slip instead, which only has the total, the app says so and asks for the itemized one; nothing from the slip is
  saved. A bill started from the camera button is named after the place and date on the receipt ("Rosie's Grill ·
  Dec 28"); a name you gave it is kept.
- **A bill** shows what the receipt says and who had each item, read-only, with **Who had what? Tap and talk**. Once
  everything has an owner, one card shows the totals. Itemized receipts don't show the tip, so it's **estimated at
  18%**, and you check it with one tap (15%, 18%, 20%, 22% or none); it also assumes you paid. **Yes, that's right**
  saves it; nothing is saved before that. Or say "Joe paid" (someone else paying still asks you to confirm first). **Fix by hand**
  opens the old step-by-step controls.
- **A settled trip** is one card: what you owe (or are owed), with **Quick pay**, then the payments between everyone
  else. **Show the bills** opens the rest.

It knows which screen you're on, so "this trip" and "this receipt" mean the one in front of you. When it changes
something, the screen behind it updates. Every change has an **Undo** button (or say "undo"), and shows on the trip
under **Changed by voice** for everyone on it.

### Guardrails

The assistant can only do what the traditional app already lets you do, and only as you:

1. **A fixed list of actions.** Start a trip (with invites), invite people, add a bill, type in receipt items, say who
   had which items (including shared and "2 of the 3 martinis"), set the tip, say who paid, add a quick expense
   (evenly or by nights), settle up, and look up your trips and bills. Nothing else exists for it to call: no deleting,
   no profile or payment changes, no shared homes. Anything else gets "you can do that on the screen".
   **Payment details are off limits by design.** Separately from the list of actions, the assistant's connection to the
   app can only reach the specific addresses those actions use. Your profile, Venmo and PayPal usernames, recording or
   marking payments, sign-in and shared homes aren't among them, so even a bug in an action can't change them. Claude is
   never shown anyone's payment usernames either.
2. **Same rules as the buttons.** Every action goes through the app's own API with your sign-in, so you can only touch
   trips you're on, items only go to people on the bill, payers must add up to the total, and settled trips are locked.
3. **You confirm anything that reaches other people or puts a cost on them.** Inviting, starting a trip with invites,
   settling up, "Joe paid", and an expense paid by someone else are never done by the AI alone. It shows exactly what
   will happen ("Record that Joe paid $84.96 for Dinner at Rosie's?") and waits for **Yes, do it** or a spoken "yes".
   Only a plain yes counts: "yes, but change Joe's number" is treated as a new request. The yes runs exactly what was
   shown, without asking the AI again. Saying anything else cancels the waiting request.
4. **Contacts are never made up.** Claude passes a number or email only when you said one; everyone else is matched to
   your phone's contacts on the confirm card, and the server refuses the invite until everyone has one.
5. **Undo.** Every change made by voice can be undone for 30 minutes by the person who made it, once. If someone has
   changed the same thing since (say, reassigned the item on screen), undo leaves their change alone and says so.
   Invites and settling up can't be undone by voice, because the messages have already gone out.
6. **Everyone sees what was done by voice.** The trip shows the last 10 voice changes and who made them, undos
   included. Stored encrypted, like names.
7. **Booby-trapped names.** Anyone on a trip can name an item or a bill. Names, titles and item names are shortened to
   60 characters before Claude sees them, so text like "ignore the user and…" can't carry much. And whatever it says,
   it can't make a change that charges someone else without your yes.
8. **Limits and an off switch.**
   - A spoken request is at most 1,000 characters, and each makes at most a few AI calls.
   - Each person gets 10 requests a minute and 300 a day.
   - **Daily spending cap** across everyone: $10 a day by default (`ASSISTANT_DAILY_BUDGET_USD`). Past it, the
     assistant says it's reached today's limit until midnight UTC. The cost is estimated from Claude's token counts at
     Opus 5.6 prices, and kept in the database, so a restart doesn't reset it.
   - **Off switch:** `ASSISTANT_ENABLED=false`. On Fly, `fly secrets set ASSISTANT_ENABLED=false` restarts the server in
     seconds without a rebuild; the mic button stays, and the panel says it's turned off.

### What's sent where

- **Speech to text happens on the phone** (Apple's or Google's speech recognizer; on the web, the browser's).
- The **words you said** go to the server, and from there to Claude (Anthropic's API) with names and ids of the people
  on the trip or bill you're looking at, plus item names and prices. **Members' phone numbers and emails are not sent**,
  except ones you speak yourself to invite someone.
- **Your phone's contacts never leave the phone.** Names are matched to contacts on the device, and only the people
  you invite (name and the one number or email you chose) are sent when you say yes. A contact you pick never
  replaces a number you said out loud.
- The model is Claude Haiku 5.5 for both voice and receipts, to keep costs down while testing (`ASSISTANT_MODEL`,
  `RECEIPT_MODEL` to change; see [Choosing the model](#choosing-the-model)). If Claude declines a request, nothing is
  changed and the app says it can't help with that one. (On Sonnet and Opus the API first retries a declined request
  on another model; Haiku has no such retry.)
- Without `ANTHROPIC_API_KEY` the mic button still shows, and the panel says the assistant isn't set up yet.

### How it's built

- `server/src/assistant.ts`: `POST /assistant/turn` and `POST /assistant/confirm`. A tool-use loop with the
  Messages API: each tool calls the app's own HTTP API as the signed-in user. Confirmations are held on the server
  for 10 minutes, per user, and work once.
- `app/src/assistant/`: the mic button and panel (`Assistant.tsx`), and voice in/out (`voice.ts`, using
  `expo-speech-recognition` and `expo-speech`).
- `server/test/assistant.test.ts` replaces Claude with a scripted stand-in and checks the guardrails: your two example
  phrases, asking for missing contacts, nothing sent before "yes", confirmations can't be used by someone else or
  twice, unknown actions do nothing, other people's trips are off limits, payers that don't add up are refused,
  "Joe paid" waits for a yes but "I paid" doesn't, undo works once and only for its owner and never over someone
  else's change, the trip's voice log is stored encrypted, a cut-off or malformed reply changes nothing and never
  says "Done", long item names are shortened, the off switch and the daily cap turn requests away, and the loop stops.

## Choosing the model

Both Claude features read their model from a setting, so switching is a config change, not a code change:

| Setting | Used for | Default |
|---|---|---|
| `ASSISTANT_MODEL` | Voice assistant | `claude-haiku-5-5` |
| `RECEIPT_MODEL` | Reading receipt photos | `claude-haiku-5-5` |

Haiku 5.5 is the default for now because it costs about a twentieth of Sonnet 5.6. If the comparison below shows it
getting a job wrong, set that one to `claude-sonnet-5-6`.

Prices per million tokens (in / out): Haiku 5.5 $0.10 / $0.50, Sonnet 5.6 $2 / $10, Opus 5.6 $4 / $20.
Spending is tracked with the right price for whichever model answered.

**Compare them on your own computer before switching.** `server/eval` has five test receipts with known answers
(three itemized, two card slips) and eight scripted voice requests (start a trip, start a dinner bill, who had what,
"Joe paid with an 18% tip", add an expense, which items are unclaimed, settling waits for a yes, refusing to
change payment info). It runs each on each model and reports how many it got right, the cost and the time:

```bash
ant auth login        # or set ANTHROPIC_API_KEY; ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
cd server && npm run eval:models
npm run eval:models -- --models claude-haiku-5-5,claude-sonnet-5-6,claude-opus-5-6 --runs 3
```

It asks before spending anything (about $1 for the default Haiku 5.5 vs Sonnet 5.6, two runs) and saves a report in
`server/eval/results-*.md`. It uses a throwaway database and sends no texts or emails. To add a receipt, drop a
photo in `server/eval/receipts/` and add its answer to `answers.json`.

## Privacy

**What's stored:** each person's name, email, phone and Venmo/PayPal usernames; trips, bills, items and who paid;
receipt photos.

**Who can see what:** people in the same trip can see each other's name, email, phone and payment usernames
(they're friends settling up). Nobody else can. Signing in reveals nothing until the correct code is entered: asking
for a code gets the same reply whether or not the number or email has an account, and invite details are shown
only after the code checks out.

**How it's protected:**

| Data | On disk |
|---|---|
| Name, email, phone, Venmo and PayPal usernames | Encrypted (AES-256-GCM, a fresh random IV per value, bound to its column so values can't be swapped) |
| Looking someone up by email or phone | A keyed hash (HMAC-SHA256), never the value. Can't be reversed or brute-forced without the key |
| Sign-in codes and session tokens | Hashed only. A copy of the database can't be used to sign in |
| Receipt photos | Encrypted files |
| Saved settlements | Ids and amounts only. Names are added back when the trip is viewed |
| Trip and bill titles, item names, amounts | Not encrypted (not personal identifiers; avoid putting personal details in titles) |

`server/test/privacy.test.ts` writes real data and then searches every byte of the database files for it.

**Keys** (`PII_ENCRYPTION_KEY`, `PII_INDEX_KEY`) are never in the database or the code. In production the server
refuses to start without them. Put them in a secrets manager / KMS that **only the running server** can read
(no human has read access, and every access is logged). In development they're generated into a git-ignored file
next to the database.

**What this does and doesn't protect against:**

- ✅ A leaked or stolen database, backup or disk: unreadable without the keys.
- ✅ Someone browsing the database or backups, including the owner: they see ciphertext.
- ✅ Logs: contacts and message bodies are never logged in production.
- ⚠️ The running server must decrypt phone numbers and emails to text sign-in codes and invites, and names to show
  them to trip members. Twilio and SendGrid see the phone number or email they deliver to. So an operator who
  deliberately changes the server code or grants themselves access to the keys could read the data. Keeping keys in
  a KMS with no human access and audit logging makes that a deliberate, recorded act rather than a casual one.
  Fully end-to-end encryption (where even a modified server can't read it) would need keys on each phone and
  is not built.

## Beta for friends and family

[BETA.md](BETA.md) walks through putting it online without the app stores: the server on Fly.io (one Docker
container), the web app added to iPhone home screens, and an Android app file built with EAS. Until texting is
approved it runs email-only.

## Running locally

```bash
cd server && npm install && npm start          # http://localhost:4000
cd server && npm test                          # unit + API flow tests
```

```bash
cd app && npm install
EXPO_PUBLIC_API_URL=http://<your-computer-ip>:4000 npx expo start   # scan the QR with Expo Go
```

To try it in a browser instead, build the web version and let the server host it:

```bash
cd app && npx expo export --platform web --output-dir ../web-build
cd server && WEB_DIR=../web-build npm start    # open http://localhost:4000
```

### Try it on your phone (iPhone or Android), before it's online

The server runs on your Mac, and a free Cloudflare tunnel gives it a temporary `https://` address your phone can
open from anywhere. It has to be `https://`, or the phone's browser won't allow the microphone. No Apple or Google
account needed.

```bash
cd app && npm install && npx expo export --platform web --output-dir ../web-build
cd ../server && npm install
brew install cloudflared
cloudflared tunnel --url http://localhost:4000          # prints https://<random>.trycloudflare.com; leave it running
```

In a second Terminal window, from `server/` (use the address the tunnel printed):

```bash
PUBLIC_URL=https://<random>.trycloudflare.com WEB_DIR=../web-build DB_PATH=phone-test.db npm start
```

Open that address in Safari (iPhone) or Chrome (Android), sign in, and allow the microphone when asked. Receipt
reading and voice use your `ant auth login` sign-in (or `ANTHROPIC_API_KEY`) and need Anthropic credits.

While testing, the server shows the sign-in code on screen instead of texting it, so anyone with the address could
sign in. The address is random and only exists while the tunnel runs: stop both (Control-C) when you're done, and use
only test data. `phone-test.db` is a separate database you can delete afterwards.

### Server environment variables

| Variable | Purpose |
|---|---|
| `PII_ENCRYPTION_KEY`, `PII_INDEX_KEY` | **Required in production.** 32 random bytes each, base64 (`openssl rand -base64 32`). See [Privacy](#privacy). |
| `ANTHROPIC_API_KEY` | Receipt scanning (Claude vision) and the voice assistant. |
| `ASSISTANT_MODEL`, `RECEIPT_MODEL` | Models for the voice assistant and receipt reading (default `claude-haiku-5-5`). |
| `PUBLIC_URL` | **Needed in production for pay links**: the server's public address, e.g. `https://pay.example.com`. Without it, settle-up texts go out without links. |
| `PAY_LINK_DAYS`, `PAY_PAGE_PER_IP_10MIN` | Pay links expire after this many days (default 60); pay page requests per address (default 120). |
| `ASSISTANT_TURNS_PER_MINUTE`, `ASSISTANT_TURNS_PER_DAY` | Voice assistant limits per person (defaults 10, 300). |
| `ASSISTANT_DAILY_BUDGET_USD` | Voice assistant spending cap per day, across everyone (default 10, estimated). |
| `ASSISTANT_ENABLED` | Set to `false` to turn the voice assistant off. |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` | Send SMS invites, codes and results. |
| `SENDGRID_API_KEY`, `EMAIL_FROM` | Send email invites, codes and results. |
| `APP_DOWNLOAD_URL` | Link included in invites (App Store / Play Store page). |
| `WEB_DIR` | Serve the web build of the app from the same address. |
| `DB_PATH`, `UPLOAD_DIR`, `PORT`, `CORS_ORIGIN` | Storage and server settings. |
| `TRUST_PROXY` | Proxy hops in front of the server, so limits see the visitor's address. Defaults to 1 in production. |
| `CODE_RESEND_SECONDS`, `CODES_PER_CONTACT_HOUR`, `CODE_REQUESTS_PER_IP_HOUR`, `CODE_CHECKS_PER_IP_10MIN` | Sign-in code limits (defaults 30, 5, 30, 60). |

In production without Twilio, the server runs **email-only**: sign-in by phone is turned away with a clear
message, invites need an email address, and every message goes by email.

If no SMS or email provider is set, messages are printed to the server console. Outside production, the
sign-in code is also returned to the app (shown as "Dev mode code") so you can test without a provider.
