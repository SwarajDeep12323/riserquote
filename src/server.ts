import { serve } from "@hono/node-server";
import { createFirstOperator } from "./accounts.ts";
import { createApp } from "./app.tsx";
import { config } from "./config.ts";
import { assertIsolationEnforced, migrate, pool } from "./db.ts";
import { startWorker } from "./worker.ts";

await assertIsolationEnforced();
await migrate();
await createFirstOperator();
const server = serve({ fetch: createApp().fetch, port: config.port, hostname: "0.0.0.0" }, () => console.log(`RiserQuote is running at ${config.origin}`));
const stopWorker = config.aiKey ? startWorker() : undefined;
if (!stopWorker) console.log("ANTHROPIC_API_KEY is not set, so uploaded reports will wait in the queue.");

process.once("SIGTERM", () => {
  // A report interrupted here is picked up again after 30 minutes, or sooner with Read again.
  setTimeout(() => process.exit(0), 25_000).unref();
  server.close();
  void Promise.resolve(stopWorker?.()).then(() => pool.end()).then(() => process.exit(0));
});
