import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Db, Queryable } from "./db.ts";

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const SESSION_COOKIE = "boss_session";
const SESSION_DAYS = 30;

export type Role = "manager" | "inventory" | "sales";

export interface Staff {
  id: number;
  name: string;
  email: string;
  is_manager: boolean;
  is_inventory: boolean;
  is_sales: boolean;
  must_change_password: boolean;
}

/** scrypt$N$r$p$salt$hash, all base64 except the numbers. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, n, r, p, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const got = await scryptAsync(password, Buffer.from(salt, "base64"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT.maxmem,
  });
  return got.length === expected.length && timingSafeEqual(got, expected);
}

export function checkPasswordStrength(pw: string): string | null {
  if (pw.length < 10) return "Use at least 10 characters.";
  return null;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export async function createSession(db: Queryable, staffId: number, userAgent?: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await db.query(
    `INSERT INTO staff_session (token_hash, staff_id, expires_at, user_agent) VALUES ($1, $2, now() + interval '${SESSION_DAYS} days', $3)`,
    [sha(token), staffId, userAgent ?? null],
  );
  return token;
}

export async function endSession(db: Queryable, token: string): Promise<void> {
  await db.query("DELETE FROM staff_session WHERE token_hash = $1", [sha(token)]);
}

export async function staffForToken(db: Queryable, token: string | undefined): Promise<Staff | null> {
  if (!token) return null;
  const { rows } = await db.query<Staff>(
    `SELECT s.id, s.name, s.email, s.is_manager, s.is_inventory, s.is_sales, s.must_change_password
     FROM staff_session ss JOIN staff_user s ON s.id = ss.staff_id
     WHERE ss.token_hash = $1 AND ss.expires_at > now() AND s.active`,
    [sha(token)],
  );
  return rows[0] ?? null;
}

export function hasRole(staff: Staff, role: Role): boolean {
  if (staff.is_manager) return true;
  return role === "inventory" ? staff.is_inventory : role === "sales" ? staff.is_sales : false;
}

declare module "fastify" {
  interface FastifyRequest {
    staff?: Staff;
  }
}

export class HttpProblem extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

/** Route guard: signed in, password changed, and (optionally) one of the roles. */
export function requireStaff(db: Db, ...roles: Role[]) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const staff = await staffForToken(db, req.cookies[SESSION_COOKIE]);
    if (!staff) return reply.code(401).send({ error: "Please sign in." });
    if (staff.must_change_password && !req.url.startsWith("/api/auth/")) {
      return reply.code(403).send({ error: "Set a new password first.", mustChangePassword: true });
    }
    if (roles.length && !roles.some((r) => hasRole(staff, r))) {
      return reply.code(403).send({ error: "Your account doesn't have access to this." });
    }
    req.staff = staff;
  };
}

/**
 * First start: if there are no staff accounts, create the Manager account
 * with a random temporary password and return it so it can be logged once.
 */
export async function ensureFirstManager(db: Db, email: string): Promise<string | null> {
  const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM staff_user");
  if ((rows[0]?.n ?? 0) > 0) return null;
  const temp = randomBytes(9).toString("base64url");
  await db.query(
    `INSERT INTO staff_user (name, email, password_hash, is_manager, is_inventory, is_sales, must_change_password)
     VALUES ('Manager', $1, $2, true, true, true, true)`,
    [email.toLowerCase(), await hashPassword(temp)],
  );
  return temp;
}
