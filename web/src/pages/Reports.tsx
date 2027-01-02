import { Link, useSearchParams } from "react-router-dom";
import { money } from "../api.ts";
import { useStaff } from "../App.tsx";
import { useData } from "../hooks.ts";

const REPORTS = [
  { key: "sales", label: "Sales", manager: false },
  { key: "tax", label: "Sales tax", manager: false },
  { key: "comps", label: "Comps", manager: false },
  { key: "overrides", label: "Overrides and discounts", manager: false },
  { key: "consignment", label: "Consignment", manager: true },
] as const;

type Row = Record<string, string | number | null>;

export function ReportsPage() {
  const staff = useStaff();
  const [params, setParams] = useSearchParams();
  const which = params.get("r") ?? "sales";
  const today = new Date().toLocaleDateString("en-CA");
  const month = params.get("month") ?? today.slice(0, 7);
  const from = params.get("from") ?? today.slice(0, 8) + "01";
  const to = params.get("to") ?? today;
  const qs = which === "tax" ? `month=${month}` : `from=${from}&to=${to}`;
  const { data, error } = useData<{ rows: Row[]; totals?: Record<string, number>; total?: number }>(`/api/reports/${which}?${qs}`);
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    n.set(k, v);
    setParams(n);
  };

  return (
    <>
      <h1>Reports</h1>
      <div className="tabs">
        {REPORTS.filter((r) => !r.manager || staff.is_manager).map((r) => (
          <button key={r.key} className={which === r.key ? "primary" : ""} onClick={() => set("r", r.key)}>
            {r.label}
          </button>
        ))}
      </div>
      <div className="row wrap">
        {which === "tax" ? (
          <label>
            Month <input type="month" value={month} onChange={(e) => set("month", e.target.value)} />
          </label>
        ) : (
          <>
            <label>
              From <input type="date" value={from} onChange={(e) => set("from", e.target.value)} />
            </label>
            <label>
              To <input type="date" value={to} onChange={(e) => set("to", e.target.value)} />
            </label>
          </>
        )}
        <a className="button" href={`/api/reports/${which}?${qs}&format=csv`}>
          Download CSV
        </a>
      </div>
      {error && <p className="error">{error}</p>}
      {data && <ReportTable which={which} data={data} />}
    </>
  );
}

const COLS: Record<string, [string, string, "money" | "text" | "num"][]> = {
  sales: [
    ["date", "Date", "text"],
    ["sale", "Sale", "text"],
    ["description", "Item", "text"],
    ["product_type", "Type", "text"],
    ["quantity", "Qty", "num"],
    ["discount", "Discount", "money"],
    ["net", "Net", "money"],
    ["tax", "Tax", "money"],
    ["paid_by", "Paid by", "text"],
  ],
  tax: [
    ["date", "Date", "text"],
    ["taxable_sales", "Taxable sales", "money"],
    ["exempt_sales", "Exempt sales", "money"],
    ["tax_collected", "Tax collected", "money"],
    ["tax_on_comped_sales", "Tax on comped sales", "money"],
  ],
  comps: [
    ["date", "Date", "text"],
    ["sale", "Sale", "text"],
    ["amount", "Comped", "money"],
    ["reason", "Reason", "text"],
    ["items", "Items", "text"],
    ["staff", "By", "text"],
  ],
  overrides: [
    ["date", "Date", "text"],
    ["sale", "Sale", "text"],
    ["field", "What", "text"],
    ["description", "Line", "text"],
    ["old_value", "Before", "money"],
    ["new_value", "After", "money"],
    ["reason", "Reason", "text"],
    ["staff", "By", "text"],
  ],
  consignment: [
    ["name", "Consignor", "text"],
    ["sales", "Sales", "money"],
    ["share", "Their share", "money"],
    ["paid", "Paid out", "money"],
    ["owed_now", "Owed now", "money"],
  ],
};

const FIELD_WORDS: Record<string, string> = { price: "Price", line_discount: "Line discount", cart_discount: "Sale discount" };

function ReportTable({ which, data }: { which: string; data: { rows: Row[]; totals?: Record<string, number>; total?: number } }) {
  const cols = COLS[which] ?? [];
  const cell = (r: Row, key: string, kind: string) => {
    const v = r[key];
    if (kind === "money") return v === null || v === undefined ? "" : money(Number(v));
    if (key === "sale" && r.sale_id) return <Link to={`/sales/${r.sale_id}`}>{String(v)}</Link>;
    if (key === "name" && r.id) return <Link to={`/consignors/${r.id}`}>{String(v)}</Link>;
    if (key === "field") return FIELD_WORDS[String(v)] ?? String(v);
    return v === null ? "" : String(v);
  };
  return (
    <>
      {which === "tax" && data.totals && (
        <div className="card">
          <p>
            Taxable sales <b>{money(data.totals.taxable_sales)}</b> · Exempt <b>{money(data.totals.exempt_sales)}</b> · Tax collected <b>{money(data.totals.tax_collected)}</b>
          </p>
          {data.totals.tax_on_comped_sales > 0 && (
            <p className="small muted">
              {money(data.totals.tax_on_comped_sales)} of the tax is on comped sales, where no money was collected. Ask your accountant how to report those.
            </p>
          )}
        </div>
      )}
      {which === "comps" && data.total !== undefined && (
        <p className="card">
          Total comped: <b>{money(data.total)}</b> on {data.rows.length} sale{data.rows.length === 1 ? "" : "s"}
        </p>
      )}
      {which === "sales" && data.totals && (
        <p className="card">
          Net <b>{money(data.totals.net)}</b> · Discounts {money(data.totals.discount)} · Tax {money(data.totals.tax)} · Consignor shares {money(data.totals.consignor_share)}
        </p>
      )}
      <div className="scroll-x">
        <table className="compact report">
          <thead>
            <tr>
              {cols.map(([k, label, kind]) => (
                <th key={k} className={kind === "text" ? "" : "num"}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r, i) => (
              <tr key={i}>
                {cols.map(([k, , kind]) => (
                  <td key={k} className={kind === "text" ? "" : "num"}>
                    {cell(r, k, kind)}
                  </td>
                ))}
              </tr>
            ))}
            {!data.rows.length && (
              <tr>
                <td colSpan={cols.length} className="muted">
                  Nothing in this range.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
