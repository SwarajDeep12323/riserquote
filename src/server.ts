import { serve } from "@hono/node-server";
import { createFirstOperator } from "./accounts.ts";
import { createApp } from "./app.tsx";
import { config } from "./config.ts";
import { assertIsolationEnforced, migrate, pool } from "./db.ts";
import { createDemo, hasDemo } from "./demo.ts";
import { flushAlerts } from "./telegram.ts";
import { startWorker } from "./worker.ts";

await assertIsolationEnforced();
await migrate();
await createFirstOperator();
if (process.env.SEED_DEMO === "on" && !(await hasDemo())) await createDemo(config.ai.key ? "live" : "prepared");
const server = serve({ fetch: createApp().fetch, port: config.port, hostname: "0.0.0.0" }, () => console.log(`RiserQuote is running at ${config.origin}`));
const stopWorker = config.ai.key ? startWorker() : undefined;
if (!stopWorker) console.log("No AI key is set, so uploaded reports will wait in the queue.");

process.once("SIGTERM", () => {
  // A report interrupted here is picked up again after 30 minutes, or sooner with Read again.
  setTimeout(() => process.exit(0), 25_000).unref();
  server.close();
  void Promise.all([stopWorker?.(), flushAlerts()]).then(() => pool.end()).then(() => process.exit(0));
});
