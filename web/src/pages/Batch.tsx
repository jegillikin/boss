import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import {
  ApiError,
  CONDITIONS,
  FLAG_LABELS,
  del,
  money,
  parseMoney,
  patch,
  post,
  type Batch,
  type Condition,
  type Consignor,
  type Item,
  type Location,
} from "../api.ts";
import { useData } from "../hooks.ts";
import { CameraScanner } from "../Scanner.tsx";
import { GenreFlag, GenreSelect, useCategories } from "../genre.tsx";
import type { Category } from "../api.ts";

interface BatchData {
  batch: Batch;
  items: Item[];
}

/** Sticky scan settings, remembered on this device between batches. */
function useSticky<T>(key: string, initial: T) {
  const [v, setV] = useState<T>(() => {
    try {
      const s = localStorage.getItem(`boss.${key}`);
      return s ? (JSON.parse(s) as T) : initial;
    } catch {
      return initial;
    }
  });
  const set = (x: T) => {
    setV(x);
    try {
      localStorage.setItem(`boss.${key}`, JSON.stringify(x));
    } catch {
      /* private mode */
    }
  };
  return [v, set] as const;
}

export function BatchPage() {
  const id = Number(useParams().id);
  const { data, error, reload, setData } = useData<BatchData>(`/api/batches/${id}`);
  const consignors = useData<{ consignors: Consignor[] }>("/api/consignors").data?.consignors.filter((c) => c.active) ?? [];
  const locations = useData<{ locations: Location[] }>("/api/locations").data?.locations.filter((l) => l.active) ?? [];
  const categories = useCategories();
  const committed = data?.batch.status === "committed" || data?.batch.status === "cancelled";
  const [sort, setSort] = useState<"scan" | "genre">("scan");
  const [renaming, setRenaming] = useState(false);

  // Refresh while lookups are running.
  useEffect(() => {
    if (!data?.batch.pending_count) return;
    const t = setInterval(reload, 2000);
    return () => clearInterval(t);
  }, [data?.batch.pending_count, reload]);

  const replaceItem = useCallback(
    (item: Item) => setData((d) => (d ? { ...d, items: d.items.map((i) => (i.id === item.id ? item : i)) } : d)),
    [setData],
  );

  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const { batch } = data;
  const items =
    sort === "genre"
      ? [...data.items].sort(
          (a, b) =>
            Number(b.category_review) - Number(a.category_review) ||
            (a.category_name ?? "~").localeCompare(b.category_name ?? "~") ||
            a.display_title.localeCompare(b.display_title),
        )
      : data.items;
  const when = (t: string | null) => (t ? new Date(t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "");

  const cancel = async () => {
    const drafts = batch.draft_count;
    const msg = drafts
      ? `Cancel "${batch.name}"? Its ${drafts} draft${drafts === 1 ? "" : "s"} will be discarded. This can't be undone.`
      : `Cancel "${batch.name}"? It has no drafts.`;
    if (!confirm(msg)) return;
    await post(`/api/batches/${id}/cancel`);
    reload();
  };

  return (
    <>
      <p>
        <Link to="/intake">← Intake</Link>
      </p>
      <div className="row between">
        {renaming ? (
          <RenameBatch batch={batch} onDone={() => (setRenaming(false), reload())} />
        ) : (
          <h1>
            {batch.name}{" "}
            {!committed && (
              <button className="link small" onClick={() => setRenaming(true)}>
                Rename
              </button>
            )}
          </h1>
        )}
        <span className="muted">
          {batch.item_count} items{batch.copy_count !== batch.item_count ? ` (${batch.copy_count} copies)` : ""} · {money(batch.draft_value)} in drafts
          {batch.pending_count ? ` · looking up ${batch.pending_count}…` : ""}
        </span>
      </div>
      <p className="muted small batch-who">
        Started by {batch.created_by_name}, {when(batch.started_at)}
        {batch.committed_at && ` · Committed by ${batch.committed_by_name ?? "—"}, ${when(batch.committed_at)}`}
        {batch.cancelled_at &&
          ` · Cancelled by ${batch.cancelled_by_name ?? "—"}, ${when(batch.cancelled_at)} (${batch.cancelled_drafts ?? 0} draft${batch.cancelled_drafts === 1 ? "" : "s"} discarded)`}
      </p>
      {batch.status === "cancelled" && <p className="card">This batch was cancelled. Anything committed from it before then is still in stock.</p>}

      {!committed && <ScanBar batchId={id} consignors={consignors} locations={locations} onAdded={reload} />}

      {data.items.length > 0 && <GenreSummary items={data.items} sort={sort} onSort={setSort} />}

      <table className="batch">
        <thead>
          <tr>
            <th></th>
            <th>SKU</th>
            <th>Title</th>
            <th>Condition</th>
            <th className="num">Qty</th>
            <th className="num">Price</th>
            <th>Market</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {items.map((it) => (
            <ItemRow key={it.id} item={it} categories={categories} editable={!committed && it.status === "draft"} onChange={replaceItem} onDeleted={reload} />
          ))}
          {!items.length && (
            <tr>
              <td colSpan={8} className="muted">
                {committed ? "No items." : "Scan a barcode to add the first book."}
              </td>
            </tr>
          )}
        </tbody>
      </table>

      <div className="row wrap">
        <LabelExport batchId={id} />
        {!committed && <CommitPanel batchId={id} items={data.items} pending={batch.pending_count} onDone={reload} />}
      </div>
      {!committed && (
        <p>
          <button className="link danger" onClick={cancel}>
            Cancel this batch
          </button>
        </p>
      )}
    </>
  );
}

function RenameBatch({ batch, onDone }: { batch: Batch; onDone: () => void }) {
  const [name, setName] = useState(batch.name ?? "");
  const [err, setErr] = useState<string | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await patch(`/api/batches/${batch.id}`, { name: name.trim() });
      onDone();
    } catch (x) {
      setErr((x as Error).message);
    }
  };
  return (
    <form className="row" onSubmit={save}>
      <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Batch name" autoFocus />
      <button className="primary" disabled={!name.trim()}>
        Save
      </button>
      <button type="button" className="link" onClick={onDone}>
        Cancel
      </button>
      {err && <span className="error small">{err}</span>}
    </form>
  );
}

/** Where this batch's books are headed, by genre cluster, and how many need a person's eye. */
function GenreSummary({ items, sort, onSort }: { items: Item[]; sort: "scan" | "genre"; onSort: (s: "scan" | "genre") => void }) {
  const books = items.filter((i) => i.is_book);
  if (!books.length) return null;
  const counts = new Map<string, number>();
  for (const b of books) counts.set(b.category_name ?? "No genre yet", (counts.get(b.category_name ?? "No genre yet") ?? 0) + b.quantity);
  const review = books.filter((b) => b.category_review).length;
  return (
    <div className="card genre-summary">
      <div className="row between">
        <strong>By genre</strong>
        <label className="small">
          Sort{" "}
          <select value={sort} onChange={(e) => onSort(e.target.value as "scan" | "genre")}>
            <option value="scan">Newest scan first</option>
            <option value="genre">By genre (checks first)</option>
          </select>
        </label>
      </div>
      <div className="chips">
        {review > 0 && <span className="badge warn-badge">{review} to check</span>}
        {[...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([name, n]) => (
            <span key={name} className="chip">
              {name} <b>{n}</b>
            </span>
          ))}
      </div>
    </div>
  );
}

function ScanBar({ batchId, consignors, locations, onAdded }: { batchId: number; consignors: Consignor[]; locations: Location[]; onAdded: () => void }) {
  const [code, setCode] = useState("");
  const [condition, setCondition] = useSticky<Condition>("condition", "good");
  const [locationId, setLocationId] = useSticky<string>("location", "");
  const [qty, setQty] = useState("1");
  const [consignorId, setConsignorId] = useState<string>("");
  const [camera, setCamera] = useState(false);
  const [message, setMessage] = useState<{ text: string; kind: "ok" | "error"; force?: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const scan = async (raw: string, force = false) => {
    const c = raw.trim();
    if (!c) return;
    try {
      const { item } = await post<{ item: Item }>(`/api/batches/${batchId}/scan`, {
        code: c,
        condition,
        location_id: locationId && locations.some((l) => String(l.id) === locationId) ? Number(locationId) : null,
        quantity: Math.max(1, Number(qty) || 1),
        consignor_id: consignorId ? Number(consignorId) : null,
        force,
      });
      setQty("1");
      setMessage({ text: `Added ${item.sku}${item.quantity > 1 ? ` ×${item.quantity}` : ""}${item.title && !item.title.startsWith("ISBN ") ? `: ${item.title}` : ""}`, kind: "ok" });
      onAdded();
    } catch (e) {
      const err = e as ApiError;
      setMessage({ text: err.message, kind: "error", force: err.status === 422 ? c : undefined });
    } finally {
      setCode("");
      input.current?.focus();
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    scan(code);
  };

  return (
    <div className="card scanbar">
      <form className="row wrap" onSubmit={submit}>
        <input
          ref={input}
          className="scan"
          inputMode="numeric"
          autoFocus
          placeholder="Scan or type an ISBN, then Enter"
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <select value={condition} onChange={(e) => setCondition(e.target.value as Condition)} aria-label="Condition">
          {CONDITIONS.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
        <select value={locationId} onChange={(e) => setLocationId(e.target.value)} aria-label="Location">
          <option value="">No location</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <label className="check" title="Copies of this book. Goes back to 1 after each scan.">
          Qty
          <input className="short" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ""))} aria-label="Quantity" />
        </label>
        <select value={consignorId} onChange={(e) => setConsignorId(e.target.value)} aria-label="Consignor">
          <option value="">Store stock</option>
          {consignors.map((c) => (
            <option key={c.id} value={c.id}>
              Consigned: {c.name}
            </option>
          ))}
        </select>
        <button type="submit" className="primary">
          Add
        </button>
        <button type="button" onClick={() => setCamera(!camera)}>
          {camera ? "Hide camera" : "Camera"}
        </button>
      </form>
      {message && (
        <p className={message.kind === "error" ? "error" : "ok"}>
          {message.text}{" "}
          {message.force && (
            <button className="link" onClick={() => scan(message.force!, true)}>
              Add it anyway and enter the book by hand
            </button>
          )}
        </p>
      )}
      {camera && <CameraScanner onCode={(c) => scan(c)} onClose={() => setCamera(false)} />}
      <p className="muted small">Condition, location and consignor stay set until you change them. Qty goes back to 1 after each scan.</p>
    </div>
  );
}

function PriceInput({ item, onSave, disabled }: { item: Item; onSave: (cents: number | null) => void; disabled: boolean }) {
  const [text, setText] = useState(item.price === null ? "" : (item.price / 100).toFixed(2));
  useEffect(() => setText(item.price === null ? "" : (item.price / 100).toFixed(2)), [item.price]);
  const commit = () => {
    const c = parseMoney(text);
    if (c === null && item.price === null) return;
    if (Number.isNaN(c)) return setText(item.price === null ? "" : (item.price / 100).toFixed(2));
    if (c !== item.price) onSave(c);
  };
  return (
    <input
      className={`price ${item.price_overridden ? "overridden" : ""}`}
      inputMode="decimal"
      value={text}
      disabled={disabled}
      placeholder={item.pricing_status === "pending" ? "…" : "$"}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      aria-label={`Price for ${item.sku}`}
    />
  );
}

function QtyInput({ item, onSave, disabled }: { item: Item; onSave: (q: number) => void; disabled: boolean }) {
  const [text, setText] = useState(String(item.quantity));
  useEffect(() => setText(String(item.quantity)), [item.quantity]);
  const commit = () => {
    const q = Number(text);
    if (!Number.isInteger(q) || q < 1) return setText(String(item.quantity));
    if (q !== item.quantity) onSave(q);
  };
  return (
    <input
      className="qty"
      inputMode="numeric"
      value={text}
      disabled={disabled}
      onChange={(e) => setText(e.target.value.replace(/\D/g, ""))}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      aria-label={`Quantity for ${item.sku}`}
    />
  );
}

function ItemRow({
  item,
  categories,
  editable,
  onChange,
  onDeleted,
}: {
  item: Item;
  categories: Category[];
  editable: boolean;
  onChange: (i: Item) => void;
  onDeleted: () => void;
}) {
  const [err, setErr] = useState<string | null>(null);
  const [describing, setDescribing] = useState(item.name === "Untitled book");
  const photo = useRef<HTMLInputElement>(null);

  const save = async (body: Record<string, unknown>) => {
    try {
      const { item: next } = await patch<{ item: Item }>(`/api/items/${item.id}`, body);
      onChange(next);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const upload = async (f: File) => {
    const fd = new FormData();
    fd.append("photo", f);
    try {
      const { item: next } = await post<{ item: Item }>(`/api/items/${item.id}/photos`, fd);
      onChange(next);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const looking = item.metadata_status === "pending";
  const title = looking ? "Looking up…" : item.title?.startsWith("ISBN ") ? "Not found: add a title" : item.display_title;

  return (
    <>
      <tr className={item.pricing_status === "failed" || item.metadata_status === "failed" ? "warn" : ""}>
        <td className="thumb b-thumb">
          {item.cover ? <img src={item.cover} alt="" loading="lazy" /> : <span className="nocover" />}
        </td>
        <td className="mono b-sku">
          <Link to={`/items/${item.id}`}>{item.sku}</Link>
          {item.consignor_name && <div className="badge">{item.consignor_name}</div>}
        </td>
        <td className="b-title">
          <div className={looking ? "muted" : ""}>{title}</div>
          <div className="muted small">
            {[item.authors?.join(", "), item.format, item.pub_year, item.isbn13 ?? item.isbn_raw, item.location_name].filter(Boolean).join(" · ")}
          </div>
          {item.is_book && (
            <div className="genre-row">
              {looking && !item.category_id ? (
                <span className="muted small">Finding genre…</span>
              ) : (
                <GenreSelect item={item} categories={categories} disabled={!editable} onSave={(c) => save({ category_id: c })} />
              )}
              <GenreFlag item={item} />
            </div>
          )}
          {err && <div className="error small">{err}</div>}
          {item.pricing_error && <div className="error small">Price lookup: {item.pricing_error.slice(0, 160)}</div>}
        </td>
        <td className="b-cond">
          <select value={item.condition ?? ""} disabled={!editable} onChange={(e) => save({ condition: e.target.value })} aria-label="Condition">
            {CONDITIONS.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
          <label className="small check">
            <input type="checkbox" checked={item.rare} disabled={!editable} onChange={(e) => save({ rare: e.target.checked })} /> Rare
          </label>
        </td>
        <td className="num b-qty" data-label="Qty">
          <QtyInput item={item} disabled={!editable} onSave={(q) => save({ quantity: q })} />
        </td>
        <td className="num b-price">
          <PriceInput item={item} disabled={!editable} onSave={(c) => save({ price: c })} />
          {item.price_overridden && item.suggested_price !== null && (
            <div className="small">
              <button className="link" disabled={!editable} onClick={() => save({ price: null })}>
                Use {money(item.suggested_price)}
              </button>
            </div>
          )}
        </td>
        <td className="small b-market">
          {item.pricing_status === "pending" ? (
            <span className="muted">Checking prices…</span>
          ) : (
            <>
              {item.offer_count ? (
                <div>
                  {item.offer_count} offers, {money(item.offer_low)}–{money(item.offer_high)}
                </div>
              ) : null}
              {item.pricing_flags.map((f) => (
                <span key={f} className="badge">
                  {FLAG_LABELS[f] ?? f}
                </span>
              ))}
            </>
          )}
        </td>
        <td className="b-actions">
          {editable && (
            <div className="actions">
              <button className="link" onClick={() => photo.current?.click()}>
                Photo
              </button>
              <input ref={photo} type="file" accept="image/*" capture="environment" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
              <button
                className="link danger"
                onClick={async () => {
                  if (!confirm(`Remove ${item.sku} from this batch?`)) return;
                  await del(`/api/items/${item.id}`);
                  onDeleted();
                }}
              >
                Remove
              </button>
            </div>
          )}
        </td>
      </tr>
      {editable && (describing || item.title?.startsWith("ISBN ")) && (
        <tr className="subrow">
          <td></td>
          <td colSpan={7}>
            <Describe item={item} onDone={(i) => (onChange(i), setDescribing(false))} />
          </td>
        </tr>
      )}
    </>
  );
}

/** Enter a title for a book BOSS couldn't find (or whose ISBN failed its check digit). */
function Describe({ item, onDone }: { item: Item; onDone: (i: Item) => void }) {
  const [title, setTitle] = useState("");
  const [authors, setAuthors] = useState("");
  const [format, setFormat] = useState("paperback");
  const [year, setYear] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const a = authors.split(/[;,]/).map((s) => s.trim()).filter(Boolean);
    try {
      const res = item.work_id
        ? await patch<{ item: Item }>(`/api/items/${item.id}`, { work: { title, authors: a, format, pub_year: year ? Number(year) : undefined } })
        : await post<{ item: Item }>(`/api/items/${item.id}/describe`, { title, authors: a, format, pub_year: year ? Number(year) : undefined });
      onDone(res.item);
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  };
  return (
    <form className="row wrap describe" onSubmit={submit}>
      <input placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} required />
      <input placeholder="Author(s), separated by ;" value={authors} onChange={(e) => setAuthors(e.target.value)} />
      <select value={format} onChange={(e) => setFormat(e.target.value)}>
        <option value="paperback">Paperback</option>
        <option value="hardcover">Hardcover</option>
        <option value="other">Other</option>
      </select>
      <input className="short" placeholder="Year" inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value)} />
      <button className="primary">Save title</button>
      {err && <span className="error small">{err}</span>}
    </form>
  );
}

function CommitPanel({ batchId, items, pending, onDone }: { batchId: number; items: Item[]; pending: number; onDone: () => void }) {
  const [problems, setProblems] = useState<{ sku: string; reason: string }[] | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const drafts = items.filter((i) => i.status === "draft");
  const commit = async (skip: boolean) => {
    const r = await post<{ committed: number; problems: { sku: string; reason: string }[] }>(`/api/batches/${batchId}/commit`, { skip_incomplete: skip });
    setProblems(r.problems.length ? r.problems : null);
    setResult(r.committed ? `${r.committed} item${r.committed === 1 ? "" : "s"} added to inventory.` : null);
    onDone();
  };
  return (
    <div className="card grow">
      <h2>Add to inventory</h2>
      <p className="muted">
        {drafts.length} draft{drafts.length === 1 ? "" : "s"} in this batch{pending ? `; ${pending} still looking up` : ""}.
      </p>
      <div className="row wrap">
        <button className="primary" disabled={!drafts.length} onClick={() => commit(false)}>
          Commit batch
        </button>
        {problems && (
          <button onClick={() => commit(true)}>Commit the ready ones, keep the rest here</button>
        )}
        <button className="link" onClick={() => post(`/api/batches/${batchId}/retry`).then(onDone)}>
          Retry failed lookups
        </button>
      </div>
      {result && <p className="ok">{result}</p>}
      {problems && (
        <ul className="error small">
          {problems.map((p) => (
            <li key={p.sku}>
              {p.sku}: {p.reason}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Label CSV for DYMO Connect. With `single`, it's a replacement label for one
 * item: choose how many labels (default 1) instead of one per copy.
 */
export function LabelExport({ batchId, ids, single }: { batchId?: number; ids?: number[]; single?: boolean }) {
  const { data } = useData<{ templates: { id: number; name: string; fields: string[] }[]; fields: string[] }>("/api/label-templates");
  const [templateId, setTemplateId] = useState<string>("");
  const [bom, setBom] = useState(false);
  const [copies, setCopies] = useState("1");
  const tpl = data?.templates.find((t) => String(t.id) === templateId) ?? data?.templates[1] ?? data?.templates[0];
  if (!data || !tpl) return null;
  const qs = new URLSearchParams({ template_id: String(tpl.id), ...(bom ? { bom: "1" } : {}) });
  if (batchId) qs.set("batch_id", String(batchId));
  if (ids) qs.set("ids", ids.join(","));
  if (single) qs.set("copies", String(Math.max(1, Number(copies) || 1)));
  return (
    <div className="card">
      <h2>{single ? "Replacement label" : "Labels"}</h2>
      <div className="row wrap">
        <select value={String(tpl.id)} onChange={(e) => setTemplateId(e.target.value)} aria-label="Label template">
          {data.templates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        {single && (
          <label className="check">
            Labels
            <input className="short" inputMode="numeric" value={copies} onChange={(e) => setCopies(e.target.value.replace(/\D/g, ""))} aria-label="Number of labels" />
          </label>
        )}
        <a className="button" href={`/api/labels.csv?${qs}`} download>
          Download CSV for DYMO
        </a>
      </div>
      <p className="muted small">
        Fields: {tpl.fields.join(", ")}. {single ? "Open the file in DYMO Connect with your label design, then print." : "One label per copy."}
      </p>
      <label className="small check">
        <input type="checkbox" checked={bom} onChange={(e) => setBom(e.target.checked)} /> Add byte-order mark (if accents print wrong)
      </label>
    </div>
  );
}
