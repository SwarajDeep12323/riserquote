import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { UserError } from "./audit.ts";

const OPTIONS: ScryptOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

/** Lets a few jobs run at once. The rest wait their turn, or are refused when the line is too long. */
export class Slots {
  private waiting: (() => void)[] = [];
  constructor(private free: number, private maxWaiting = Infinity) {}
  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--;
    else if (this.waiting.length >= this.maxWaiting) throw new UserError("RiserQuote is very busy right now. Wait a minute and try again.", 503);
    else await new Promise<void>((go) => this.waiting.push(go));
    try {
      return await job();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free++;
    }
  }
}

// Checking a password is slow on purpose. One at a time keeps a rush of logins from stalling everyone else.
const passwordWork = new Slots(1, 8);

const derive = (password: string, salt: Buffer) => passwordWork.run(() =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, 32, OPTIONS, (err, key) => (err ? reject(err) : resolve(key)))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("base64")}:${(await derive(password, salt)).toString("base64")}`;
}

const DUMMY = `${randomBytes(16).toString("base64")}:${randomBytes(32).toString("base64")}`;

/** Does the same work when the account does not exist, so timing does not reveal which emails are registered. */
export async function checkPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const [salt = "", key = ""] = (stored ?? DUMMY).split(":");
  const match = timingSafeEqual(await derive(password, Buffer.from(salt, "base64")), Buffer.from(key, "base64"));
  return match && !!stored;
}

export const newToken = () => randomBytes(32).toString("base64url");
export const hashToken = (token: string) => createHash("sha256").update(token).digest();

/** Fixed-window counter held in memory. The app runs as a single instance. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(private limit: number, private windowMs: number) {}

  /** Records a hit and reports whether it is still within the limit. */
  allow(key: string, now = Date.now()): boolean {
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
    }
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    entry.count++;
    return entry.count <= this.limit;
  }

  clear(key: string) {
    this.hits.delete(key);
  }
}
