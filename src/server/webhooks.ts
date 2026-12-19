/**
 * Phase 0 webhook receiver. Logs every Square and Ghost webhook to
 * data/webhooks.jsonl so the tests can be checked afterward.
 *
 *   npm run webhooks
 *
 * Expose it publicly (a Cloudron app URL, or a tunnel such as cloudflared)
 * and register the URLs:
 *   Square: <public>/webhooks/square  (events: terminal.checkout.updated, payment.updated, order.updated, gift_card.activity.created)
 *   Ghost:  <public>/webhooks/ghost   (events: member added, member edited, member deleted)
 */
import { appendFileSync } from "node:fs";
import Fastify from "fastify";
import { verifySquareSignature } from "./signature.ts";

const app = Fastify({ logger: { level: "info" } });

// Keep the raw body: Square's signature is computed over the exact bytes.
app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => done(null, body));

const log = (entry: Record<string, unknown>) =>
  appendFileSync("data/webhooks.jsonl", JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");

app.get("/health", async () => ({ ok: true }));

app.post("/webhooks/square", async (req, reply) => {
  const raw = req.body as string;
  const key = process.env.SQUARE_WEBHOOK_SIGNATURE_KEY;
  const url = process.env.SQUARE_WEBHOOK_URL;
  const signed = key && url ? verifySquareSignature(raw, req.headers["x-square-hmacsha256-signature"] as string | undefined, url, key) : null;
  let event: { type?: string; data?: { object?: unknown } } = {};
  try {
    event = JSON.parse(raw);
  } catch {
    /* logged below as unparsed */
  }
  log({ source: "square", signature_valid: signed, type: event.type ?? "unparsed", object: event.data?.object ?? raw });
  if (signed === false) return reply.code(401).send({ error: "bad signature" });
  return { ok: true };
});

app.post("/webhooks/ghost", async (req) => {
  const raw = req.body as string;
  let payload: unknown = raw;
  try {
    payload = JSON.parse(raw);
  } catch {
    /* keep raw */
  }
  // Ghost's signature header is logged, not enforced, in Phase 0.
  log({ source: "ghost", signature: req.headers["x-ghost-signature"] ?? null, payload });
  return { ok: true };
});

const port = Number(process.env.PORT || 8787);
await app.listen({ port, host: "0.0.0.0" });
