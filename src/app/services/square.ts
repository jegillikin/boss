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
}
