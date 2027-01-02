export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

type Listener = (status: number, data: Record<string, unknown>) => void;
let authListener: Listener = () => {};
/** The app shell listens for 401 (signed out) and 403 mustChangePassword. */
export const onAuthProblem = (fn: Listener) => {
  authListener = fn;
};

export async function api<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body !== undefined && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {},
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    if (res.status === 401 || (res.status === 403 && data.mustChangePassword)) authListener(res.status, data);
    throw new ApiError(res.status, String(data.error ?? `Request failed (${res.status})`), data);
  }
  return data as T;
}

export const get = <T>(p: string) => api<T>("GET", p);
export const post = <T>(p: string, b?: unknown) => api<T>("POST", p, b ?? {});
export const patch = <T>(p: string, b: unknown) => api<T>("PATCH", p, b);
export const del = <T>(p: string) => api<T>("DELETE", p);
export const put = <T>(p: string, b: unknown) => api<T>("PUT", p, b);

// ---- Types shared with the server's responses ----

export type Condition = "new" | "fine" | "very_good" | "good" | "fair" | "poor";
export const CONDITIONS: { value: Condition; label: string }[] = [
  { value: "new", label: "New" },
  { value: "fine", label: "Fine" },
  { value: "very_good", label: "Very Good" },
  { value: "good", label: "Good" },
  { value: "fair", label: "Fair" },
  { value: "poor", label: "Poor" },
];

export interface Staff {
  id: number;
  name: string;
  email: string;
  is_manager: boolean;
  is_inventory: boolean;
  is_sales: boolean;
  must_change_password: boolean;
}

export interface Item {
  id: number;
  sku: string;
  status: "draft" | "in_stock" | "held" | "sold" | "removed";
  condition: Condition | null;
  jacket_condition: Condition | null;
  condition_notes: string | null;
  signed: boolean;
  first_edition: boolean;
  rare: boolean;
  price: number | null;
  suggested_price: number | null;
  price_overridden: boolean;
  cost: number | null;
  quantity: number;
  location_id: number | null;
  location_name: string | null;
  taxable_override: boolean | null;
  product_type_id: number;
  product_type: string;
  taxable_default: boolean;
  is_book: boolean;
  tracks_inventory: boolean;
  consignor_id: number | null;
  consignor_name: string | null;
  consignor_split_pct: number | null;
  metadata_status: "none" | "pending" | "done" | "not_found" | "failed";
  pricing_status: "none" | "pending" | "done" | "failed";
  pricing_error: string | null;
  pricing_flags: string[];
  intake_batch_id: number | null;
  name: string | null;
  isbn_raw: string | null;
  work_id: number | null;
  isbn13: string | null;
  isbn10: string | null;
  title: string | null;
  subtitle: string | null;
  authors: string[] | null;
  publisher: string | null;
  pub_year: number | null;
  binding: string | null;
  format: "paperback" | "hardcover" | "other" | null;
  pages: number | null;
  list_price: number | null;
  list_price_any: number | null;
  cover: string | null;
  offer_count: number | null;
  basis: string | null;
  display_title: string;
  offer_low: number | null;
  offer_high: number | null;
  updated_at: string;
  stocked_at: string | null;
  removed_at: string | null;
  category_id: number | null;
  category_code: string | null;
  category_name: string | null;
  category_source: "auto" | "manual" | null;
  category_review: boolean;
  category_basis: string | null;
}

export interface Category {
  id: number;
  num: number;
  code: string;
  name: string;
  grp: string;
  includes: string | null;
}

export interface ItemEvent {
  id: number;
  at: string;
  kind: string;
  reason: string | null;
  quantity: number | null;
  detail: { from?: unknown; to?: unknown; left?: number } | null;
  note: string | null;
  staff_name: string | null;
}

export const REMOVAL_REASONS: { value: string; label: string }[] = [
  { value: "consignment_returned", label: "Returned to consignor" },
  { value: "damaged", label: "Damaged" },
  { value: "lost", label: "Lost or missing" },
  { value: "donated", label: "Donated" },
  { value: "pulled", label: "Pulled from sale" },
  { value: "count_correction", label: "Count correction" },
  { value: "other", label: "Other" },
];

export interface Batch {
  id: number;
  name: string | null;
  status: "open" | "in_review" | "committed" | "cancelled";
  started_at: string;
  committed_at: string | null;
  created_by_name: string;
  committed_by_name: string | null;
  cancelled_by_name: string | null;
  cancelled_at: string | null;
  cancelled_drafts: number | null;
  item_count: number;
  pending_count: number;
  draft_count: number;
  draft_value: number;
  copy_count: number;
}

export interface Location {
  id: number;
  name: string;
  sort: number;
  active: boolean;
  copies: number;
}

export interface Consignor {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  default_split_pct: number;
  payout_notes: string | null;
  active: boolean;
  titles: number;
  copies: number;
  copies_in_drafts: number;
  balance_owed: number;
}

export interface ProductType {
  id: number;
  name: string;
  taxable_default: boolean;
  is_book: boolean;
  tracks_inventory: boolean;
  sku_prefix: string;
}

// ---- Formatting ----

export const money = (c: number | null | undefined) => (c === null || c === undefined ? "" : `$${(c / 100).toFixed(2)}`);

/** "12", "12.5", "$12.50" -> 1250; "" -> null; junk -> NaN */
export function parseMoney(s: string): number | null {
  const t = s.replace(/[$,\s]/g, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : NaN;
}

export const conditionLabel = (c: string | null) => CONDITIONS.find((x) => x.value === c)?.label ?? "";

export const FLAG_LABELS: Record<string, string> = {
  no_offers: "No offers",
  few_offers: "Few offers",
  at_format_floor: "At minimum",
  at_floor: "At floor",
  format_unknown: "Format unknown",
  rare: "Rare: price by hand",
};
