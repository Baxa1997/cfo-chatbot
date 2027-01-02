import {
  createHash, createHmac, randomBytes, scrypt, timingSafeEqual, type BinaryLike, type ScryptOptions,
} from "node:crypto";
import { promisify } from "node:util";
import type { Db, Staff } from "./db.ts";

const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

const derive = promisify<BinaryLike, BinaryLike, number, ScryptOptions, Buffer>(scrypt);
/** OWASP's settings for scrypt. They need just over 32 MB, which is Node's default limit. */
const SCRYPT: ScryptOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

const same = (a: string, b: string) =>
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

export async function hashPassword(password: string, salt = randomBytes(16).toString("base64url")) {
  return `${salt}:${(await derive(password.normalize(), salt, 32, SCRYPT)).toString("base64url")}`;
}

const checkPassword = async (password: string, stored: string) =>
  same(await hashPassword(password, stored.split(":")[0]), stored);

/** Who is using the dashboard. The owner has the main password and no account of their own. */
export interface User {
  id: string;
  name: string;
  role: "owner" | Staff["role"];
}

const OWNER: User = { id: "", name: "", role: "owner" };

/**
 * Stateless sessions: a signed expiry time, and for staff also whose it is. Changing the main password
 * ends them all; a new password for a member of staff, or removing them, ends theirs.
 */
export class Auth {
  private db: Db;
  private password: string;
  private key: Buffer;

  constructor(db: Db, password?: string) {
    this.db = db;
    this.password = password || randomBytes(9).toString("base64url");
    if (!password) {
      console.log(`\nADMIN_PASSWORD is not set. Password for this run: ${this.password}\n`);
    }
    this.key = createHash("sha256").update(`session:${this.password}`).digest();
  }

  private sign(...parts: string[]) {
    return createHmac("sha256", this.key).update(parts.join(".")).digest("base64url");
  }

  private staff(id: string) {
    return this.db.get<Staff>("SELECT * FROM staff WHERE id = ?", id);
  }

  /** Without a login it is the owner who signs in. */
  async login(login: string, password: string): Promise<string | undefined> {
    if (!login) return same(password, this.password) ? this.session() : undefined;
    const staff = this.db.get<Staff>("SELECT * FROM staff WHERE login = ?", login.toLowerCase());
    // The same work for a login that doesn't exist, so that the time it takes doesn't tell.
    const right = await checkPassword(password, staff?.password ?? "none:none");
    return staff && right ? this.session(staff) : undefined;
  }

  session(staff?: Pick<Staff, "id" | "password">): string {
    const expires = String(Date.now() + SESSION_MS);
    return staff
      ? `${expires}.${staff.id}.${this.sign(expires, staff.id, staff.password)}`
      : `${expires}.${this.sign(expires)}`;
  }

  /** Whose session it is. Undefined if it has expired or was never given out. */
  user(token: string | undefined): User | undefined {
    const parts = (token ?? "").split(".");
    const expires = parts[0];
    if (!(Number(expires) > Date.now())) return undefined;
    if (parts.length === 2) return same(parts[1], this.sign(expires)) ? OWNER : undefined;
    if (parts.length !== 3) return undefined;
    const staff = this.staff(parts[1]);
    if (!staff || !same(parts[2], this.sign(expires, staff.id, staff.password))) return undefined;
    return { id: staff.id, name: staff.name, role: staff.role };
  }

  /** Gives a member of staff a new password of their own choice, and the session to go on with. */
  async changePassword(id: string, current: string, next: string): Promise<string | undefined> {
    const staff = this.staff(id);
    if (!staff || !(await checkPassword(current, staff.password))) return undefined;
    const password = await hashPassword(next);
    this.db.update("staff", id, { password });
    return this.session({ id, password });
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
