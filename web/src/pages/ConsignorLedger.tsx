import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { money, parseMoney, post } from "../api.ts";
import { useData } from "../hooks.ts";

interface Entry {
  id: number;
  at: string;
  kind: "sale" | "return_reversal" | "payout" | "adjustment";
  gross_sale: number | null;
  amount: number;
  note: string | null;
  txn_id: number | null;
  number: string | null;
  sku: string | null;
  item_id: number | null;
}

const KIND: Record<string, string> = { sale: "Sale", return_reversal: "Reversed", payout: "Paid out", adjustment: "Adjustment" };

export function ConsignorLedgerPage() {
  const id = Number(useParams().id);
  const { data, error, reload } = useData<{ consignor: { name: string; default_split_pct: number; payout_notes: string | null }; entries: Entry[]; balance: number }>(`/api/consignors/${id}/ledger`);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;

  const pay = async () => {
    const c = parseMoney(amount);
    if (!c) return;
    if (!confirm(`Record a payment of ${money(c)} to ${data.consignor.name}? This only records it; pay them the usual way.`)) return;
    try {
      await post(`/api/consignors/${id}/payouts`, { amount: c, note: note || null });
      setAmount("");
      setNote("");
      setMsg("Payment recorded.");
      reload();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  return (
    <>
      <p>
        <Link to="/consignors">← Consignors</Link>
      </p>
      <h1>{data.consignor.name}</h1>
      <p>
        Owed now: <b>{money(data.balance)}</b> <span className="muted">· their share {Number(data.consignor.default_split_pct)}%</span>
        {data.consignor.payout_notes && <span className="muted"> · {data.consignor.payout_notes}</span>}
      </p>
      <div className="card row wrap">
        <strong className="wide">Record a payout</strong>
        <label>
          Amount paid ($)
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={(data.balance / 100).toFixed(2)} />
        </label>
        <label className="grow">
          Note
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Check #1021, January" />
        </label>
        <button className="primary" disabled={!parseMoney(amount)} onClick={pay}>
          Record payout
        </button>
        {msg && <span className="small">{msg}</span>}
      </div>
      <table className="compact">
        <thead>
          <tr>
            <th>Date</th>
            <th>What</th>
            <th>Detail</th>
            <th className="num">Sale price</th>
            <th className="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {data.entries.map((e) => (
            <tr key={e.id}>
              <td>{new Date(e.at).toLocaleDateString()}</td>
              <td>{KIND[e.kind] ?? e.kind}</td>
              <td>
                {e.txn_id && e.number && e.kind !== "payout" ? <Link to={`/sales/${e.txn_id}`}>{e.number}</Link> : null} {e.note}
              </td>
              <td className="num">{e.gross_sale === null ? "" : money(e.gross_sale)}</td>
              <td className={`num ${e.amount < 0 ? "muted" : ""}`}>{money(e.amount)}</td>
            </tr>
          ))}
          {!data.entries.length && (
            <tr>
              <td colSpan={5} className="muted">
                Nothing yet. Each sale of their books adds their share here.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  );
}
