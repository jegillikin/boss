import type { FastifyInstance } from "fastify";
import {
  checkPasswordStrength,
  createSession,
  endSession,
  hashPassword,
  HttpProblem,
  requireStaff,
  SESSION_COOKIE,
  verifyPassword,
} from "../auth.ts";
import type { Db } from "../db.ts";
import { body, bool, idParam, str } from "../http.ts";
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";

// Slow down password guessing: 10 failures per email+IP per 15 minutes.
const failures = new Map<string, { n: number; until: number }>();
const WINDOW_MS = 15 * 60_000;

export function authRoutes(app: FastifyInstance, db: Db, firstLoginFile?: string) {
  app.post("/api/auth/login", async (req, reply) => {
    const b = body(req.body);
    const email = (str(b, "email", { required: true }) ?? "").toLowerCase();
    const password = str(b, "password", { required: true }) ?? "";
    const key = `${email}|${req.ip}`;
    const f = failures.get(key);
    if (f && f.n >= 10 && f.until > Date.now()) throw new HttpProblem(429, "Too many attempts. Try again in 15 minutes.");

    const { rows } = await db.query<{ id: number; password_hash: string; must_change_password: boolean }>(
      "SELECT id, password_hash, must_change_password FROM staff_user WHERE email = $1 AND active",
      [email],
    );
    const u = rows[0];
    if (!u || !(await verifyPassword(password, u.password_hash))) {
      const cur = f && f.until > Date.now() ? f : { n: 0, until: Date.now() + WINDOW_MS };
      failures.set(key, { n: cur.n + 1, until: cur.until });
      throw new HttpProblem(401, "Email or password is wrong.");
    }
    failures.delete(key);
    const token = await createSession(db, u.id, req.headers["user-agent"]);
    reply.setCookie(SESSION_COOKIE, token, {
      path: "/",
      httpOnly: true,
      sameSite: "strict",
      secure: req.protocol === "https",
      maxAge: 30 * 24 * 3600,
    });
    return { ok: true, mustChangePassword: u.must_change_password };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    const t = req.cookies[SESSION_COOKIE];
    if (t) await endSession(db, t);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.get("/api/auth/me", { preHandler: requireStaff(db) }, async (req) => ({ staff: req.staff }));

  app.post("/api/auth/password", { preHandler: requireStaff(db) }, async (req) => {
    const b = body(req.body);
    const current = str(b, "current", { required: true }) ?? "";
    const next = str(b, "new", { required: true }) ?? "";
    const weak = checkPasswordStrength(next);
    if (weak) throw new HttpProblem(400, weak);
    const { rows } = await db.query<{ password_hash: string }>("SELECT password_hash FROM staff_user WHERE id = $1", [req.staff!.id]);
    if (!rows[0] || !(await verifyPassword(current, rows[0].password_hash))) throw new HttpProblem(400, "Current password is wrong.");
    await db.query("UPDATE staff_user SET password_hash = $2, must_change_password = false WHERE id = $1", [req.staff!.id, await hashPassword(next)]);
    // The first-start note holds a temporary password; it's no longer needed.
    if (firstLoginFile && req.staff!.is_manager) rmSync(firstLoginFile, { force: true });
    // Sign out other devices.
    await db.query("DELETE FROM staff_session WHERE staff_id = $1 AND token_hash <> encode(sha256(convert_to($2, 'UTF8')), 'hex')", [
      req.staff!.id,
      req.cookies[SESSION_COOKIE] ?? "",
    ]);
    return { ok: true };
  });

  // ---- Staff management (Manager only) ----
  const manager = { preHandler: requireStaff(db, "manager") };

  app.get("/api/staff", manager, async () => {
    const { rows } = await db.query(
      "SELECT id, name, email, is_manager, is_inventory, is_sales, active, must_change_password, created_at FROM staff_user ORDER BY name",
    );
    return { staff: rows };
  });

  app.post("/api/staff", manager, async (req) => {
    const b = body(req.body);
    const name = str(b, "name", { required: true, max: 100 })!;
    const email = str(b, "email", { required: true, max: 200 })!.toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpProblem(400, "That email address doesn't look right.");
    const temp = randomBytes(9).toString("base64url");
    try {
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO staff_user (name, email, password_hash, is_manager, is_inventory, is_sales, must_change_password)
         VALUES ($1, $2, $3, $4, $5, $6, true) RETURNING id`,
        [name, email, await hashPassword(temp), bool(b, "is_manager") ?? false, bool(b, "is_inventory") ?? false, bool(b, "is_sales") ?? false],
      );
      return { id: rows[0]!.id, temporaryPassword: temp };
    } catch (e) {
      if (String((e as Error).message).includes("staff_user_email_key")) throw new HttpProblem(409, "A staff account with that email already exists.");
      throw e;
    }
  });

  app.patch("/api/staff/:id", manager, async (req) => {
    const id = idParam(req.params);
    const b = body(req.body);
    if (id === req.staff!.id && (b.is_manager === false || b.active === false)) {
      throw new HttpProblem(400, "You can't remove your own Manager role or deactivate yourself.");
    }
    const email = str(b, "email", { max: 200 })?.toLowerCase();
    if (email !== undefined && (email === null || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) {
      throw new HttpProblem(400, "That email address doesn't look right.");
    }
    const fields = {
      name: str(b, "name", { max: 100 }) ?? undefined,
      email: email ?? undefined,
      is_manager: bool(b, "is_manager"),
      is_inventory: bool(b, "is_inventory"),
      is_sales: bool(b, "is_sales"),
      active: bool(b, "active"),
    };
    const entries = Object.entries(fields).filter(([, v]) => v !== undefined);
    if (entries.length) {
      try {
        await db.query(`UPDATE staff_user SET ${entries.map(([k], i) => `${k} = $${i + 2}`).join(", ")} WHERE id = $1`, [id, ...entries.map(([, v]) => v)]);
      } catch (e) {
        if (String((e as Error).message).includes("staff_user_email_key")) throw new HttpProblem(409, "Another staff account already uses that email.");
        throw e;
      }
    }
    if (fields.active === false) await db.query("DELETE FROM staff_session WHERE staff_id = $1", [id]);
    let temporaryPassword: string | undefined;
    if (bool(b, "reset_password")) {
      temporaryPassword = randomBytes(9).toString("base64url");
      await db.query("UPDATE staff_user SET password_hash = $2, must_change_password = true WHERE id = $1", [id, await hashPassword(temporaryPassword)]);
      await db.query("DELETE FROM staff_session WHERE staff_id = $1", [id]);
    }
    return { ok: true, temporaryPassword };
  });
}
