# For later

Things decided but not done yet, so they don't get forgotten.

## Put SplitBill online (Fly.io)

Full steps are in [BETA.md](BETA.md), section 2. In short, on your Mac, from the repository folder:

1. Get the accounts: Fly.io (card on file, about $3–7/month), SendGrid plus an email address at your own domain,
   and Anthropic API credits (receipts and voice).
2. `brew install flyctl`, then `fly auth login`.
3. `fly launch --copy-config --no-deploy` (pick a name, e.g. `splitbill-beta`).
4. `fly volumes create splitbill_data --size 1 --region sjc`
5. Make two encryption keys with `openssl rand -base64 32` (run it twice). **Save both in your password manager
   first.** Lost keys mean nobody can read names, emails or phone numbers again. Then
   `fly secrets set PII_ENCRYPTION_KEY="..." PII_INDEX_KEY="..."`
6. `fly secrets set SENDGRID_API_KEY="..." EMAIL_FROM="hello@yourdomain.com" ANTHROPIC_API_KEY="..." APP_DOWNLOAD_URL="https://<name>.fly.dev" PUBLIC_URL="https://<name>.fly.dev"`
   (`PUBLIC_URL` is what puts pay-page links in settle-up messages.)
7. `fly deploy`, then check `https://<name>.fly.dev/health` shows `{"ok":true}`.

Optional afterwards: your own domain (`fly certs add`, then update `APP_DOWNLOAD_URL` and `PUBLIC_URL`), the
Android app file (BETA.md section 4), and texting with Twilio (BETA.md section 6).

## Run the model comparison

Buy Anthropic credits (platform.claude.com), then in `server/`: `npm run eval:models`. If Haiku 5.5 gets receipts
or voice wrong, set that one back to Sonnet 5.6 (`RECEIPT_MODEL` / `ASSISTANT_MODEL`). See the README's
"Choosing the model".

## Decide on monetization

After testing results are in.
