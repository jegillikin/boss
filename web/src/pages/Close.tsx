import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { del, money, parseMoney, post } from "../api.ts";
import { useStaff } from "../App.tsx";
import { useData } from "../hooks.ts";
import { TENDER_LABEL } from "../sale.ts";

interface Summary {
  date: string;
  sales: { count: number; subtotal: number; discounts: number; tax: number; total: number; manual_count: number };
  voided: { count: number; total: number };
  tenders: { kind: string; manual: boolean; amount: number; count: number }[];
  byType: { product_type: string; quantity: number; net: number; tax: number }[];
  taxable: { taxable: number; exempt: number };
  comps: { sale_id: number; number: string; amount: number; note: string; staff_name: string }[];
  openSales: number;
  float: number;
  cash: number;
  expectedCash: number;
  terminalTotal: number;
  manualCardTotal: number;
  compTotal: number;
  giftCardsSold: number;
}

interface CloseData {
  summary: Summary;
  closed: null | { counted_cash: number; expected_cash: number; over_short: number; notes: string | null; closed_by_name: string; closed_at: string; square_total: number | null };
  square: { total: number; count: number; payouts: { id: string; arrival: string; amount: number; status: string }[] } | null;
  squareError: string | null;
  today: string;
}

export function ClosePage() {
  const staff = useStaff();
  const [params, setParams] = useSearchParams();
  const date = params.get("date") ?? "today";
  const { data, error, reload } = useData<CloseData>(`/api/close/${date}`);
  const history = useData<{ closes: { business_date: string; over_short: number; counted_cash: number; sales_count: number; closed_by_name: string }[] }>("/api/closes");
  const [counted, setCounted] = useState("");
  const [notes, setNotes] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => setMsg(null), [date]);

  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const s = data.summary;
  const countedCents = parseMoney(counted);
  const cardsBoss = s.terminalTotal + s.manualCardTotal;
  const cardDiff = data.square ? data.square.total - cardsBoss : null;

  const close = async () => {
    if (countedCents === null) return;
    try {
      const r = await post<{ overShort: number }>(`/api/close/${s.date}`, {
        counted_cash: countedCents,
        notes: notes || null,
        square_total: data.square?.total ?? null,
        square_note: data.squareError,
      });
      setMsg(r.overShort === 0 ? "Closed. The drawer balances." : `Closed. The drawer is ${r.overShort > 0 ? "over" : "short"} ${money(Math.abs(r.overShort))}.`);
      reload();
      history.reload();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  return (
    <>
      <div className="row between">
        <h1>Daily close</h1>
        <label className="row tight">
          Day <input type="date" value={s.date} max={data.today} onChange={(e) => setParams(e.target.value ? { date: e.target.value } : {})} />
        </label>
      </div>
      {msg && <p className="card">{msg}</p>}
      {s.openSales > 0 && !data.closed && (
        <p className="card warn">
          {s.openSales} sale{s.openSales === 1 ? " is" : "s are"} still open. Finish or abandon {s.openSales === 1 ? "it" : "them"} at the <Link to="/register">Register</Link> before closing.
        </p>
      )}

      <div className="close-grid">
        <div className="card">
          <h2>Cash drawer</h2>
          <Row label="Float" value={s.float} />
          <Row label="Cash sales (after change)" value={s.cash} />
          <Row label="Expected in the drawer" value={s.expectedCash} strong />
          {data.closed ? (
            <>
              <Row label="Counted" value={data.closed.counted_cash} />
              <Row label={data.closed.over_short >= 0 ? "Over" : "Short"} value={Math.abs(data.closed.over_short)} strong cls={data.closed.over_short === 0 ? "ok" : "error"} />
            </>
          ) : (
            <label>
              Cash counted in the drawer ($)
              <input inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} />
              {countedCents !== null && (
                <span className={countedCents === s.expectedCash ? "ok" : "error"}>
                  {countedCents === s.expectedCash ? "Balances" : `${countedCents > s.expectedCash ? "Over" : "Short"} ${money(Math.abs(countedCents - s.expectedCash))}`}
                </span>
              )}
            </label>
          )}
        </div>

        <div className="card">
          <h2>Cards and gift cards</h2>
          <Row label="On the Terminal through BOSS" value={s.terminalTotal} />
          {s.manualCardTotal > 0 && <Row label="Entered as manual sales" value={s.manualCardTotal} />}
          <Row label="BOSS total" value={cardsBoss} strong />
          {data.square ? (
            <>
              <Row label={`Square's completed payments (${data.square.count})`} value={data.square.total} />
              <p className={cardDiff === 0 ? "ok" : "error"}>
                {cardDiff === 0 ? "BOSS and Square match." : `Square shows ${money(Math.abs(cardDiff!))} ${cardDiff! > 0 ? "more" : "less"} than BOSS.`}
              </p>
              {data.square.payouts.length > 0 && (
                <p className="small">Deposits arriving this day: {data.square.payouts.map((p) => `${money(p.amount)} (${p.status.toLowerCase()})`).join(", ")}. Deposits are after Square's fees and can cover more than one day.</p>
              )}
            </>
          ) : (
            <p className="small muted">{data.squareError ? `Couldn't reach Square: ${data.squareError}` : "Square isn't set up, so there's nothing to compare."}</p>
          )}
        </div>

        <div className="card">
          <h2>Sales</h2>
          <Row label={`Sales (${s.sales.count}${s.sales.manual_count ? `, ${s.sales.manual_count} manual` : ""})`} value={s.sales.total} strong />
          <Row label="Discounts given" value={s.sales.discounts} />
          <Row label="Sales tax collected" value={s.sales.tax} />
          <Row label="Taxable sales" value={s.taxable.taxable} />
          <Row label="Tax-exempt sales" value={s.taxable.exempt} />
          {s.voided.count > 0 && <Row label={`Voided (${s.voided.count})`} value={s.voided.total} />}
          {s.giftCardsSold > 0 && <Row label="Gift cards sold (included above; not sales)" value={s.giftCardsSold} />}
          <h3>By payment</h3>
          {s.tenders.map((t) => (
            <Row key={t.kind + t.manual} label={`${TENDER_LABEL[t.kind] ?? t.kind}${t.manual ? " (manual)" : ""} · ${t.count}`} value={t.amount} />
          ))}
          <h3>By product type</h3>
          {s.byType.map((t) => (
            <Row key={t.product_type} label={`${t.product_type} · ${t.quantity}`} value={t.net} />
          ))}
        </div>

        <div className="card">
          <h2>Comps</h2>
          {s.comps.length ? (
            <>
              {s.comps.map((c) => (
                <div key={c.sale_id} className="row between">
                  <span>
                    <Link to={`/sales/${c.sale_id}`}>{c.number}</Link> {c.note} <span className="muted small">· {c.staff_name}</span>
                  </span>
                  <span>{money(c.amount)}</span>
                </div>
              ))}
              <Row label="Total comped" value={s.compTotal} strong />
            </>
          ) : (
            <p className="muted">No comps.</p>
          )}
        </div>
      </div>

      {data.closed ? (
        <div className="card">
          <p>
            Closed by {data.closed.closed_by_name}, {new Date(data.closed.closed_at).toLocaleString()}
            {data.closed.notes ? `: ${data.closed.notes}` : "."}
          </p>
          {staff.is_manager && (
            <button
              className="link"
              onClick={async () => {
                if (!confirm(`Reopen ${s.date}? Sales and voids are allowed again until it's closed.`)) return;
                await del(`/api/close/${s.date}`);
                reload();
                history.reload();
              }}
            >
              Reopen this day
            </button>
          )}
        </div>
      ) : (
        <div className="card row wrap">
          <label className="grow">
            Notes (optional)
            <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. $1 short, checked twice" />
          </label>
          <button className="primary" disabled={countedCents === null || s.openSales > 0} onClick={close}>
            Close {s.date === data.today ? "today" : s.date}
          </button>
        </div>
      )}

      {history.data && history.data.closes.length > 0 && (
        <div className="card">
          <h2>Recent closes</h2>
          <table className="compact">
            <tbody>
              {history.data.closes.slice(0, 14).map((c) => (
                <tr key={c.business_date}>
                  <td>
                    <Link to={`/close?date=${c.business_date}`}>{c.business_date}</Link>
                  </td>
                  <td className="num">{c.sales_count} sales</td>
                  <td className={`num ${c.over_short === 0 ? "ok" : "error"}`}>{c.over_short === 0 ? "balanced" : `${c.over_short > 0 ? "+" : "−"}${money(Math.abs(c.over_short))}`}</td>
                  <td className="muted small">{c.closed_by_name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Row({ label, value, strong, cls }: { label: string; value: number; strong?: boolean; cls?: string }) {
  return (
    <div className={`row between ${cls ?? ""}`}>
      <span>{label}</span>
      {strong ? <b>{money(value)}</b> : <span>{money(value)}</span>}
    </div>
  );
}
