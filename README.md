# RiserQuote

RiserQuote turns finished fire-inspection reports (PDFs) into draft repair quotes for US fire-protection contractors.

**[Live site](https://riserquote.onrender.com)** · **[Sample report and the quote made from it](https://riserquote-sample.onrender.com/)** · **[One-minute video](https://riserquote-sample.onrender.com/video.html)**

The live site runs on a free server that sleeps when idle, so the first visit can take about a minute.

![Checking a finding beside the report page it came from](docs/review.png)

## The problem

Inspectors write down what failed, but someone still has to read each report, look up prices and write a quote. Repairs that nobody quotes are lost work. RiserQuote reads the reports, finds the failed items that have no quote, and drafts one from the contractor's own price list.

## How it works

1. A contractor uploads inspection PDFs, a price list and a log of past quotes.
2. Google Gemini lists each failed item with the exact words from the report. A second step compares the items with past quotes and suggests price list entries.
3. Code checks the AI's answers, and a person approves, edits or dismisses every item.
4. Code adds up the quote. The contractor approves it, downloads the PDF and sends it.

![A draft quote after approval, with the items that still need an answer](docs/quote.png)

All companies, buildings and prices in the screenshots and samples are made up.

## Design choices worth a look

| Choice | Where |
|---|---|
| **The AI never sees or sets a price.** It picks entries, and code does whole-cent arithmetic. | `src/ai.ts`, `src/money.ts` |
| **The AI's evidence is checked.** Quoted words must be on the page it names, and a quantity counts only if the report states it. Otherwise it becomes a question. | `src/text.ts`, `src/reports.ts` |
| **The database keeps companies apart.** Postgres row-level security is forced, and a test fails if a new table lacks it. | `migrations/`, `src/db.ts` |
| **Untrusted PDFs are opened in a separate process** with memory and time limits, one process per file. | `src/pdf-text.ts`, `src/pdf-child.ts` |
| **Reports wait in a Postgres queue** that survives restarts, retries and AI rate limits. | `src/reports.ts`, `src/worker.ts` |
| **It copes with a very small server.** In a test limited to 512 MB of memory and a tenth of a processor, 12 uploads of 18 MB at once all succeeded. | `src/app.tsx`, `src/security.ts` |

**Built with** TypeScript, Node.js, Hono, PostgreSQL, Gemini, pdf.js and PDFKit, hosted on Render. The automated tests cover the full path from upload to approved quote.

## How it was built

RiserQuote is a project by Swaraj Deep, built with AI. Swaraj set the goal and the limits, set up the hosting and accounts, tried the live app and reported what went wrong. Claude, Anthropic's AI coding agent, wrote the code, which is why the commits show Claude as their author.

This is a public copy of a private repository. RiserQuote's own past prices were removed from the older commits, their messages were reworded where they named a price, and four commits that only changed prices or the presentation were left out. Everything else in the history is as it was, including authors and dates.

## Run it

You need Node 22 and PostgreSQL 14 or later. See [docs/setup.md](docs/setup.md).

## Use

Shared for reading. No open-source license is given, so please ask before reusing the code: swarajdeep0604@gmail.com
