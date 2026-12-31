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
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import { verifySquareSignature } from "./signature.ts";

// Always the repo's data folder, whatever directory the server was started from.
const LOG = resolve(dirname(fileURLToPath(import.meta.url)), "../../data/webhooks.jsonl");
mkdirSync(dirname(LOG), { recursive: true });

const app = Fastify({ logger: false });

// Keep the raw body for every content type: Square's signature is computed over the exact bytes.
app.removeAllContentTypeParsers();
app.addContentTypeParser("*", { parseAs: "string" }, (_req, body, done) => done(null, body));

// Print every request, so a wrong path or method shows up in the Terminal.
app.addHook("onResponse", async (req, reply) => {
  console.log(`${new Date().toLocaleTimeString()}  ${req.method} ${req.url} -> ${reply.statusCode}`);
});

const log = (entry: Record<string, unknown>) =>
  appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");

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
  // On "member deleted", Ghost sends an empty current and the member under previous.
  type GhostMember = { email?: string; status?: string; tiers?: { name?: string }[] };
  const member = (payload as { member?: { current?: GhostMember; previous?: GhostMember } })?.member;
  const deleted = !!member && !member.current?.email && !!member.previous?.email;
  const m = deleted ? member!.previous! : member?.current;
  const tiers = m?.tiers?.map((t) => t.name).filter(Boolean).join(", ");
  console.log(
    `  Ghost webhook logged${m ? `: ${deleted ? "DELETED " : ""}${m.email ?? "?"} (${m.status ?? "?"}${tiers ? `; tiers: ${tiers}` : ""})` : ""}`,
  );
  return { ok: true };
});

const port = Number(process.env.PORT || 8787);
await app.listen({ port, host: "0.0.0.0" });
console.log(`Webhook receiver on http://localhost:${port}`);
console.log(`  Ghost:  POST <public URL>/webhooks/ghost`);
console.log(`  Square: POST <public URL>/webhooks/square`);
console.log(`Logging to ${LOG}`);
