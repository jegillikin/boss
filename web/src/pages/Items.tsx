import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { conditionLabel, money, type Consignor, type Item, type Location } from "../api.ts";
import { useData } from "../hooks.ts";
import { LabelExport } from "./Batch.tsx";

export function ItemsPage() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const status = params.get("status") ?? "";
  const locationId = params.get("location_id") ?? "";
  const consignorId = params.get("consignor_id") ?? "";
  const locations = useData<{ locations: Location[] }>("/api/locations").data?.locations ?? [];
  const consignors = useData<{ consignors: Consignor[] }>("/api/consignors").data?.consignors ?? [];
  const [selected, setSelected] = useState<number[]>([]);

  // Search as you type, a moment after typing stops.
  useEffect(() => {
    const t = setTimeout(() => {
      const next = new URLSearchParams(params);
      if (q) next.set("q", q);
      else next.delete("q");
      if (next.toString() !== params.toString()) setParams(next, { replace: true });
    }, 250);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  const { data, error, reload } = useData<{ items: Item[]; total: number }>(`/api/items?${params.toString()}`);
  const setFilter = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next);
  };
  const toggle = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <>
      <div className="row between">
        <h1>Items</h1>
        <Link to="/items/new" className="button">
          Add item by hand
        </Link>
      </div>
      <form
        className="card row wrap"
        onSubmit={(e) => {
          e.preventDefault();
          const next = new URLSearchParams(params);
          if (q) next.set("q", q);
          else next.delete("q");
          setParams(next, { replace: true });
          reload();
        }}
      >
        <input className="grow" autoFocus placeholder="Search books already in BOSS: title, author, ISBN or SKU" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="primary">Search</button>
        <select value={status} onChange={(e) => setFilter("status", e.target.value)} aria-label="Status">
          <option value="">In stock and held</option>
          <option value="draft">Drafts</option>
          <option value="sold">Sold</option>
          <option value="removed">Removed</option>
        </select>
        <select value={locationId} onChange={(e) => setFilter("location_id", e.target.value)} aria-label="Location">
          <option value="">Any location</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
              {l.active ? "" : " (retired)"}
            </option>
          ))}
          <option value="none">No location set</option>
        </select>
        {consignors.length > 0 && (
          <select value={consignorId} onChange={(e) => setFilter("consignor_id", e.target.value)} aria-label="Consignor">
            <option value="">Any owner</option>
            {consignors.map((c) => (
              <option key={c.id} value={c.id}>
                Consigned: {c.name}
              </option>
            ))}
          </select>
        )}
      </form>
      {error && <p className="error">{error}</p>}
      {data && <p className="muted">{data.total} item{data.total === 1 ? "" : "s"}{data.total > data.items.length ? `, showing ${data.items.length}` : ""}</p>}
      <table className="items">
        <thead>
          <tr>
            <th></th>
            <th>SKU</th>
            <th>Title</th>
            <th>Type</th>
            <th>Condition</th>
            <th>Location</th>
            <th className="num">Qty</th>
            <th className="num">Price</th>
          </tr>
        </thead>
        <tbody>
          {data && !data.items.length && (
            <tr>
              <td colSpan={8} className="muted">
                {params.get("q") ? `Nothing in BOSS matches "${params.get("q")}".` : "Nothing here yet."} Items lists books already added to BOSS{status ? "" : " and committed"}. To add books, scan them in{" "}
                <Link to="/intake">Intake</Link> (choose the consignor in the scan bar for consigned books), or use <Link to="/items/new">Add item by hand</Link>.
              </td>
            </tr>
          )}
          {data?.items.map((it) => (
            <tr key={it.id}>
              <td>
                <input type="checkbox" checked={selected.includes(it.id)} onChange={() => toggle(it.id)} aria-label={`Select ${it.sku}`} />
              </td>
              <td className="mono">
                <Link to={`/items/${it.id}`}>{it.sku}</Link>
              </td>
              <td>
                {it.display_title}
                <div className="muted small">{[it.authors?.join(", "), it.format, it.pub_year].filter(Boolean).join(" · ")}</div>
              </td>
              <td>
                {it.product_type}
                {it.consignor_name && <div className="badge">{it.consignor_name}</div>}
              </td>
              <td>{conditionLabel(it.condition)}</td>
              <td>{it.location_name}</td>
              <td className="num">{it.quantity}</td>
              <td className="num">{money(it.price)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {selected.length > 0 && (
        <>
          <p>
            {selected.length} selected{" "}
            <button className="link" onClick={() => setSelected([])}>
              Clear
            </button>
          </p>
          <LabelExport ids={selected} />
        </>
      )}
    </>
  );
}
