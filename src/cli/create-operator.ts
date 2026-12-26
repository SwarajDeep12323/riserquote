import { createInterface } from "node:readline/promises";
import { createOperator } from "../accounts.ts";
import { migrate, pool } from "../db.ts";

// Usage: npm run create-operator -- you@example.com "Your Name"
// The password is asked for, or read from OPERATOR_PASSWORD, so it never lands in shell history.
const [email, name] = process.argv.slice(2);
if (!email || !name) throw new Error('Usage: npm run create-operator -- you@example.com "Your Name"');
let password = process.env.OPERATOR_PASSWORD;
if (!password) {
  const input = createInterface({ input: process.stdin, output: process.stdout });
  password = await input.question("Password, at least 12 characters (shown as you type): ");
  input.close();
}
await migrate();
await createOperator(email, name, password);
console.log(`Created. Log in as ${email}.`);
await pool.end();
