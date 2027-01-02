// Register types, matching src/app/sales.ts.

export interface SaleLine {
  id: number;
  item_id: number | null;
  sku: string | null;
  description: string;
  quantity: number;
  list_price: number;
  unit_price: number;
  line_discount: number;
  line_discount_pct: number | null;
  taxable: boolean;
  product_type: string | null;
  consignor_name: string | null;
  quick_add: boolean;
  gift_card_gan: string | null;
  gift_card_action: "activate" | "load" | null;
  gift_card_status: "pending" | "done" | "failed" | "reversed" | null;
  gift_card_error: string | null;
  gross: number;
  cart_share: number;
  net: number;
  tax: number;
  consignor_share: number;
}

export interface SaleTender {
  id: number;
  kind: "cash" | "card" | "square_gift_card" | "comp" | "store_credit" | "credit_account";
  status: "pending" | "approved" | "captured" | "canceled" | "failed" | "refunded";
  amount: number;
  requested: number | null;
  cash_given: number | null;
  change_given: number;
  card_brand: string | null;
  last4: string | null;
  note: string | null;
  error: string | null;
  created_at: string;
}

export interface Sale {
  id: number;
  number: string;
  type: "sale" | "manual_sale";
  status: "open" | "completed" | "voided";
  staff_name: string | null;
  business_date: string | null;
  created_at: string;
  completed_at: string | null;
  cart_discount: number;
  cart_discount_pct: number | null;
  receipt: "email" | "terminal" | "none" | null;
  receipt_email: string | null;
  receipt_sent_at: string | null;
  notes: string | null;
  voided_at: string | null;
  voided_by_name: string | null;
  void_reason: string | null;
  lines: SaleLine[];
  tenders: SaleTender[];
  totals: { subtotal: number; cartDiscount: number; discountTotal: number; taxableBase: number; tax: number; total: number; paid: number; due: number; change: number; pending: number; giftCards: number };
  locked: boolean;
}

export interface RegisterInfo {
  taxRate: number;
  squareConfigured: boolean;
  squareEnv: string;
  mailConfigured: boolean;
  cafe: { id: number; sku: string; name: string; price: number; product_type: string }[];
  productTypes: { id: number; name: string; taxable_default: boolean; is_book: boolean; tracks_inventory: boolean }[];
  openSales: { id: number; number: string; type: string; created_at: string; staff_name: string; line_count: number }[];
  today: string;
  todayClosed: boolean;
}

export const TENDER_LABEL: Record<string, string> = {
  cash: "Cash",
  card: "Card",
  square_gift_card: "Gift card",
  comp: "Comp",
  store_credit: "Store credit",
  credit_account: "Account",
};

export const STATUS_LABEL: Record<string, string> = {
  pending: "Waiting for the Terminal…",
  approved: "Approved",
  captured: "Paid",
  canceled: "Cancelled",
  failed: "Failed",
  refunded: "Refunded",
};
