# RiserQuote

Turns fire-inspection PDFs into repair quotes for US fire-protection contractors. It reads each report, finds the repairs nobody quoted, prices them from the contractor's own price list, and drafts a quote for the contractor to approve and send.

- **AI reads, code prices.** Claude lists findings and suggests price list entries. It is never sent a price. Totals are whole-cent arithmetic in `src/money.ts`.
- **A person decides every item.** Code checks that the AI's quoted words are on the page it cites, and that a quantity is really stated. Anything unproven becomes a question, not a guess.
- **The contractor approves and sends.** The app never contacts a building owner.

## Put it online

You need an [Anthropic](https://platform.claude.com/) API key and a [Render](https://render.com) account.

1. **Get the key.** In the Claude Console, create a workspace for RiserQuote, set a monthly spend limit, and create a key in it. Keep it in your password manager.
2. **Create the service.** In Render, choose **New**, then **Blueprint**, and pick this repository. Render reads `render.yaml` and asks for:

   | Name | What to enter |
   |---|---|
   | `ANTHROPIC_API_KEY` | The key from step 1 |
   | `OPERATOR_EMAIL` | The email you will log in with |
   | `OPERATOR_PASSWORD` | At least 12 characters, not used anywhere else |
   | `CONTACT_EMAIL` | Shown on the public site. Leave it empty to hide it |

3. **Log in** at the `onrender.com` address Render shows, plus `/login`. Then delete `OPERATOR_PASSWORD` from the service's Environment page.
4. **Add your domain.** In the service's **Settings**, under **Custom Domains**, add it and create the DNS records Render lists. Then set the environment variable `BASE_URL` to `https://yourdomain.com`. **Until `BASE_URL` matches the address people use, every form there is refused.**
5. **Check the AI.** In the service's **Shell**, run `npx tsx src/cli/ai-check.ts`. It reads the three sample reports, compares them with prepared answers, and prints what was missed and the cost per report. Do this before the first customer.

At December 2026 prices this is about $13 a month plus $0.30 per GB of database storage, plus AI use.

Before customer files arrive, read `/data` on the site. It makes promises about your files, staff and suppliers in your name, so change anything that isn't true. Set `LEGAL_NAME` if your business has a registered name.

## Serve a contractor

1. Under **Contractors**, add the company, then **Open** it.
2. In **Settings**, enter what appears on quotes. Upload the **price list** and **quote log** before any reports, because reports are compared with both when they are read.
3. Upload the reports. Each is read in a minute or two.
4. Open a report. Press `A` to approve, `X` to dismiss, `J` and `K` to move. The page shows the words behind each finding.
5. Finish the review and draft the quote.
6. Get approval. Either create a login for the contractor under **Manage**, or record an approval they gave by email or phone.
7. **Missed repairs** has the pilot summary and a CSV. The Contractors page shows your average checking time per report.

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

`npm test` runs the tests against `riserquote_test`, which it erases. `npm run ai:check` calls the live AI and costs money. `npm run demo:seed` recreates only the demo contractor.

## How it is built

One Node process serves the pages and reads queued reports. Postgres holds everything, including the PDFs, so there is one thing to back up.

| Path | Holds |
|---|---|
| `src/ai.ts` | Prompts, output schemas, and which failures are retried |
| `src/reports.ts` | Upload, queue, and the checks on what the AI returns |
| `src/findings.ts`, `src/quotes.ts` | Review rules and quote lifecycle |
| `src/app.tsx`, `src/views/` | Routes and pages |
| `migrations/` | Database schema, applied at startup |
| `samples/` | Made-up reports, price list and quote log |

**Keeping contractors apart.** Every table with customer data has Postgres row-level security, forced even for the table owner. Contractor data is read through `withOrg`, which sets the one contractor a transaction may see. Foreign keys include the contractor id. Each form names the contractor it was drawn for, so a stale tab can't save into the wrong account. A test fails if a new table with an `org_id` column lacks these rules.

**Limits.** Run one instance only: login limits and the upload queue live in memory. PDFs can be 20 MB and 100 pages. Price lists and quote logs must be CSV. Florida reminders follow rule 69A-46.041 as read in December 2026, cover water-based systems only, and do not replace the contractor's own duty to give notice.
