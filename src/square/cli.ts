/**
 * Phase 0 Square tests (sandbox by default).
 *
 *   npm run square -- locations
 *   npm run square -- pair                       create a Terminal pairing code
 *   npm run square -- split-tender [total] [cash] one order: cash + two Terminal card checkouts
 *   npm run square -- partial-gift-card [amount] Terminal checkout that accepts a short gift card
 *   npm run square -- gift-card-sell [amount] [gan]  sell and load a gift card from BOSS
 *   npm run square -- gift-card-balance <gan>
 *
 * Amounts are in dollars. Each test prints PASS or FAIL with the evidence.
 */
import { idem, locationId, square, usd } from "./client.ts";
import { createTerminalCheckout, waitForCheckout, type TerminalCheckout } from "./terminal.ts";

const cents = (s: string | undefined, fallback: number) => (s ? Math.round(Number(s) * 100) : fallback);
const fmt = (c: number) => `$${(c / 100).toFixed(2)}`;

interface Order {
  id: string;
  state: string;
  total_money: { amount: number };
  tenders?: { id: string; type: string; amount_money: { amount: number } }[];
}
interface Payment {
  id: string;
  status: string;
  amount_money: { amount: number };
  approved_money?: { amount: number };
  card_details?: { card?: { card_brand?: string } };
  source_type?: string;
}

async function createOrder(totalCents: number, label: string): Promise<Order> {
  const { order } = await square<{ order: Order }>("POST", "/v2/orders", {
    idempotency_key: idem(),
    order: {
      location_id: locationId(),
      reference_id: `boss-phase0-${Date.now()}`,
      line_items: [{ name: label, quantity: "1", base_price_money: usd(totalCents) }],
    },
  });
  return order;
}

async function cashPayment(orderId: string, amountCents: number): Promise<Payment> {
  const { payment } = await square<{ payment: Payment }>("POST", "/v2/payments", {
    idempotency_key: idem(),
    source_id: "CASH",
    amount_money: usd(amountCents),
    order_id: orderId,
    autocomplete: false,
    cash_details: { buyer_supplied_money: usd(amountCents) },
  });
  return payment;
}

async function runCheckout(amountCents: number, opts: Parameters<typeof createTerminalCheckout>[1]): Promise<TerminalCheckout> {
  const c = await createTerminalCheckout(amountCents, opts);
  console.log(`  Terminal checkout ${c.id} for ${fmt(amountCents)} sent. Complete it on the Terminal...`);
  const done = await waitForCheckout(c.id);
  console.log(`  -> ${done.status}${done.cancel_reason ? ` (${done.cancel_reason})` : ""}, payments: ${done.payment_ids?.join(", ") ?? "none"}`);
  return done;
}

async function splitTender(totalCents: number, cashCents: number) {
  const cardEach = Math.floor((totalCents - cashCents) / 2);
  const cardLast = totalCents - cashCents - cardEach;
  console.log(`Split tender: total ${fmt(totalCents)} = cash ${fmt(cashCents)} + card ${fmt(cardEach)} + card ${fmt(cardLast)}`);

  const order = await createOrder(totalCents, "Phase 0 split tender test");
  console.log(`Order ${order.id} created, total ${fmt(order.total_money.amount)}`);

  const cash = await cashPayment(order.id, cashCents);
  console.log(`Cash payment ${cash.id}: ${cash.status}`);

  const paymentIds = [cash.id];
  for (const amt of [cardEach, cardLast]) {
    const c = await runCheckout(amt, { orderId: order.id, note: "BOSS split tender test" });
    if (c.status !== "COMPLETED" || !c.payment_ids?.length) {
      console.log("FAIL: a Terminal checkout did not complete. Approved payments are left uncaptured and will expire.");
      process.exit(1);
    }
    paymentIds.push(...c.payment_ids);
  }

  try {
    await square("POST", `/v2/orders/${order.id}/pay`, { idempotency_key: idem(), payment_ids: paymentIds });
  } catch (e) {
    console.log(`FAIL: PayOrder refused the payments: ${(e as Error).message}`);
    console.log("If Terminal payments cannot join the order, the fallback is BOSS-side split tender with each payment completed on its own.");
    process.exit(1);
  }

  const { order: paid } = await square<{ order: Order }>("GET", `/v2/orders/${order.id}`);
  const tenderTotal = (paid.tenders ?? []).reduce((s, t) => s + t.amount_money.amount, 0);
  console.log(`Order state ${paid.state}; tenders: ${(paid.tenders ?? []).map((t) => `${t.type} ${fmt(t.amount_money.amount)}`).join(", ")}`);
  const ok = paid.state === "COMPLETED" && (paid.tenders?.length ?? 0) === 3 && tenderTotal === totalCents;
  console.log(ok ? "PASS: one order, three tenders, totals reconcile." : "FAIL: order did not complete with three reconciling tenders.");
  process.exit(ok ? 0 : 1);
}

async function partialGiftCard(amountCents: number) {
  console.log(`Partial gift card: checkout ${fmt(amountCents)} with partial authorization allowed.`);
  console.log("Use a Square gift card with LESS than this balance on the Terminal.");
  const c = await runCheckout(amountCents, { acceptPartialAuthorization: true, note: "BOSS partial gift card test" });
  if (c.status !== "COMPLETED" || !c.payment_ids?.[0]) {
    console.log("FAIL: checkout did not complete.");
    process.exit(1);
  }
  const { payment } = await square<{ payment: Payment }>("GET", `/v2/payments/${c.payment_ids[0]}`);
  const approved = payment.approved_money?.amount ?? payment.amount_money.amount;
  console.log(`Payment ${payment.id}: ${payment.status}, approved ${fmt(approved)} of ${fmt(amountCents)}.`);
  if (approved < amountCents) {
    console.log(`PASS: partial authorization worked. BOSS would now collect the remaining ${fmt(amountCents - approved)} with another tender.`);
    await square("POST", `/v2/payments/${payment.id}/cancel`);
    console.log("(Test payment cancelled.)");
  } else {
    console.log("INCONCLUSIVE: the full amount was approved. Retry with a card whose balance is below the amount.");
  }
}

async function giftCardSell(amountCents: number, gan?: string) {
  console.log(`Gift card sale: ${gan ? `physical card ${gan}` : "new digital card"}, load ${fmt(amountCents)}.`);
  // The buyer pays for the card first (cash here); its payment ID backs the activation.
  const order = await createOrder(amountCents, "Gift card sale (Phase 0 test)");
  const pay = await square<{ payment: Payment }>("POST", "/v2/payments", {
    idempotency_key: idem(),
    source_id: "CASH",
    amount_money: usd(amountCents),
    order_id: order.id,
    autocomplete: true,
    cash_details: { buyer_supplied_money: usd(amountCents) },
  });
  const { gift_card } = await square<{ gift_card: { id: string; gan: string; state: string } }>("POST", "/v2/gift-cards", {
    idempotency_key: idem(),
    location_id: locationId(),
    gift_card: gan ? { type: "PHYSICAL", gan_source: "OTHER", gan } : { type: "DIGITAL" },
  });
  console.log(`Gift card ${gift_card.id} created (GAN ${gift_card.gan}), state ${gift_card.state}.`);
  try {
    await square("POST", "/v2/gift-cards/activities", {
      idempotency_key: idem(),
      gift_card_activity: {
        type: "ACTIVATE",
        location_id: locationId(),
        gift_card_id: gift_card.id,
        activate_activity_details: {
          amount_money: usd(amountCents),
          buyer_payment_instrument_ids: [pay.payment.id],
          reference_id: order.id,
        },
      },
    });
  } catch (e) {
    console.log(`FAIL: activation refused: ${(e as Error).message}`);
    console.log("Fallback: sell gift cards in Square's own app; BOSS records them by hand.");
    process.exit(1);
  }
  const after = await square<{ gift_card: { state: string; balance_money: { amount: number } } }>("GET", `/v2/gift-cards/${gift_card.id}`);
  const ok = after.gift_card.state === "ACTIVE" && after.gift_card.balance_money.amount === amountCents;
  console.log(`State ${after.gift_card.state}, balance ${fmt(after.gift_card.balance_money.amount)}.`);
  console.log(ok ? "PASS: BOSS can sell and load a gift card." : "FAIL: card not active at the expected balance.");
  process.exit(ok ? 0 : 1);
}

async function giftCardBalance(gan: string) {
  const { gift_card } = await square<{ gift_card: { id: string; state: string; balance_money: { amount: number } } }>(
    "POST",
    "/v2/gift-cards/from-gan",
    { gan },
  );
  console.log(`Gift card ${gift_card.id}: ${gift_card.state}, balance ${fmt(gift_card.balance_money.amount)}`);
}

const [cmd, a, b] = process.argv.slice(2);
try {
switch (cmd) {
  case "locations": {
    const { locations } = await square<{ locations: { id: string; name: string; status: string }[] }>("GET", "/v2/locations");
    for (const l of locations) console.log(`${l.id}  ${l.name}  ${l.status}`);
    break;
  }
  case "pair": {
    if ((process.env.SQUARE_ENV || "sandbox") !== "production") {
      console.log("Pairing a physical Terminal only works in production: sandbox device codes are always rejected as incorrect.");
      console.log("For sandbox tests, skip pairing and set SQUARE_DEVICE_ID to a sandbox test device ID from Square's Terminal API docs.");
      console.log("To pair your real Terminal, set SQUARE_ENV=production with your PRODUCTION access token and location ID, then run pair again.");
      process.exit(1);
    }
    const { device_code } = await square<{ device_code: { id: string; code: string; status: string } }>("POST", "/v2/devices/codes", {
      idempotency_key: idem(),
      device_code: { product_type: "TERMINAL_API", location_id: locationId(), name: "BOSS counter" },
    });
    console.log(`Pairing code: ${device_code.code}   (enter these 6 characters within 5 minutes)`);
    console.log("On the Terminal: sign out first, then on the sign-in screen tap the Device code button directly.");
    console.log("Do NOT tap Sign in first: the code field behind Sign in is for Square Point of Sale codes and rejects this one.");
    console.log(`Code ID (not the code to type): ${device_code.id}`);
    console.log(`When paired, run: npm run square -- device ${device_code.id}`);
    break;
  }
  case "device": {
    if (!a) throw new Error("Usage: device <device code ID>");
    const { device_code } = await square<{ device_code: { status: string; device_id?: string } }>("GET", `/v2/devices/codes/${a}`);
    console.log(`Status ${device_code.status}${device_code.device_id ? `; set SQUARE_DEVICE_ID=${device_code.device_id}` : ""}`);
    break;
  }
  case "split-tender":
    await splitTender(cents(a, 3000), cents(b, 1000));
    break;
  case "partial-gift-card":
    await partialGiftCard(cents(a, 2000));
    break;
  case "gift-card-sell":
    await giftCardSell(cents(a, 2500), b);
    break;
  case "gift-card-balance":
    if (!a) throw new Error("Usage: gift-card-balance <GAN>");
    await giftCardBalance(a);
    break;
  default:
    console.log("Commands: locations | pair | device <codeId> | split-tender [total] [cash] | partial-gift-card [amount] | gift-card-sell [amount] [gan] | gift-card-balance <gan>");
}
} catch (e) {
  console.error(`Error: ${(e as Error).message}`);
  process.exit(1);
}
