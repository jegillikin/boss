import { VERSION } from "./version.ts";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { HttpProblem } from "./auth.ts";
import type { Db } from "./db.ts";
import type { IntakeWorker } from "./jobs.ts";
import { adminRoutes } from "./routes/admin.ts";
import { authRoutes } from "./routes/auth.ts";
import { intakeRoutes } from "./routes/intake.ts";
import { itemRoutes } from "./routes/items.ts";
import { closeRoutes } from "./routes/close.ts";
import { salesRoutes } from "./routes/sales.ts";
import { liveMailer, type Mailer } from "./services/mail.ts";
import { liveSquare, type SquareGateway } from "./services/square.ts";

const WEB_DIST = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist/web");

export interface AppOptions {
  db: Db;
  worker: IntakeWorker;
  /** Writable folder for uploaded photos (Cloudron: /app/data/photos). */
  photoDir: string;
  /** Deleted once the Manager replaces the temporary password. */
  firstLoginFile?: string;
  logger?: boolean;
  /** Square Terminal and payments (tests pass a fake). */
  square?: SquareGateway;
  /** Email receipts (tests pass a fake). */
  mailer?: Mailer;
}

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: true, bodyLimit: 1024 * 1024 });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 15 * 1024 * 1024, files: 1 } });

  app.setErrorHandler((err: Error, _req, reply) => {
    if (err instanceof HttpProblem) return reply.code(err.statusCode).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: err.message });
    app.log.error(err);
    return reply.code(500).send({ error: "Something went wrong on the server. It has been logged." });
  });

  app.get("/api/health", async () => {
    await opts.db.query("SELECT 1");
    return { ok: true, version: VERSION };
  });

  authRoutes(app, opts.db, opts.firstLoginFile);
  intakeRoutes(app, opts.db, opts.worker);
  itemRoutes(app, opts.db, opts.photoDir);
  adminRoutes(app, opts.db);
  const register = { db: opts.db, square: opts.square ?? liveSquare, mailer: opts.mailer ?? liveMailer() };
  salesRoutes(app, register);
  closeRoutes(app, register);

  // Uploaded photos
  await app.register(fastifyStatic, { root: opts.photoDir, prefix: "/photos/", decorateReply: false });

  // The web app (built by `npm run web:build`); unknown non-API paths get index.html.
  if (existsSync(WEB_DIST)) {
    await app.register(fastifyStatic, { root: WEB_DIST, prefix: "/", wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/") || req.url.startsWith("/photos/")) return reply.code(404).send({ error: "Not found." });
      return reply.sendFile("index.html");
    });
  }
  return app;
}
