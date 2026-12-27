import { audit, UserError, type Actor } from "./audit.ts";
import { one, pool, withOrg } from "./db.ts";
import { checkPassword, hashPassword, hashToken, newToken } from "./security.ts";

export interface Session { userId: string; name: string; email: string; role: "operator" | "contractor"; orgId: string | null }

const SESSION_DAYS = 14;
export const SESSION_SECONDS = SESSION_DAYS * 86_400;

export async function logIn(email: string, password: string): Promise<string | null> {
  const user = await one<{ id: string; password_hash: string | null }>(pool, "SELECT id, password_hash FROM users WHERE email = $1", [email.trim().toLowerCase()]);
  if (!(await checkPassword(password, user?.password_hash))) return null;
  return startSession(user!.id);
}

async function startSession(userId: string): Promise<string> {
  const token = newToken();
  await pool.query("DELETE FROM sessions WHERE expires_at < now()");
  await pool.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))", [hashToken(token), userId, SESSION_DAYS]);
  return token;
}

export const findSession = (token: string) => one<Session>(pool,
  `SELECT u.id AS "userId", u.name, u.email, u.role, coalesce(u.org_id, s.acting_org_id) AS "orgId"
   FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()`, [hashToken(token)]);

export const endSession = (token: string) => pool.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);

/** The operator picks which contractor to work on. Contractors are fixed to their own company. */
export const openOrg = (token: string, orgId: string | null) => pool.query(
  "UPDATE sessions s SET acting_org_id = $2 FROM users u WHERE s.token_hash = $1 AND u.id = s.user_id AND u.role = 'operator'", [hashToken(token), orgId]);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function cleanEmail(input: string): string {
  const email = input.trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 200) throw new UserError("Enter a valid email address.");
  return email;
}

export async function addContractorUser(orgId: string, actor: Actor, name: string, emailInput: string): Promise<string> {
  const email = cleanEmail(emailInput);
  if (!name.trim()) throw new UserError("Enter a name.");
  const user = await one<{ id: string }>(pool,
    "INSERT INTO users (org_id, email, name, role) VALUES ($1,$2,$3,'contractor') ON CONFLICT (email) DO NOTHING RETURNING id", [orgId, email, name.trim().slice(0, 200)]);
  if (!user) throw new UserError("That email already has an account.", 409);
  await withOrg(orgId, (db) => audit(db, orgId, actor, "added user", email));
  return passwordLink(user.id);
}

/** One-time link, valid for three days. The operator passes it on, so the app needs no email service. */
export async function passwordLink(userId: string): Promise<string> {
  const token = newToken();
  await pool.query("DELETE FROM password_links WHERE user_id = $1 OR expires_at < now()", [userId]);
  await pool.query("INSERT INTO password_links (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '3 days')", [hashToken(token), userId]);
  return token;
}

export const linkOwner = (token: string) => one<{ email: string }>(pool,
  "SELECT u.email FROM password_links l JOIN users u ON u.id = l.user_id WHERE l.token_hash = $1 AND l.expires_at > now()", [hashToken(token)]);

export function checkNewPassword(password: string) {
  if (password.length < 12) throw new UserError("Use at least 12 characters.");
  if (password.length > 200) throw new UserError("Use at most 200 characters.");
}

export async function setPassword(token: string, password: string): Promise<string> {
  checkNewPassword(password);
  const expired = new UserError("This link has expired or was already used. Ask for a new one.");
  if (!(await linkOwner(token))) throw expired;
  const hash = await hashPassword(password); // may be refused when busy, so the link is used up only after it
  const link = await one<{ user_id: string }>(pool, "DELETE FROM password_links WHERE token_hash = $1 AND expires_at > now() RETURNING user_id", [hashToken(token)]);
  if (!link) throw expired;
  await pool.query("UPDATE users SET password_hash = $2 WHERE id = $1", [link.user_id, hash]);
  await pool.query("DELETE FROM sessions WHERE user_id = $1", [link.user_id]);
  return startSession(link.user_id);
}

/** For someone who has left the company. Ends their logins at once. Their name stays in the activity log. */
export async function removeContractorUser(userId: string, actor: Actor): Promise<void> {
  const user = await one<{ org_id: string; email: string }>(pool, "DELETE FROM users WHERE id = $1 AND role = 'contractor' RETURNING org_id, email", [userId]);
  if (!user) throw new UserError("That user was not found.", 404);
  await withOrg(user.org_id, (db) => audit(db, user.org_id, actor, "removed user", user.email));
}

/** Logs the person out everywhere and returns a new session for the browser they used. */
export async function changePassword(userId: string, current: string, password: string): Promise<string> {
  const user = await one<{ password_hash: string | null }>(pool, "SELECT password_hash FROM users WHERE id = $1", [userId]);
  if (!(await checkPassword(current, user?.password_hash))) throw new UserError("Your current password isn't right.");
  checkNewPassword(password);
  if (password === current) throw new UserError("Choose a password you aren't using now.");
  await pool.query(
    `WITH changed AS (UPDATE users SET password_hash = $2 WHERE id = $1), links AS (DELETE FROM password_links WHERE user_id = $1)
     DELETE FROM sessions WHERE user_id = $1`, [userId, await hashPassword(password)]);
  return startSession(userId);
}

export async function createOperator(emailInput: string, name: string, password: string): Promise<void> {
  const email = cleanEmail(emailInput);
  checkNewPassword(password);
  await pool.query("INSERT INTO users (email, name, role, password_hash) VALUES ($1,$2,'operator',$3)", [email, name, await hashPassword(password)]);
}

/** Lets a new deployment be set up from environment variables alone. Does nothing once an operator exists. */
export async function createFirstOperator(): Promise<void> {
  const { OPERATOR_EMAIL, OPERATOR_PASSWORD } = process.env;
  if (!OPERATOR_EMAIL || !OPERATOR_PASSWORD) return;
  if (await one(pool, "SELECT 1 FROM users WHERE role = 'operator'")) return;
  try {
    await createOperator(OPERATOR_EMAIL, "RiserQuote", OPERATOR_PASSWORD);
  } catch (err) {
    if (err instanceof UserError) throw new Error(`OPERATOR_EMAIL or OPERATOR_PASSWORD can't be used. ${err.message} Change it in the server's environment settings.`);
    throw err;
  }
  console.log(`Created the operator login for ${OPERATOR_EMAIL}. Remove OPERATOR_PASSWORD from the environment now.`);
}
