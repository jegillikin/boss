import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { money, post } from "../api.ts";
import { useData } from "../hooks.ts";
import { STATUS_LABEL, TENDER_LABEL, type Sale } from "../sale.ts";
import { EmailReceipt, GiftCardStatusExport as GiftCardStatus } from "./Register.tsx";

interface SaleRow {
  id: number;
  number: string;
  type: string;
  status: string;
  business_date: string | null;
  completed_at: string | null;
  created_at: string;
  total: number | null;
  staff_name: string | null;
  line_count: number;
  tender_kinds: string | null;
}

export function SalesPage() {
  const [params, setParams] = useSearchParams();
  const date = params.get("date") ?? "";
  const { data, error } = useData<{ sales: SaleRow[] }>(`/api/sales?${new URLSearchParams(date ? { date } : {}).toString()}`);
  return (
    <>
      <div className="row between">
        <h1>Sales</h1>
        <label className="row tight">
          Day <input type="date" value={date} onChange={(e) => setParams(e.target.value ? { date: e.target.value } : {})} />
        </label>
      </div>
      {error && <p className="error">{error}</p>}
      <table className="list">
        <thead>
          <tr>
            <th>Sale</th>
            <th>When</th>
            <th>By</th>
            <th className="num">Lines</th>
            <th>Paid by</th>
            <th className="num">Total</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {data?.sales.map((s) => (
            <tr key={s.id} className={s.status === "voided" ? "muted" : ""}>
              <td className="c-sku mono">
                <Link to={s.status === "open" ? `/${s.type === "manual_sale" ? "manual-sale" : "register"}/${s.id}` : `/sales/${s.id}`}>{s.number}</Link>
              </td>
              <td className="c-title">{new Date(s.completed_at ?? s.created_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</td>
              <td className="c-type">{s.staff_name}</td>
              <td className="num c-qty" data-label="Lines">
                {s.line_count}
              </td>
              <td className="c-loc">{(s.tender_kinds ?? "").split(", ").filter(Boolean).map((k) => TENDER_LABEL[k] ?? k).join(", ")}</td>
              <td className="num c-price">{s.total === null ? "" : money(s.total)}</td>
              <td className="c-cond">{s.status === "open" ? "Open" : s.status === "voided" ? "Voided" : s.type === "manual_sale" ? "Manual" : "Complete"}</td>
            </tr>
          ))}
          {data && !data.sales.length && (
            <tr>
              <td colSpan={7} className="muted">
                No sales{date ? ` on ${date}` : " yet"}.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  );
}

export function SaleDetailPage() {
  const id = Number(useParams().id);
  const { data, error, setData } = useData<{ sale: Sale }>(`/api/sales/${id}`);
  const [reason, setReason] = useState("");
  const [voiding, setVoiding] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const s = data.sale;
  const t = s.totals;

  const doVoid = async () => {
    if (!confirm(`Void ${s.number}? Cards are refunded through Square and the items go back in stock.`)) return;
    try {
      const r = await post<{ sale: Sale; cashToReturn: number }>(`/api/sales/${id}/void`, { reason });
      setData({ sale: r.sale });
      setVoiding(false);
      setMsg(r.cashToReturn ? `Voided. Give back ${money(r.cashToReturn)} in cash from the drawer.` : "Voided.");
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  return (
    <>
      <p>
        <Link to="/sales">← Sales</Link>
      </p>
      <h1>
        {s.type === "manual_sale" ? "Manual sale" : "Sale"} {s.number}{" "}
        <span className="badge">{s.status === "completed" ? "complete" : s.status}</span>
      </h1>
      <p className="muted">
        {s.staff_name} · {s.business_date} · {s.completed_at ? new Date(s.completed_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "not completed"}
        {s.voided_at && ` · voided by ${s.voided_by_name}: ${s.void_reason}`}
      </p>
      {msg && <p className="card">{msg}</p>}
      <div className="card">
        <table className="compact wide-table">
          <tbody>
            {s.lines.map((l) => (
              <tr key={l.id}>
                <td>
                  {l.quantity > 1 ? `${l.quantity} × ` : ""}
                  {l.description}
                  <div className="small muted">
                    {[l.sku, l.product_type, l.consignor_name ? `consigned: ${l.consignor_name}, share ${money(l.consignor_share)}` : null].filter(Boolean).join(" · ")}
                  </div>
                </td>
                <td className="num">
                  {money(l.gross - l.line_discount)}
                  {l.line_discount > 0 && <div className="small muted">was {money(l.gross)}</div>}
                </td>
              </tr>
            ))}
            {t.cartDiscount > 0 && (
              <tr>
                <td>Discount</td>
                <td className="num">−{money(t.cartDiscount)}</td>
              </tr>
            )}
            <tr>
              <td>Sales tax</td>
              <td className="num">{money(t.tax)}</td>
            </tr>
            <tr className="total">
              <td>Total</td>
              <td className="num">{money(t.total)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div className="card">
        <h2>Payments</h2>
        <ul className="plain tender-list">
          {s.tenders
            .filter((x) => x.status !== "canceled" && x.status !== "failed")
            .map((x) => (
              <li key={x.id}>
                <span>
                  {TENDER_LABEL[x.kind]} {x.last4 ? `····${x.last4} ` : ""}
                  {money(x.amount)}
                  {x.change_given > 0 && <span className="small"> (change {money(x.change_given)})</span>}
                  {x.note && <span className="small muted"> · {x.note}</span>}
                </span>
                <span className="small">{STATUS_LABEL[x.status]}</span>
              </li>
            ))}
        </ul>
      </div>
      {s.lines.some((l) => l.gift_card_gan) && (
        <div className="card">
          <GiftCardStatus sale={s} onChange={(n) => setData({ sale: n })} />
        </div>
      )}
      {s.status === "completed" && (
        <div className="card">
          <EmailReceipt sale={s} onSent={(n) => setData({ sale: n })} />
          {s.receipt_sent_at && <p className="small muted">Last emailed to {s.receipt_email}, {new Date(s.receipt_sent_at).toLocaleString()}.</p>}
        </div>
      )}
      {s.status === "completed" &&
        (voiding ? (
          <div className="card row wrap">
            <label className="grow">
              Why is it being voided?
              <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Rang the wrong book" autoFocus />
            </label>
            <button className="danger" disabled={!reason.trim()} onClick={doVoid}>
              Void sale
            </button>
            <button className="link" onClick={() => setVoiding(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <p>
            <button className="link danger" onClick={() => setVoiding(true)}>
              Void this sale…
            </button>{" "}
            <span className="small muted">Today's sales only, before the day is closed.</span>
          </p>
        ))}
    </>
  );
}
