import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { conditionLabel, money, type Consignor, type Item, type Location } from "../api.ts";
import { useData } from "../hooks.ts";
import { GenreFlag, useCategories } from "../genre.tsx";
import { LabelExport } from "./Batch.tsx";

export function ItemsPage() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const cafe = params.get("view") === "cafe";
  const status = params.get("status") ?? "";
  const locationId = params.get("location_id") ?? "";
  const consignorId = params.get("consignor_id") ?? "";
  const categoryId = params.get("category_id") ?? "";
  const genreReview = params.get("genre_review") ?? "";
  const categories = useCategories();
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
  const setView = (view: "" | "cafe") => {
    setSelected([]);
    setParams(view ? { view } : {});
    setQ("");
  };
  const toggle = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const next = new URLSearchParams(params);
    if (q) next.set("q", q);
    else next.delete("q");
    setParams(next, { replace: true });
    reload();
  };

  return (
    <>
      <div className="row between wrap">
        <h1>Items</h1>
        <Link to={cafe ? "/items/new?kind=cafe" : "/items/new"} className="button">
          {cafe ? "Add café item" : "Add item by hand"}
        </Link>
      </div>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={!cafe} className={!cafe ? "on" : ""} onClick={() => setView("")}>
          Inventory
        </button>
        <button role="tab" aria-selected={cafe} className={cafe ? "on" : ""} onClick={() => setView("cafe")}>
          Café menu
        </button>
      </div>

      <form className="card filters" onSubmit={submit}>
        <div className="row search">
          <input
            autoFocus
            placeholder={cafe ? "Search the café menu" : "Search books already in BOSS: title, author, ISBN or SKU"}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <button className="primary">Search</button>
        </div>
        {!cafe && (
          <div className="row wrap">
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
            <select value={categoryId} onChange={(e) => setFilter("category_id", e.target.value)} aria-label="Genre">
              <option value="">Any genre</option>
              {[...new Set(categories.map((c) => c.grp))].map((g) => (
                <optgroup key={g} label={g}>
                  {categories
                    .filter((c) => c.grp === g)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </optgroup>
              ))}
              <option value="none">Books with no genre</option>
            </select>
            <label className="check small">
              <input type="checkbox" checked={genreReview === "1"} onChange={(e) => setFilter("genre_review", e.target.checked ? "1" : "")} /> Genre to check
            </label>
          </div>
        )}
      </form>

      {error && <p className="error">{error}</p>}
      {data && (
        <p className="muted">
          {data.total} {cafe ? "menu item" : "item"}
          {data.total === 1 ? "" : "s"}
          {data.total > data.items.length ? `, showing ${data.items.length}` : ""}
        </p>
      )}

      <table className={`list ${cafe ? "cafe" : ""}`}>
        <thead>
          <tr>
            {!cafe && <th className="c-check"></th>}
            <th className="c-sku">SKU</th>
            <th className="c-title">{cafe ? "Name" : "Title"}</th>
            <th className="c-type">Type</th>
            {!cafe && <th className="c-cond">Condition</th>}
            {!cafe && <th className="c-loc">Location</th>}
            {!cafe && <th className="c-qty num">Qty</th>}
            <th className="c-price num">Price</th>
          </tr>
        </thead>
        <tbody>
          {data && !data.items.length && (
            <tr className="empty">
              <td colSpan={8} className="muted">
                {params.get("q") ? `Nothing matches "${params.get("q")}". ` : "Nothing here yet. "}
                {cafe ? (
                  <>
                    Add drinks and food with <Link to="/items/new?kind=cafe">Add café item</Link>.
                  </>
                ) : (
                  <>
                    Items lists books already added to BOSS{status ? "" : " and committed"}. To add books, scan them in <Link to="/intake">Intake</Link>, or use{" "}
                    <Link to="/items/new">Add item by hand</Link>.
                  </>
                )}
              </td>
            </tr>
          )}
          {data?.items.map((it) => (
            <tr key={it.id}>
              {!cafe && (
                <td className="c-check">
                  <input type="checkbox" checked={selected.includes(it.id)} onChange={() => toggle(it.id)} aria-label={`Select ${it.sku}`} />
                </td>
              )}
              <td className="c-sku mono">
                <Link to={`/items/${it.id}`}>{it.sku}</Link>
              </td>
              <td className="c-title">
                <Link to={`/items/${it.id}`} className="plain">
                  {it.display_title}
                </Link>
                {!cafe && [it.authors?.join(", "), it.format, it.pub_year, it.category_name].some(Boolean) && (
                  <div className="muted small">{[it.authors?.join(", "), it.format, it.pub_year, it.category_name].filter(Boolean).join(" · ")}</div>
                )}
                {!cafe && <GenreFlag item={it} />}
              </td>
              <td className="c-type">
                {it.product_type}
                {it.consignor_name && <span className="badge">{it.consignor_name}</span>}
              </td>
              {!cafe && <td className="c-cond">{conditionLabel(it.condition)}</td>}
              {!cafe && <td className="c-loc">{it.location_name}</td>}
              {!cafe && (
                <td className="c-qty num" data-label="Qty">
                  {it.quantity}
                </td>
              )}
              <td className="c-price num">{money(it.price)}</td>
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
