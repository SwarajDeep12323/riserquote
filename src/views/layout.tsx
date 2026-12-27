import { type Child, createContext, useContext } from "hono/jsx";
import type { Session } from "../accounts.ts";
import { config } from "../config.ts";

const Head = ({ title, description }: { title: string; description?: string }) => (
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>{title}</title>
    {description && <meta name="description" content={description} />}
    <link rel="icon" href="/static/icon.svg" type="image/svg+xml" />
    <link rel="stylesheet" href="/static/app.css" />
    <script type="module" src="/static/page.js" />
  </head>
);

export const Mark = () => (
  <a class="mark" href="/">
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill-rule="evenodd" d="M8 2h8l4 4.5V22H4V6.5zM12 5a1.7 1.7 0 1 0 0 3.4A1.7 1.7 0 0 0 12 5zm4 6-5 5.2-2.5-2.5L7 15.2l4 4 6.5-6.7z" fill="currentColor" /></svg>
    RiserQuote
  </a>
);

export const Public = (p: { title: string; description?: string; children: Child }) => (
  <html lang="en">
    <Head title={p.title} description={p.description} />
    <body class="public">{p.children}</body>
  </html>
);

/** The contractor this page was drawn for. */
export const PageOrg = createContext("");

/**
 * A form that changes a contractor's records. It names the contractor it was drawn for, and the server refuses it
 * if the operator has since switched to another one in a different tab.
 */
export const Form = ({ action, children, ...rest }: { action: string; children?: Child; [attribute: string]: unknown }) => (
  <form method="post" action={`${action}?org=${useContext(PageOrg)}`} {...rest}>{children}</form>
);

export interface AppContext { session: Session; orgId: string; orgName: string | null; isDemo?: boolean; aiReady: boolean }

const TABS = [["queue", "/app", "Quotes"], ["reports", "/app/reports", "Reports"], ["backlog", "/app/backlog", "Missed repairs"], ["prices", "/app/prices", "Price list"], ["history", "/app/history", "Quote log"], ["settings", "/app/settings", "Settings"]] as const;

export const App = (p: { ctx: AppContext; title: string; tab?: (typeof TABS)[number][0] | "operator"; wide?: boolean; notice?: string; children: Child }) => (
  <html lang="en">
    <Head title={`${p.title} - RiserQuote`} />
    <body class="app">
      <header class="bar">
        <Mark />
        {p.ctx.orgName && (
          <nav aria-label="Main">
            {TABS.map(([id, href, label]) => <a href={href} aria-current={p.tab === id ? "page" : undefined}>{label}</a>)}
          </nav>
        )}
        <div class="who">
          {p.ctx.session.role === "operator" && <a href="/operator" aria-current={p.tab === "operator" ? "page" : undefined}>{p.ctx.orgName ? `Working on ${p.ctx.orgName}` : "Contractors"}</a>}
          <a href="/password">Password</a>
          <form method="post" action="/logout"><button class="link">Log out</button></form>
        </div>
      </header>
      {p.ctx.isDemo && <p class="strip">Demo company. The buildings, reports and prices are made up, and the findings were prepared by hand unless a report says the AI read it.</p>}
      {p.ctx.isDemo && config.ai.demoOnly && p.ctx.aiReady && p.tab === "reports" && !p.wide && <p class="strip warn">Upload made-up reports only. This AI key is on Google's free tier, where Google may keep and review files.</p>}
      {!p.ctx.aiReady && p.tab === "reports" && !p.wide && <p class="strip warn">AI reading is off because no API key is set. Uploaded reports wait in line. You can still add findings by hand.</p>}
      <main class={p.wide ? "wide" : ""}>
        {p.notice && <p class="notice" role="status">{p.notice}</p>}
        <PageOrg.Provider value={p.ctx.orgId}>{p.children}</PageOrg.Provider>
      </main>
    </body>
  </html>
);

export const Pill = ({ tone, children }: { tone: "red" | "yellow" | "green" | "blue" | "grey"; children: Child }) => <span class={`pill ${tone}`}>{children}</span>;

export const LoginPage = (p: { error?: string; email?: string }) => (
  <Public title="Log in - RiserQuote">
    <main class="narrow">
      <Mark />
      <h1>Log in</h1>
      {p.error && <p class="error" role="alert">{p.error}</p>}
      <form method="post" action="/login" class="stack">
        <label>Email<input type="email" name="email" autocomplete="username" required value={p.email ?? ""} /></label>
        <label>Password<input type="password" name="password" autocomplete="current-password" required /></label>
        <button class="primary">Log in</button>
      </form>
      <p class="muted">Forgot your password? Ask your RiserQuote contact for a new link.</p>
    </main>
  </Public>
);

export const PasswordPage = (p: { email: string; error?: string }) => (
  <Public title="Set your password - RiserQuote">
    <main class="narrow">
      <Mark />
      <h1>Set your password</h1>
      <p>For {p.email}</p>
      {p.error && <p class="error" role="alert">{p.error}</p>}
      <form method="post" class="stack">
        <input type="hidden" name="email" value={p.email} autocomplete="username" />
        <label>New password, at least 12 characters<input type="password" name="password" autocomplete="new-password" minlength={12} maxlength={200} required /></label>
        <button class="primary">Save and log in</button>
      </form>
    </main>
  </Public>
);

export const ChangePasswordPage = (p: { ctx: AppContext; notice?: string; error?: string }) => (
  <App ctx={p.ctx} title="Change password" notice={p.notice}>
    <h1>Change your password</h1>
    <p>For {p.ctx.session.email}. Every other device is logged out when you save.</p>
    {p.error && <p class="error" role="alert">{p.error}</p>}
    <form method="post" action="/password" class="stack short-form">
      <input type="hidden" name="email" value={p.ctx.session.email} autocomplete="username" />
      <label>Current password<input type="password" name="current" autocomplete="current-password" required /></label>
      <label>New password, at least 12 characters<input type="password" name="password" autocomplete="new-password" minlength={12} maxlength={200} required /></label>
      <label>New password again<input type="password" name="repeat" autocomplete="new-password" minlength={12} maxlength={200} required /></label>
      <button class="primary">Change password</button>
    </form>
  </App>
);

export const MessagePage = (p: { title: string; message: string; back?: string }) => (
  <Public title={`${p.title} - RiserQuote`}>
    <main class="narrow">
      <Mark />
      <h1>{p.title}</h1>
      <p>{p.message}</p>
      <p><a href={p.back ?? "/"}>{p.back ? "Go back" : "Go to the home page"}</a></p>
    </main>
  </Public>
);
