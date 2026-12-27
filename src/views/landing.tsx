import { config } from "../config.ts";
import { Mark, Public } from "./layout.tsx";

const READER = {
  gemini: {
    short: "and Google, whose Gemini AI reads the PDFs",
    who: <><b>Google</b>, whose Gemini AI reads the reports.</>,
    keeps: <>Google says it <a href="https://ai.google.dev/gemini-api/terms">doesn't use content from the paid Gemini API to improve its products</a>, and logs it for a limited time to detect abuse and meet legal duties.</>,
  },
  claude: {
    short: "and Anthropic, whose Claude AI reads the PDFs",
    who: <><b>Anthropic</b>, the US company behind the Claude AI.</>,
    keeps: <>Anthropic says it <a href="https://privacy.claude.com/en/articles/7996866">deletes API inputs and outputs within 30 days</a>, with exceptions such as legal requirements and content flagged under its usage policy.</>,
  },
}[config.ai.provider];

const Header = () => (
  <header class="site-head wrap">
    <Mark />
    <nav aria-label="Main"><a href="/#how">How it works</a><a href="/#pricing">Pricing</a><a href="/data">Your data</a><a class="keep" href="/login">Log in</a></nav>
  </header>
);
const Footer = () => (
  <footer class="site-foot"><div class="wrap">
    <p>{config.legalName}{config.contactEmail && <>, <a href={`mailto:${config.contactEmail}`}>{config.contactEmail}</a></>}. <a href="/data">How we handle your files</a></p>
    <p>RiserQuote prepares paperwork for licensed contractors. We don't inspect, design, sell, install or repair fire-protection systems.</p>
  </div></footer>
);

export const Landing = ({ sent }: { sent: boolean }) => (
  <Public title="RiserQuote: repair quotes from your fire inspection reports" description="Send us your fire inspection PDFs. We find the repairs that were never quoted and draft each quote from your own price list.">
    <Header />
    <main>
      <section class="hero"><div class="wrap">
        <div>
          <h1>Your inspectors found the repairs. We get them quoted.</h1>
          <p>Send us your inspection PDFs, your price list and your past quotes. We find each repair nobody quoted, and draft the quote for you to approve and send.</p>
          <p><a class="button primary" href="#start">Try it free on 20 past reports</a></p>
        </div>
        <figure class="proof">
          <div class="from">
            <span class="kind">Inspection report, page 3</span>
            <p>FACP batteries: FAIL. <mark>(2) 12V 7Ah batteries dated 2019 failed load test.</mark> Recommend replacement.</p>
          </div>
          <div class="to">
            <span class="kind">Draft quote, from your price list</span>
            <p><b>Replace two failed 12V 7Ah batteries in the fire alarm panel.</b></p>
            <table><tbody>
              <tr><td>12V 7Ah battery, 2 × $48.50</td><td class="num">$97.00</td></tr>
              <tr><td>Battery replacement labor, flat rate</td><td class="num">$145.00</td></tr>
              <tr><td>Total before tax</td><td class="num">$242.00</td></tr>
            </tbody></table>
          </div>
          <figcaption>Example with made-up details and prices.</figcaption>
        </figure>
      </div></section>

      <section class="band" id="how"><div class="wrap">
        <h2>Four steps, and you make the last one</h2>
        <p>There is nothing to install, and your technicians keep using the inspection software they have.</p>
        <ol class="steps">
          <li><b>You send the files</b>Export your reports as PDFs, with your price list and quote log as spreadsheets.</li>
          <li><b>We find what was missed</b>AI reads every page and lists the failed items. We compare each one with your past quotes.</li>
          <li><b>A person checks it</b>Every item is checked against the report page before you see it, and priced only from your list.</li>
          <li><b>You approve and send</b>Change anything you like, then send the quote from your own email, under your own name.</li>
        </ol>
      </div></section>

      <section class="band tint"><div class="wrap">
        <h2>You get a price, or the exact question holding it up</h2>
        <p>Some repairs can't be priced from a report. We don't guess. We tell you what's missing, so one text to your technician can finish the quote.</p>
        <div class="answers">
          <div><h3>Usually priced</h3><p>Batteries with ratings, missing signs, spare-head boxes, extinguisher service, overdue tests you sell at a flat rate.</p></div>
          <div class="ask"><h3>Usually one question</h3><p>Corroded or painted heads, gauges, horn strobes and detectors, when the report leaves out the count or model.</p></div>
          <div class="visit"><h3>Usually a site visit</h3><p>Leaks, pipe changes, valves, pumps and wiring faults.</p></div>
        </div>
      </div></section>

      <section class="band" id="pricing"><div class="wrap">
        <h2>[price removed] a report</h2>
        <p>Start with a free trial. We check up to 20 of your past reports, list the failed items with no quote, and draft quotes for three reports you choose. You don't need a card.</p>
        <div class="pilot">
          <span class="price">[price removed]</span>
          <div><h3>Backlog pilot, paid once</h3><p>A one-time job, not a subscription. Up to 50 reports from the past six months, returned within five business days of getting your complete files. You pay upfront. If we find less than [price removed] of repairs you never quoted, priced from your own list, we refund the full [price removed]. If you then take a plan, the [price removed] comes off your first payment.</p></div>
        </div>
        <div class="scroll"><table class="plans">
          <thead><tr><th>Plan</th><th class="num">Monthly</th><th class="num">Yearly</th><th class="num">Reports a month</th></tr></thead>
          <tbody>
            <tr><td>Starter</td><td class="num">[price removed]</td><td class="num">[price removed]</td><td class="num">60</td></tr>
            <tr><td>Growth</td><td class="num">[price removed]</td><td class="num">[price removed]</td><td class="num">150</td></tr>
            <tr><td>Pro</td><td class="num">[price removed]</td><td class="num">[price removed]</td><td class="num">350</td></tr>
          </tbody>
        </table></div>
        <p>Monthly plans run month to month. Yearly plans are paid upfront. Extra reports are [price removed] each on either.</p>
      </div></section>

      <section class="band tint"><div class="wrap">
        <h2>Before you send us anything</h2>
        <dl class="qa">
          <div><dt>Who sees my reports?</dt><dd>Our team in India, {READER.short}. Each contractor's files are kept separate. <a href="/data">Read how we handle files</a>.</dd></div>
          <div><dt>Will you contact my customers?</dt><dd>No. We never email, call or write to a building owner. Only you send quotes.</dd></div>
          <div><dt>Does AI set the prices?</dt><dd>No. It never sees your prices. It suggests which entry fits, a person checks, and ordinary arithmetic adds up the quote.</dd></div>
          <div><dt>What if you miss something?</dt><dd>It can happen, so keep your own review. You see the report page behind every item, and nothing goes out until you approve it.</dd></div>
          <div><dt>Do I have to change software?</dt><dd>No. If you can save an inspection report as a PDF, we can work with it.</dd></div>
          <div><dt>Who else uses RiserQuote?</dt><dd>We're new and have no customer names to show you yet. That's why the first 20 reports are free and the pilot has a refund.</dd></div>
        </dl>
      </div></section>

      <section class="band start" id="start"><div class="wrap">
        <div>
          <h2>Try it free on 20 past reports</h2>
          <p>Leave your details and we'll reply with a confidentiality agreement and a private upload login. Please don't send reports before that.</p>
          <p>Pick up to 20 past reports. You'll get back what failed and was never quoted, what your list can price, and what still needs an answer, plus draft quotes for three reports you choose.</p>
        </div>
        {sent ? <p class="notice" role="status">Thanks, we have your request. We'll reply by email.</p> :
          <form method="post" action="/free-proof" class="stack">
            <label>Your name<input name="name" autocomplete="name" required maxlength={200} /></label>
            <label>Company<input name="company" autocomplete="organization" required maxlength={200} /></label>
            <label>Work email<input type="email" name="email" autocomplete="email" required maxlength={200} /></label>
            <div class="cols">
              <label>Phone, optional<input name="phone" autocomplete="tel" maxlength={50} /></label>
              <label>State<input name="state" autocomplete="address-level1" maxlength={50} /></label>
              <label>Reports a month<select name="reports_per_month"><option value="">Not sure</option><option>Under 60</option><option>60 to 150</option><option>150 to 350</option><option>Over 350</option></select></label>
            </div>
            <label class="trap" aria-hidden="true">Leave this empty<input name="website" tabindex={-1} autocomplete="off" /></label>
            <button class="primary">Ask for the free trial</button>
          </form>}
      </div></section>
    </main>
    <Footer />
  </Public>
);

export const DataPage = () => (
  <Public title="How we handle your files - RiserQuote">
    <Header />
    <main class="wrap prose">
      <h1>How we handle your files</h1>
      <p>Inspection reports name your customers and describe their buildings. This page says who can see them and what happens to them.</p>
      {config.ai.demoOnly && <p class="notice">We aren't taking customer reports yet. Uploads are switched off for every account except our own demonstration, which uses made-up reports.</p>}
      <h2>Who can see them</h2>
      <ul>
        <li><b>You</b>, and anyone at your company you ask us to add.</li>
        <li><b>Our team in India</b>, who check every item against your report.</li>
        <li>{READER.who} The PDFs, and the text of related findings, quote descriptions and price list names, are sent to its paid API to be read. We don't send it your prices.</li>
        <li><b>Render</b>, the company that hosts our application and database.</li>
      </ul>
      <p>Other contractors who use RiserQuote can't see your files. The database itself blocks one company's account from reading another's rows.</p>
      <h2>How long they are kept</h2>
      <p>We keep your files until you ask us to delete them. When you ask, we delete the reports, findings, price list and quotes from the live application. Database backups expire a few days later.</p>
      <p>{READER.keeps}</p>
      <h2>What we don't do</h2>
      <ul>
        <li>We don't contact your customers.</li>
        <li>We don't sell your files or show them to other contractors.</li>
        <li>We don't use them as examples in our marketing.</li>
      </ul>
      <h2>If you leave your details on this site</h2>
      <p>We store what you type in the request form and use it to reply to you. We don't use tracking cookies or analytics. Logging in sets one cookie that keeps you signed in.</p>
      {config.contactEmail && <p>To have anything deleted, write to <a href={`mailto:${config.contactEmail}`}>{config.contactEmail}</a>.</p>}
    </main>
    <Footer />
  </Public>
);
