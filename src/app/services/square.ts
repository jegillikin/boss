/**
 * The register's view of Square. Everything BOSS asks of Square during a sale
 * goes through this interface, so tests can use a fake Terminal.
 *
 * Card and gift card payments are taken with delayed capture: the Terminal
 * approves them, and BOSS captures every approved payment only when the sale
 * is paid in full. An abandoned cart cancels its approvals, so no money moves.
 */
import { idem, square, usd } from "../../square/client.ts";

export type CheckoutStatus = "PENDING" | "IN_PROGRESS" | "CANCEL_REQUESTED" | "CANCELED" | "COMPLETED";

export interface CheckoutState {
  id: string;
  status: CheckoutStatus;
  paymentIds: string[];
  cancelReason?: string;
}

export interface PaymentState {
  id: string;
  status: string; // APPROVED, COMPLETED, CANCELED, FAILED
  approved: number; // cents approved (a short gift card approves less than asked)
  sourceType: string | null; // CARD, SQUARE_GIFT_CARD, ...
  cardBrand: string | null;
  last4: string | null;
}

export interface GiftCardState {
  id: string;
  gan: string;
  state: "PENDING" | "ACTIVE" | "DEACTIVATED" | "BLOCKED" | string;
  balance: number;
}

export interface SquareGateway {
  configured(): boolean;
  createCheckout(amount: number, opts: { reference: string; note: string; partial: boolean }): Promise<CheckoutState>;
  getCheckout(id: string): Promise<CheckoutState>;
  cancelCheckout(id: string): Promise<void>;
  getPayment(id: string): Promise<PaymentState>;
  completePayment(id: string): Promise<void>;
  cancelPayment(id: string): Promise<void>;
  refundPayment(id: string, amount: number, reason: string): Promise<{ refundId: string }>;
  /** Completed card and gift card payments between two instants, in cents. */
  paymentsTotal(from: Date, to: Date): Promise<{ total: number; count: number }>;
  /** Deposits (payouts) that arrived on a date, with net amounts. */
  payouts(from: Date, to: Date): Promise<{ id: string; arrival: string; amount: number; status: string }[]>;
  /** A gift card by the number printed on it, or null if Square has never seen it (a new physical card). */
  giftCardByGan(gan: string): Promise<GiftCardState | null>;
  /** Register a new physical card (it starts PENDING with no balance). */
  registerGiftCard(gan: string): Promise<GiftCardState>;
  /**
   * Put money on a card: ACTIVATE for a new card, LOAD for one already active.
   * instrumentIds are the payments that bought it (Square uses them for compliance checks).
   * The key makes a retry safe: Square applies the same key only once.
   */
  fundGiftCard(o: { id: string; action: "activate" | "load"; amount: number; instrumentIds: string[]; reference: string; key: string }): Promise<GiftCardState>;
  /** Take money back off a card (a voided sale). */
  unfundGiftCard(o: { id: string; amount: number; key: string }): Promise<GiftCardState>;
}

interface SqCheckout {
  id: string;
  status: CheckoutStatus;
  payment_ids?: string[];
  cancel_reason?: string;
}
interface SqPayment {
  id: string;
  status: string;
  amount_money: { amount: number };
  approved_money?: { amount: number };
  total_money?: { amount: number };
  refunded_money?: { amount: number };
  source_type?: string;
  card_details?: { card?: { card_brand?: string; last_4?: string } };
}

interface SqGiftCard {
  id: string;
  gan: string;
  state: string;
  balance_money?: { amount: number };
}
const toGift = (g: SqGiftCard): GiftCardState => ({ id: g.id, gan: g.gan, state: g.state, balance: g.balance_money?.amount ?? 0 });

const toCheckout = (c: SqCheckout): CheckoutState => ({ id: c.id, status: c.status, paymentIds: c.payment_ids ?? [], cancelReason: c.cancel_reason });

export const liveSquare: SquareGateway = {
  configured: () => !!(process.env.SQUARE_ACCESS_TOKEN && process.env.SQUARE_LOCATION_ID && process.env.SQUARE_DEVICE_ID),

  async createCheckout(amount, opts) {
    const { checkout } = await square<{ checkout: SqCheckout }>("POST", "/v2/terminals/checkouts", {
      idempotency_key: idem(),
      checkout: {
        amount_money: usd(amount),
        reference_id: opts.reference,
        note: opts.note,
        device_options: { device_id: process.env.SQUARE_DEVICE_ID, skip_receipt_screen: false },
        payment_options: { autocomplete: false, accept_partial_authorization: opts.partial },
      },
    });
    return toCheckout(checkout);
  },

  async getCheckout(id) {
    const { checkout } = await square<{ checkout: SqCheckout }>("GET", `/v2/terminals/checkouts/${id}`);
    return toCheckout(checkout);
  },

  async cancelCheckout(id) {
    await square("POST", `/v2/terminals/checkouts/${id}/cancel`);
  },

  async getPayment(id) {
    const { payment } = await square<{ payment: SqPayment }>("GET", `/v2/payments/${id}`);
    return {
      id: payment.id,
      status: payment.status,
      approved: payment.approved_money?.amount ?? payment.amount_money.amount,
      sourceType: payment.source_type ?? null,
      cardBrand: payment.card_details?.card?.card_brand ?? null,
      last4: payment.card_details?.card?.last_4 ?? null,
    };
  },

  async completePayment(id) {
    await square("POST", `/v2/payments/${id}/complete`, {});
  },

  async cancelPayment(id) {
    await square("POST", `/v2/payments/${id}/cancel`, {});
  },

  async refundPayment(id, amount, reason) {
    const { refund } = await square<{ refund: { id: string } }>("POST", "/v2/refunds", {
      idempotency_key: idem(),
      payment_id: id,
      amount_money: usd(amount),
      reason: reason.slice(0, 192),
    });
    return { refundId: refund.id };
  },

  async paymentsTotal(from, to) {
    let cursor: string | undefined;
    let total = 0;
    let count = 0;
    do {
      const q = new URLSearchParams({
        begin_time: from.toISOString(),
        end_time: to.toISOString(),
        location_id: process.env.SQUARE_LOCATION_ID ?? "",
        limit: "100",
      });
      if (cursor) q.set("cursor", cursor);
      const res = await square<{ payments?: SqPayment[]; cursor?: string }>("GET", `/v2/payments?${q}`);
      for (const p of res.payments ?? []) {
        if (p.status !== "COMPLETED") continue;
        if (p.source_type === "CASH" || p.source_type === "EXTERNAL") continue;
        total += (p.total_money?.amount ?? p.amount_money.amount) - (p.refunded_money?.amount ?? 0);
        count++;
      }
      cursor = res.cursor;
    } while (cursor);
    return { total, count };
  },

  async payouts(from, to) {
    const q = new URLSearchParams({
      location_id: process.env.SQUARE_LOCATION_ID ?? "",
      begin_time: from.toISOString(),
      end_time: to.toISOString(),
    });
    const res = await square<{ payouts?: { id: string; arrival_date: string; amount_money: { amount: number }; status: string }[] }>(
      "GET",
      `/v2/payouts?${q}`,
    );
    return (res.payouts ?? []).map((p) => ({ id: p.id, arrival: p.arrival_date, amount: p.amount_money.amount, status: p.status }));
  },

  async giftCardByGan(gan) {
    try {
      const { gift_card } = await square<{ gift_card: SqGiftCard }>("POST", "/v2/gift-cards/from-gan", { gan });
      return toGift(gift_card);
    } catch (e) {
      if (/\b404\b|NOT_FOUND/i.test((e as Error).message)) return null;
      throw e;
    }
  },

  async registerGiftCard(gan) {
    const { gift_card } = await square<{ gift_card: SqGiftCard }>("POST", "/v2/gift-cards", {
      idempotency_key: `boss-gc-register-${gan}`,
      location_id: process.env.SQUARE_LOCATION_ID,
      gift_card: { type: "PHYSICAL", gan },
    });
    return toGift(gift_card);
  },

  async fundGiftCard(o) {
    const details = { amount_money: usd(o.amount), buyer_payment_instrument_ids: o.instrumentIds, reference_id: o.reference };
    await square("POST", "/v2/gift-cards/activities", {
      idempotency_key: o.key,
      gift_card_activity: {
        type: o.action === "activate" ? "ACTIVATE" : "LOAD",
        location_id: process.env.SQUARE_LOCATION_ID,
        gift_card_id: o.id,
        ...(o.action === "activate" ? { activate_activity_details: details } : { load_activity_details: details }),
      },
    });
    const { gift_card } = await square<{ gift_card: SqGiftCard }>("GET", `/v2/gift-cards/${o.id}`);
    return toGift(gift_card);
  },

  async unfundGiftCard(o) {
    await square("POST", "/v2/gift-cards/activities", {
      idempotency_key: o.key,
      gift_card_activity: {
        type: "ADJUST_DECREMENT",
        location_id: process.env.SQUARE_LOCATION_ID,
        gift_card_id: o.id,
        adjust_decrement_activity_details: { amount_money: usd(o.amount), reason: "PURCHASE_WAS_REFUNDED" },
      },
    });
    const { gift_card } = await square<{ gift_card: SqGiftCard }>("GET", `/v2/gift-cards/${o.id}`);
    return toGift(gift_card);
  },
};

/** A Terminal in memory, for tests and local demos. */
export class FakeSquare implements SquareGateway {
  checkouts = new Map<string, CheckoutState & { amount: number; partial: boolean }>();
  payments = new Map<string, PaymentState & { amount: number; refunded: number }>();
  /** What the next checkout does when `finish` is called: approve all, approve part (gift card), or decline. */
  private n = 0;
  configured() {
    return true;
  }
  async createCheckout(amount: number, opts: { reference: string; note: string; partial: boolean }) {
    const id = `chk_${++this.n}`;
    const c = { id, status: "PENDING" as CheckoutStatus, paymentIds: [], amount, partial: opts.partial };
    this.checkouts.set(id, c);
    return { ...c };
  }
  /** Test helper: the customer taps. approve defaults to the full amount. */
  finish(id: string, opts: { approve?: number; decline?: boolean; source?: string } = {}) {
    const c = this.checkouts.get(id)!;
    if (opts.decline) {
      c.status = "CANCELED";
      c.cancelReason = "BUYER_CANCELED";
      return;
    }
    const pid = `pay_${++this.n}`;
    const approved = Math.min(opts.approve ?? c.amount, c.amount);
    this.payments.set(pid, {
      id: pid,
      status: "APPROVED",
      approved,
      amount: approved,
      refunded: 0,
      sourceType: opts.source ?? "CARD",
      cardBrand: opts.source === "SQUARE_GIFT_CARD" ? null : "VISA",
      last4: "1111",
    });
    c.status = "COMPLETED";
    c.paymentIds = [pid];
  }
  async getCheckout(id: string) {
    const c = this.checkouts.get(id);
    if (!c) throw new Error("no such checkout");
    return { id: c.id, status: c.status, paymentIds: [...c.paymentIds], cancelReason: c.cancelReason };
  }
  async cancelCheckout(id: string) {
    const c = this.checkouts.get(id)!;
    if (c.status === "PENDING" || c.status === "IN_PROGRESS") c.status = "CANCELED";
  }
  async getPayment(id: string) {
    const p = this.payments.get(id)!;
    return { id: p.id, status: p.status, approved: p.approved, sourceType: p.sourceType, cardBrand: p.cardBrand, last4: p.last4 };
  }
  async completePayment(id: string) {
    const p = this.payments.get(id)!;
    if (p.status !== "APPROVED") throw new Error(`payment ${id} is ${p.status}`);
    p.status = "COMPLETED";
  }
  async cancelPayment(id: string) {
    this.payments.get(id)!.status = "CANCELED";
  }
  async refundPayment(id: string, amount: number) {
    const p = this.payments.get(id)!;
    p.refunded += amount;
    return { refundId: `ref_${++this.n}` };
  }
  async paymentsTotal() {
    let total = 0;
    let count = 0;
    for (const p of this.payments.values()) if (p.status === "COMPLETED") (total += p.approved - p.refunded), count++;
    return { total, count };
  }
  async payouts() {
    return [];
  }
  giftCards = new Map<string, GiftCardState>(); // by GAN
  fundKeys = new Set<string>();
  /** Test helper: make the next fund call fail, as if Square refused it. */
  failNextFund = false;
  async giftCardByGan(gan: string) {
    const g = this.giftCards.get(gan);
    return g ? { ...g } : null;
  }
  async registerGiftCard(gan: string) {
    const g = this.giftCards.get(gan) ?? { id: `gc_${++this.n}`, gan, state: "PENDING", balance: 0 };
    this.giftCards.set(gan, g);
    return { ...g };
  }
  private byId(id: string) {
    const g = [...this.giftCards.values()].find((x) => x.id === id);
    if (!g) throw new Error("no such gift card");
    return g;
  }
  async fundGiftCard(o: { id: string; action: "activate" | "load"; amount: number; instrumentIds: string[]; reference: string; key: string }) {
    if (this.failNextFund) {
      this.failNextFund = false;
      throw new Error("Square said no (test)");
    }
    const g = this.byId(o.id);
    if (!o.instrumentIds.length) throw new Error("buyer_payment_instrument_ids required");
    if (!this.fundKeys.has(o.key)) {
      this.fundKeys.add(o.key);
      if (o.action === "activate" && g.state !== "PENDING") throw new Error("card is not PENDING");
      if (o.action === "load" && g.state !== "ACTIVE") throw new Error("card is not ACTIVE");
      g.state = "ACTIVE";
      g.balance += o.amount;
    }
    return { ...g };
  }
  async unfundGiftCard(o: { id: string; amount: number; key: string }) {
    const g = this.byId(o.id);
    if (!this.fundKeys.has(o.key)) {
      this.fundKeys.add(o.key);
      if (g.balance < o.amount) throw new Error("INSUFFICIENT_FUNDS");
      g.balance -= o.amount;
    }
    return { ...g };
  }
}
