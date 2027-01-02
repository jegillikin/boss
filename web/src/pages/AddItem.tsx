import { useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { CONDITIONS, parseMoney, post, type Batch, type Consignor, type Item, type Location, type ProductType } from "../api.ts";
import { useData } from "../hooks.ts";

/** A book with no ISBN, or a gift or café item. */
export function AddItemPage() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const types = useData<{ productTypes: ProductType[] }>("/api/product-types").data?.productTypes.filter((t) => t.name !== "Gift Card") ?? [];
  const batches = useData<{ batches: Batch[] }>("/api/batches?status=open").data?.batches ?? [];
  const consignors = useData<{ consignors: Consignor[] }>("/api/consignors").data?.consignors.filter((c) => c.active) ?? [];
  const locations = useData<{ locations: Location[] }>("/api/locations").data?.locations.filter((l) => l.active) ?? [];

  // "gift" and "cafe" both post as kind "other"; café items are menu entries with no stock fields.
  const [kind, setKind] = useState<"book" | "gift" | "cafe">(params.get("kind") === "cafe" ? "cafe" : "book");
  const [batchId, setBatchId] = useState(params.get("batch") ?? "");
  const [typeId, setTypeId] = useState("");
  const [title, setTitle] = useState("");
  const [authors, setAuthors] = useState("");
  const [publisher, setPublisher] = useState("");
  const [year, setYear] = useState("");
  const [format, setFormat] = useState("paperback");
  const [name, setName] = useState("");
  const [condition, setCondition] = useState("good");
  const [price, setPrice] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [consignorId, setConsignorId] = useState("");
  const [locationId, setLocationId] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const bookTypes = types.filter((t) => t.is_book);
  const giftTypes = types.filter((t) => !t.is_book && t.tracks_inventory);
  const cafeTypes = types.filter((t) => !t.tracks_inventory);
  const typeList = kind === "book" ? bookTypes : kind === "gift" ? giftTypes : cafeTypes;
  const chosenType =
    typeId || String((kind === "book" && consignorId ? types.find((t) => t.name === "Consigned Book") : typeList[0])?.id ?? "");
  const cafe = kind === "cafe";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const cents = parseMoney(price);
    if (Number.isNaN(cents)) return setErr("Price doesn't look like an amount.");
    try {
      const { item } = await post<{ item: Item }>("/api/items", {
        kind: kind === "book" ? "book" : "other",
        batch_id: batchId && !cafe ? Number(batchId) : null,
        product_type_id: Number(chosenType),
        title: kind === "book" ? title : undefined,
        authors: kind === "book" ? authors.split(";").map((s) => s.trim()).filter(Boolean) : undefined,
        publisher: kind === "book" ? publisher || null : undefined,
        pub_year: kind === "book" && year ? Number(year) : null,
        format: kind === "book" ? format : undefined,
        name: kind !== "book" ? name : undefined,
        condition: kind === "book" ? condition : undefined,
        price: cents,
        quantity: cafe ? 1 : Number(quantity) || 1,
        consignor_id: consignorId && !cafe ? Number(consignorId) : null,
        location_id: locationId && !cafe ? Number(locationId) : null,
      });
      nav(cafe ? "/items?view=cafe" : batchId ? `/intake/${batchId}` : `/items/${item.id}`);
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  };

  return (
    <form className="card grid" onSubmit={submit}>
      <h1 className="wide">{cafe ? "Add a café item" : "Add an item by hand"}</h1>
      <div className="wide row wrap">
        <label className="check">
          <input type="radio" checked={kind === "book"} onChange={() => (setKind("book"), setTypeId(""))} /> Book without a barcode
        </label>
        <label className="check">
          <input type="radio" checked={kind === "gift"} onChange={() => (setKind("gift"), setTypeId(""))} /> Gift (including crafters' wares)
        </label>
        <label className="check">
          <input type="radio" checked={cafe} onChange={() => (setKind("cafe"), setTypeId(""), setConsignorId(""))} /> Café item
        </label>
      </div>
      {!cafe && (
        <label>
          Batch
          <select value={batchId} onChange={(e) => setBatchId(e.target.value)}>
            <option value="">None: straight into stock</option>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name || `Batch ${b.id}`}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Type
        <select value={chosenType} onChange={(e) => setTypeId(e.target.value)}>
          {typeList.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      {kind === "book" ? (
        <>
          <label className="wide">
            Title
            <input value={title} onChange={(e) => setTitle(e.target.value)} required autoFocus />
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
            Format
            <select value={format} onChange={(e) => setFormat(e.target.value)}>
              <option value="paperback">Paperback</option>
              <option value="hardcover">Hardcover</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label>
            Condition
            <select value={condition} onChange={(e) => setCondition(e.target.value)}>
              {CONDITIONS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Copies
            <input inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          </label>
          <label>
            Consignor
            <select value={consignorId} onChange={(e) => (setConsignorId(e.target.value), setTypeId(""))}>
              <option value="">None (store stock)</option>
              {consignors.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : (
        <>
          <label className="wide">
            Name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              autoFocus
              placeholder={cafe ? "e.g. Latte, 12 oz" : "e.g. Hand-thrown mug (Crafters' Shelves)"}
            />
          </label>
          {!cafe && (
            <>
              <label>
                Quantity
                <input inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
              </label>
              <label>
                Consignor
                <select value={consignorId} onChange={(e) => setConsignorId(e.target.value)}>
                  <option value="">None (store stock)</option>
                  {consignors.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
        </>
      )}
      <label>
        Price{batchId && !cafe ? " (optional in a batch)" : ""}
        <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} required={!batchId || cafe} />
      </label>
      {!cafe && (
      <label>
        Location
        <select value={locationId} onChange={(e) => setLocationId(e.target.value)}>
          <option value="">—</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </label>
      )}
      <div className="wide row">
        <button className="primary">{cafe ? "Add to café menu" : "Add item"}</button>
        {err && <span className="error">{err}</span>}
      </div>
    </form>
  );
}
