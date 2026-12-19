import { sleep } from "../lib/http.ts";
import { deviceId, idem, square, usd } from "./client.ts";

export interface TerminalCheckout {
  id: string;
  status: "PENDING" | "IN_PROGRESS" | "CANCEL_REQUESTED" | "CANCELED" | "COMPLETED";
  amount_money: { amount: number; currency: string };
  payment_ids?: string[];
  cancel_reason?: string;
  order_id?: string;
}

export interface CheckoutOptions {
  orderId?: string;
  note?: string;
  /** Lets a short Square gift card authorize less than the amount. */
  acceptPartialAuthorization?: boolean;
}

/**
 * Send a checkout to the paired Terminal. autocomplete is false so the
 * payment stays APPROVED until the order is paid as a whole (split tender).
 */
export async function createTerminalCheckout(amountCents: number, opts: CheckoutOptions = {}): Promise<TerminalCheckout> {
  const res = await square<{ checkout: TerminalCheckout }>("POST", "/v2/terminals/checkouts", {
    idempotency_key: idem(),
    checkout: {
      amount_money: usd(amountCents),
      device_options: { device_id: deviceId(), skip_receipt_screen: false },
      payment_options: {
        autocomplete: false,
        accept_partial_authorization: opts.acceptPartialAuthorization ?? false,
      },
      ...(opts.orderId ? { order_id: opts.orderId } : {}),
      ...(opts.note ? { note: opts.note } : {}),
    },
  });
  return res.checkout;
}

/**
 * Poll until the checkout finishes. BOSS itself will rely on the
 * terminal.checkout.updated webhook; polling is the fallback the docs allow.
 */
export async function waitForCheckout(id: string, timeoutMs = 5 * 60_000): Promise<TerminalCheckout> {
  const start = Date.now();
  for (;;) {
    const { checkout } = await square<{ checkout: TerminalCheckout }>("GET", `/v2/terminals/checkouts/${id}`);
    if (checkout.status === "COMPLETED" || checkout.status === "CANCELED") return checkout;
    if (Date.now() - start > timeoutMs) throw new Error(`Checkout ${id} still ${checkout.status} after ${timeoutMs / 1000}s`);
    await sleep(2000);
  }
}

export async function cancelCheckout(id: string): Promise<void> {
  await square("POST", `/v2/terminals/checkouts/${id}/cancel`);
}
