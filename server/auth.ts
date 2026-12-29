import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

const same = (a: string, b: string) =>
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

/** Stateless sessions: a signed expiry time. Changing the password ends them all. */
export class Auth {
  private password: string;
  private key: Buffer;

  constructor(password?: string) {
    this.password = password || randomBytes(9).toString("base64url");
    if (!password) {
      console.log(`\nADMIN_PASSWORD is not set. Password for this run: ${this.password}\n`);
    }
    this.key = createHash("sha256").update(`session:${this.password}`).digest();
  }

  private sign(expires: string) {
    return createHmac("sha256", this.key).update(expires).digest("base64url");
  }

  login(password: string): string | undefined {
    if (!same(password, this.password)) return undefined;
    const expires = String(Date.now() + SESSION_MS);
    return `${expires}.${this.sign(expires)}`;
  }

  valid(token: string | undefined): boolean {
    const [expires, signature] = (token ?? "").split(".");
    return Boolean(signature) && same(signature, this.sign(expires)) && Number(expires) > Date.now();
  }
}

/** Fixed-window limiter. In memory, so it covers one server process. */
export class RateLimiter {
  private hits = new Map<string, { count: number; reset: number }>();
  private max: number;
  private windowMs: number;

  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }

  allow(key: string): boolean {
    const time = Date.now();
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (v.reset < time) this.hits.delete(k);
    }
    const entry = this.hits.get(key);
    if (!entry || entry.reset < time) {
      this.hits.set(key, { count: 1, reset: time + this.windowMs });
      return true;
    }
    return ++entry.count <= this.max;
  }
}
