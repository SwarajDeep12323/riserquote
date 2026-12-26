import { assertIsolationEnforced, migrate, pool } from "../db.ts";
import { createDemo } from "../demo.ts";

// Usage: npm run demo:seed, or npm run demo:seed -- --live to leave the reports for the AI to read.
await assertIsolationEnforced();
await migrate();
await createDemo(process.argv.includes("--live") ? "live" : "prepared");
await pool.end();
