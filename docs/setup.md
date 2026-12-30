# Setting up RiserQuote

Turns fire-inspection PDFs into repair quotes for US fire-protection contractors. It reads each report, finds the repairs nobody quoted, prices them from the contractor's own price list, and drafts a quote for the contractor to approve and send.

- **AI reads, code prices.** Gemini lists findings and suggests price list entries. It is never sent a price. Totals are whole-cent arithmetic in `src/money.ts`.
- **A person decides every item.** Code checks that the AI's quoted words are on the page it cites, and that a quantity is really stated. Anything unproven becomes a question, not a guess.
- **The contractor approves and sends.** The app never contacts a building owner.

## Test the AI on your computer

Needs [Node 22 or later](https://nodejs.org) and a Gemini key from [Google AI Studio](https://aistudio.google.com/apikey). No database is needed.

1. Put the key in a file named `.env`, next to `.env.example`. These two lines are enough:

   ```
   DATABASE_URL=postgres://unused
   GEMINI_API_KEYS=your-key
   ```

2. In a terminal opened in this folder, run `npm ci`, then `npm run ai:check`.

If Node says no key is set, check that Windows didn't name the file `.env.txt`.

It reads the three made-up reports, compares them with prepared answers, and prints what was missed and what a report would cost on a paid key. It never prints the key.

## Put a demo online for free

You need a [Render](https://render.com) account connected to GitHub.

1. In Render, choose **New**, then **Blueprint**, and pick this repository. Render reads `render.yaml` and asks for:

   | Name | What to enter |
   |---|---|
   | `GEMINI_API_KEYS` | Your Gemini key |
   | `OPERATOR_EMAIL` | The email you will log in with |
   | `OPERATOR_PASSWORD` | At least 12 characters, not used anywhere else |

   The public contact email is set in `render.yaml`.

2. **Log in** at the `onrender.com` address Render shows, plus `/login`. A made-up company is there, and Gemini reads its three reports within a few minutes. Then delete `OPERATOR_PASSWORD` from the service's Environment page. It only sets the first password. To change it later, click **Password** at the top of the app.

3. **Telegram alerts, optional.** In Telegram, open [@BotFather](https://t.me/BotFather), send `/newbot`, and put the token it gives you in `TELEGRAM_BOT_TOKEN` on the Environment page. Open your new bot and press **Start**. Then, on the Contractors page, **Find my chat id** shows the number for `TELEGRAM_CHAT_ID`. Alerts carry a company's name and a count, nothing from the reports.

What free means:

- **Made-up reports only.** Google may use what a free key sends to improve its products, and people may read it. The app refuses uploads for every company except the demo one.
- **It sleeps.** After 15 minutes without visitors the site stops, and the next visit takes about a minute.
- **The database expires after 30 days**, without backups. Copy out any requests from the landing page before then.
- **Google limits free requests per day.** Your limit is shown in AI Studio. Each report uses two requests. When the limit is reached, reports stay in line and the app tries again every hour. Google counts the limit per project, so more keys from the same project add nothing, and its terms don't allow using extra accounts to get around it.

## Move to paid

Do this before a real report arrives.

1. **Gemini.** In AI Studio, set up billing on the key's project, turn on auto-reload, and set a monthly spend cap. If credit runs out, reports wait in line until you add more. Then set `GEMINI_BILLING` to `on` in Render's Environment page. The app can't check billing itself, so set this only when billing is really active.
2. **Render.** In `render.yaml`, change the database plan to `0.1c-256mb`, add `diskSizeGB: 5` under it, and change the service plan to `0.5c-512mb`. On the free plan the site falls asleep after 15 idle minutes, even with reports waiting, and the database stops at 1 GB. That was about $13 a month plus storage in December 2026.
3. **Domain.** In the service's **Settings**, under **Custom Domains**, add it and create the DNS records Render lists. Then set `BASE_URL` to `https://yourdomain.com`. **Until `BASE_URL` matches the address people use, every form there is refused.**
4. **Promises.** Read `/data` on the site. It makes promises about your files, staff and suppliers in your name, so change anything that isn't true. Set `LEGAL_NAME` if your business has a registered name.

To use Claude instead, leave `GEMINI_API_KEYS` empty and set `ANTHROPIC_API_KEY`. The site's text follows the key.

## Serve a contractor

1. Under **Contractors**, add the company, then **Open** it.
2. In **Settings**, enter what appears on quotes. Upload the **price list** and **quote log** before any reports, because reports are compared with both when they are read.
3. Upload the reports. Each is read in a minute or two.
4. Open a report. Press `A` to approve, `X` to dismiss, `J` and `K` to move. The page shows the words behind each finding.
5. Finish the review and draft the quote. The free trial covers 20 reports and draft quotes for three of them. The app shows how many reports were uploaded this month, but it does not stop anyone at a limit. Prices are agreed with each contractor and appear nowhere in the app or on the site.
6. Get approval. Either create a login for the contractor under **Manage**, or record an approval they gave by email or phone.
7. **Missed repairs** lists what was never quoted, with a CSV. The Contractors page shows your average checking time per report.

## Run it locally

Needs Node 22 and Postgres 14 or later. The database role must not be a superuser, because superusers skip the rules that separate contractors. The app refuses to start as one.

```sh
psql -U postgres -c "CREATE ROLE riserquote LOGIN PASSWORD 'riserquote'" -c "CREATE DATABASE riserquote OWNER riserquote" -c "CREATE DATABASE riserquote_test OWNER riserquote"
npm ci
cp .env.example .env
npm run create-operator -- you@example.com "Your Name"
npm run demo:seed     # a made-up contractor with three sample reports
npm run dev           # http://localhost:3000
```

`npm test` runs the tests against `riserquote_test`, which it erases. `npm run ai:check` calls the live AI, which costs money on a paid key. `npm run demo:seed` recreates only the demo contractor.

## How it is built

One Node process serves the pages and reads queued reports. Postgres holds everything, including the PDFs, so there is one thing to back up.

| Path | Holds |
|---|---|
| `src/ai.ts` | Prompts, output schemas, and which failures are retried |
| `src/reports.ts` | Upload, queue, and the checks on what the AI returns |
| `src/findings.ts`, `src/quotes.ts` | Review rules and quote lifecycle |
| `src/app.tsx`, `src/views/` | Routes and pages |
| `src/telegram.ts` | Alerts to the operator |
| `migrations/` | Database schema, applied at startup |
| `sample-site/` | The public sample page for sales emails, at `/sample/` and on its own static site |
| `samples/` | Made-up reports, price list and quote log |

**Keeping contractors apart.** Every table with customer data has Postgres row-level security, forced even for the table owner. Contractor data is read through `withOrg`, which sets the one contractor a transaction may see. Foreign keys include the contractor id. Each form names the contractor it was drawn for, so a stale tab can't save into the wrong account. A test fails if a new table with an `org_id` column lacks these rules.

**Limits.** Run one instance only: login limits and the upload queue live in memory. PDFs can be 20 MB and 100 pages. Price lists and quote logs must be CSV. Florida reminders follow rule 69A-46.041 as read in December 2026, cover water-based systems only, and do not replace the contractor's own duty to give notice.
