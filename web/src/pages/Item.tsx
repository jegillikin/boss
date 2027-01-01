import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { CONDITIONS, FLAG_LABELS, money, parseMoney, patch, post, type Consignor, type Item, type Location, type ProductType } from "../api.ts";
import { can, useStaff } from "../App.tsx";
import { useData } from "../hooks.ts";
import { LabelExport } from "./Batch.tsx";

interface Quote {
  id: number;
  source: string;
  offer_count: number;
  offers: { source: string; priceCents: number; shippingCents: number; condition: string }[];
  basis: string;
  suggested_price: number | null;
  fetched_at: string;
}

export function ItemPage() {
  const id = Number(useParams().id);
  const staff = useStaff();
  const { data, error, setData } = useData<{ item: Item; quotes: Quote[]; photos: { id: number; path: string }[] }>(`/api/items/${id}`);
  const types = useData<{ productTypes: ProductType[] }>("/api/product-types").data?.productTypes ?? [];
  const consignors = useData<{ consignors: Consignor[] }>(can(staff, "inventory") ? "/api/consignors" : null).data?.consignors ?? [];
  const locations = useData<{ locations: Location[] }>("/api/locations").data?.locations ?? [];
  const editable = can(staff, "inventory") && !!data && data.item.status !== "sold";

  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const { item } = data;
  const onSaved = (next: Item) => setData({ ...data, item: next });

  const upload = async (f: File) => {
    const fd = new FormData();
    fd.append("photo", f);
    const r = await post<{ item: Item }>(`/api/items/${item.id}/photos`, fd);
    onSaved(r.item);
  };

  return (
    <>
      <p>
        {item.intake_batch_id ? <Link to={`/intake/${item.intake_batch_id}`}>← Batch {item.intake_batch_id}</Link> : <Link to="/items">← Items</Link>}
      </p>
      <div className="row top-align">
        {item.cover && <img className="cover" src={item.cover} alt="" />}
        <div className="grow">
          <h1>
            <span className="mono">{item.sku}</span> {item.display_title}
          </h1>
          <p className="muted">
            {[item.authors?.join(", "), item.publisher, item.pub_year, item.binding ?? item.format, item.isbn13].filter(Boolean).join(" · ")}
          </p>
          <p>
            <span className="badge">{item.tracks_inventory ? item.status.replace("_", " ") : "on the café menu"}</span> <span className="badge">{item.product_type}</span>
            {item.pricing_flags.map((f) => (
              <span key={f} className="badge">
                {FLAG_LABELS[f] ?? f}
              </span>
            ))}
          </p>
        </div>
      </div>

      <ItemForm item={item} types={types} consignors={consignors} locations={locations} editable={editable} onSaved={onSaved} />
      {editable && item.work_id && <WorkForm item={item} onSaved={onSaved} />}
      {item.tracks_inventory && can(staff, "inventory") && <LabelExport ids={[item.id]} single />}

      {editable && item.tracks_inventory && (
        <div className="card">
          <h2>Photos</h2>
          <div className="row wrap">
            {data.photos.map((p) => (
              <img key={p.id} className="photo" src={p.path} alt="" />
            ))}
          </div>
          <input type="file" accept="image/*" capture="environment" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        </div>
      )}

      {data.quotes.length > 0 && (
        <div className="card">
          <h2>Price lookups</h2>
          {data.quotes.map((q) => (
            <details key={q.id}>
              <summary>
                {new Date(q.fetched_at).toLocaleString()}: {q.offer_count} offers ({q.source}), suggested {money(q.suggested_price) || "none"} ({q.basis.replace("_", " ")})
              </summary>
              <table className="compact">
                <tbody>
                  {q.offers
                    .slice()
                    .sort((a, b) => a.priceCents + a.shippingCents - (b.priceCents + b.shippingCents))
                    .map((o, i) => (
                      <tr key={i}>
                        <td>{o.source}</td>
                        <td>{o.condition.replace("_", " ")}</td>
                        <td className="num">{money(o.priceCents)}</td>
                        <td className="num muted">+ {money(o.shippingCents)} ship</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </details>
          ))}
        </div>
      )}
    </>
  );
}

function ItemForm({ item, types, consignors, locations, editable, onSaved }: { item: Item; types: ProductType[]; consignors: Consignor[]; locations: Location[]; editable: boolean; onSaved: (i: Item) => void }) {
  const [f, setF] = useState(() => toForm(item));
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => setF(toForm(item)), [item]);
  const set = (k: keyof ReturnType<typeof toForm>, v: string | boolean) => setF((x) => ({ ...x, [k]: v }));
  // Which fields apply depends on the type chosen: café items are menu entries (no stock fields);
  // condition and edition details are for books.
  const type = types.find((t) => String(t.id) === f.product_type_id);
  const tracked = type ? type.tracks_inventory : item.tracks_inventory;
  const bookish = type ? type.is_book : item.is_book;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const price = parseMoney(f.price);
    if (Number.isNaN(price)) return setMsg("Price doesn't look like an amount.");
    const body: Record<string, unknown> = {
      product_type_id: Number(f.product_type_id),
      taxable_override: f.taxable === "default" ? null : f.taxable === "yes",
      cost: parseMoney(f.cost),
    };
    if (tracked) {
      Object.assign(body, {
        location_id: f.location_id ? Number(f.location_id) : null,
        quantity: Number(f.quantity) || 0,
        consignor_id: f.consignor_id ? Number(f.consignor_id) : null,
        consignor_split_pct: f.consignor_split_pct ? Number(f.consignor_split_pct) : null,
      });
    }
    if (tracked && bookish) {
      Object.assign(body, {
        condition: f.condition || null,
        condition_notes: f.condition_notes,
        signed: f.signed,
        first_edition: f.first_edition,
        rare: f.rare,
      });
    }
    if (price !== item.price) body.price = price;
    if (!item.work_id) body.name = f.name;
    try {
      const { item: next } = await patch<{ item: Item }>(`/api/items/${item.id}`, body);
      onSaved(next);
      setMsg("Saved.");
    } catch (err) {
      setMsg((err as Error).message);
    }
  };

  return (
    <form className="card grid" onSubmit={submit}>
      {!item.work_id && (
        <label className="wide">
          Name
          <input value={f.name} disabled={!editable} onChange={(e) => set("name", e.target.value)} />
        </label>
      )}
      <label>
        Price
        <input inputMode="decimal" value={f.price} disabled={!editable} onChange={(e) => set("price", e.target.value)} />
        {bookish && (
        <span className="small muted">
          Suggested {money(item.suggested_price) || "none"}
          {item.price_overridden && editable && item.suggested_price !== null && (
            <>
              {" · "}
              <button type="button" className="link" onClick={() => patch<{ item: Item }>(`/api/items/${item.id}`, { price: null }).then((r) => onSaved(r.item))}>
                use it
              </button>
            </>
          )}
        </span>
        )}
      </label>
      {tracked && bookish && (
      <label>
        Condition
        <select value={f.condition} disabled={!editable} onChange={(e) => set("condition", e.target.value)}>
          <option value="">—</option>
          {CONDITIONS.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      )}
      <label>
        Type
        <select value={f.product_type_id} disabled={!editable} onChange={(e) => set("product_type_id", e.target.value)}>
          {types.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Sales tax
        <select value={f.taxable} disabled={!editable} onChange={(e) => set("taxable", e.target.value)}>
          <option value="default">Type default ({item.taxable_default ? "taxed" : "not taxed"})</option>
          <option value="yes">Taxed</option>
          <option value="no">Not taxed</option>
        </select>
      </label>
      {tracked && (
      <label>
        Location
        <select value={f.location_id} disabled={!editable} onChange={(e) => set("location_id", e.target.value)}>
          <option value="">—</option>
          {locations
            .filter((l) => l.active || String(l.id) === f.location_id)
            .map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
        </select>
      </label>
      )}
      {tracked && (
      <label>
        Quantity
        <input inputMode="numeric" value={f.quantity} disabled={!editable} onChange={(e) => set("quantity", e.target.value)} />
      </label>
      )}
      <label>
        Cost
        <input inputMode="decimal" value={f.cost} disabled={!editable} onChange={(e) => set("cost", e.target.value)} />
      </label>
      {tracked && (
      <label>
        Consignor
        <select value={f.consignor_id} disabled={!editable} onChange={(e) => set("consignor_id", e.target.value)}>
          <option value="">None (store stock)</option>
          {consignors.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      )}
      {tracked && f.consignor_id && (
        <label>
          Consignor's share %
          <input inputMode="numeric" value={f.consignor_split_pct} disabled={!editable} onChange={(e) => set("consignor_split_pct", e.target.value)} />
        </label>
      )}
      {tracked && bookish && (
      <>
      <label className="wide">
        Condition notes
        <textarea value={f.condition_notes} disabled={!editable} onChange={(e) => set("condition_notes", e.target.value)} />
      </label>
      <div className="wide row wrap">
        <label className="check">
          <input type="checkbox" checked={f.signed} disabled={!editable} onChange={(e) => set("signed", e.target.checked)} /> Signed
        </label>
        <label className="check">
          <input type="checkbox" checked={f.first_edition} disabled={!editable} onChange={(e) => set("first_edition", e.target.checked)} /> First edition
        </label>
        <label className="check">
          <input type="checkbox" checked={f.rare} disabled={!editable} onChange={(e) => set("rare", e.target.checked)} /> Rare (price by hand)
        </label>
      </div>
      </>
      )}
      {!tracked && <p className="wide muted small">Café items are sold by SKU from the menu, so they have no condition, location, quantity or consignor.</p>}
      {editable && (
        <div className="wide row">
          <button className="primary">Save</button>
          {msg && <span className={msg === "Saved." ? "ok" : "error"}>{msg}</span>}
        </div>
      )}
    </form>
  );
}

function toForm(i: Item) {
  return {
    name: i.name ?? "",
    price: i.price === null ? "" : (i.price / 100).toFixed(2),
    cost: i.cost === null ? "" : (i.cost / 100).toFixed(2),
    condition: i.condition ?? "",
    condition_notes: i.condition_notes ?? "",
    signed: i.signed,
    first_edition: i.first_edition,
    rare: i.rare,
    location_id: i.location_id ? String(i.location_id) : "",
    quantity: String(i.quantity),
    product_type_id: String(i.product_type_id),
    consignor_id: i.consignor_id ? String(i.consignor_id) : "",
    consignor_split_pct: i.consignor_split_pct === null ? "" : String(i.consignor_split_pct),
    taxable: i.taxable_override === null ? "default" : i.taxable_override ? "yes" : "no",
  };
}

/** Title record (shared by every copy of this title). */
function WorkForm({ item, onSaved }: { item: Item; onSaved: (i: Item) => void }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(item.title ?? "");
  const [authors, setAuthors] = useState(item.authors?.join("; ") ?? "");
  const [publisher, setPublisher] = useState(item.publisher ?? "");
  const [year, setYear] = useState(item.pub_year ? String(item.pub_year) : "");
  const [format, setFormat] = useState<string>(item.format ?? "");
  const [msg, setMsg] = useState<string | null>(null);
  if (!open)
    return (
      <p>
        <button className="link" onClick={() => setOpen(true)}>
          Edit title details (shared by every copy)
        </button>
      </p>
    );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const { item: next } = await patch<{ item: Item }>(`/api/items/${item.id}`, {
        work: {
          title,
          authors: authors.split(/[;]/).map((s) => s.trim()).filter(Boolean),
          publisher: publisher || null,
          pub_year: year ? Number(year) : null,
          format: format || null,
        },
      });
      onSaved(next);
      setMsg("Saved.");
    } catch (err) {
      setMsg((err as Error).message);
    }
  };
  return (
    <form className="card grid" onSubmit={submit}>
      <label className="wide">
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} required />
      </label>
      <label className="wide">
        Authors (separate with ;)
        <input value={authors} onChange={(e) => setAuthors(e.target.value)} />
      </label>
      <label>
        Publisher
        <input value={publisher} onChange={(e) => setPublisher(e.target.value)} />
      </label>
      <label>
        Year
        <input inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value)} />
      </label>
      <label>
        Format (sets the minimum price)
        <select value={format} onChange={(e) => setFormat(e.target.value)}>
          <option value="">Unknown</option>
          <option value="paperback">Paperback</option>
          <option value="hardcover">Hardcover</option>
          <option value="other">Other</option>
        </select>
      </label>
      <div className="wide row">
        <button className="primary">Save title details</button>
        {msg && <span className={msg === "Saved." ? "ok" : "error"}>{msg}</span>}
      </div>
    </form>
  );
}
