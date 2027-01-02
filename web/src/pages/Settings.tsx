import { useEffect, useState } from "react";
import { money, patch, post, put, type Location } from "../api.ts";
import { useData } from "../hooks.ts";

type Cond = "new" | "fine" | "very_good" | "good" | "fair" | "poor";
interface Pricing {
  trimFraction: number;
  conditionMultipliers: Record<Cond, number>;
  marketFactor: number;
  shippingAllowanceCents: number;
  minOffers: number;
  floorCents: number;
  formatFloorCents: { paperback: number; hardcover: number; other: number };
  priceEnding: "whole" | "half" | "none";
}

export function SettingsPage() {
  const { data, error, reload } = useData<{ settings: Record<string, unknown>; pricing: Pricing; pricingDefaults: Pricing }>("/api/settings");
  const [p, setP] = useState<Pricing | null>(null);
  const [tax, setTax] = useState("");
  const [buyback, setBuyback] = useState("");
  const [float, setFloat] = useState("");
  const [address, setAddress] = useState("");
  const [footer, setFooter] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setP(data.pricing);
    setTax(String(Number(data.settings.tax_rate ?? 0.06) * 100));
    setBuyback(String(Number(data.settings.buyback_pct_of_list ?? 0.25) * 100));
    setFloat((Number(data.settings.cash_float ?? 10000) / 100).toFixed(2));
    setAddress(String(data.settings.store_address ?? ""));
    setFooter(String(data.settings.receipt_footer ?? ""));
  }, [data]);

  if (error) return <p className="error">{error}</p>;
  if (!data || !p) return <p className="muted">Loading…</p>;

  const save = async () => {
    try {
      await put("/api/settings/tax_rate", { value: Number(tax) / 100 });
      await put("/api/settings/buyback_pct_of_list", { value: Number(buyback) / 100 });
      await put("/api/settings/pricing", { value: p });
      await put("/api/settings/cash_float", { value: Math.round(Number(float) * 100) || 0 });
      await put("/api/settings/store_address", { value: address });
      await put("/api/settings/receipt_footer", { value: footer });
      setMsg("Saved. New lookups use these settings; existing prices don't change.");
      reload();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const dollars = (c: number) => (c / 100).toFixed(2);
  const cents = (s: string) => Math.round(Number(s) * 100) || 0;
  const d = data.pricingDefaults;

  return (
    <>
      <h1>Settings</h1>
      <Locations />
      <div className="card grid">
        <h2 className="wide">Store</h2>
        <label>
          Sales tax rate (%)
          <input inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} />
        </label>
        <label>
          Buyback offer (% of list price)
          <input inputMode="decimal" value={buyback} onChange={(e) => setBuyback(e.target.value)} />
        </label>
      </div>
      <div className="card grid">
        <h2 className="wide">Register</h2>
        <label>
          Cash drawer float ($)
          <input inputMode="decimal" value={float} onChange={(e) => setFloat(e.target.value)} />
          <span className="small muted">The same every day. Daily close expects the float plus the day's cash sales.</span>
        </label>
        <label>
          Store address (on email receipts)
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="123 Main St, Town, MI" />
        </label>
        <label className="wide">
          Receipt footer
          <input value={footer} onChange={(e) => setFooter(e.target.value)} />
        </label>
        <SquareStatus />
      </div>
      <div className="card grid">
        <h2 className="wide">Pricing</h2>
        <p className="wide muted small">These are the settings tested in Phase 0. Change them carefully; each shows its tested value.</p>
        <label>
          Paperback minimum ($)
          <input inputMode="decimal" value={dollars(p.formatFloorCents.paperback)} onChange={(e) => setP({ ...p, formatFloorCents: { ...p.formatFloorCents, paperback: cents(e.target.value) } })} />
          <span className="small muted">tested {money(d.formatFloorCents.paperback)}</span>
        </label>
        <label>
          Hardcover minimum, good ($)
          <input inputMode="decimal" value={dollars(p.formatFloorCents.hardcover)} onChange={(e) => setP({ ...p, formatFloorCents: { ...p.formatFloorCents, hardcover: cents(e.target.value) } })} />
          <span className="small muted">tested {money(d.formatFloorCents.hardcover)}</span>
        </label>
        <label>
          Other formats minimum ($)
          <input inputMode="decimal" value={dollars(p.formatFloorCents.other)} onChange={(e) => setP({ ...p, formatFloorCents: { ...p.formatFloorCents, other: cents(e.target.value) } })} />
        </label>
        <label>
          Lowest price for anything ($)
          <input inputMode="decimal" value={dollars(p.floorCents)} onChange={(e) => setP({ ...p, floorCents: cents(e.target.value) })} />
        </label>
        <label>
          Shipping allowance ($)
          <input inputMode="decimal" value={dollars(p.shippingAllowanceCents)} onChange={(e) => setP({ ...p, shippingAllowanceCents: cents(e.target.value) })} />
          <span className="small muted">taken off each online offer; tested {money(d.shippingAllowanceCents)}</span>
        </label>
        <label>
          Market factor
          <input inputMode="decimal" value={p.marketFactor} onChange={(e) => setP({ ...p, marketFactor: Number(e.target.value) || 1 })} />
          <span className="small muted">tested {d.marketFactor}</span>
        </label>
        <label>
          Trim each end (%)
          <input inputMode="decimal" value={p.trimFraction * 100} onChange={(e) => setP({ ...p, trimFraction: (Number(e.target.value) || 0) / 100 })} />
        </label>
        <label>
          Minimum offers for an average
          <input inputMode="numeric" value={p.minOffers} onChange={(e) => setP({ ...p, minOffers: Number(e.target.value) || 1 })} />
        </label>
        <label>
          Price ending
          <select value={p.priceEnding} onChange={(e) => setP({ ...p, priceEnding: e.target.value as Pricing["priceEnding"] })}>
            <option value="half">$X.00 or $X.50</option>
            <option value="whole">$X.00</option>
            <option value="none">To the cent</option>
          </select>
        </label>
        <h3 className="wide">Condition multipliers (Good = 1.00)</h3>
        {(Object.keys(p.conditionMultipliers) as Cond[]).map((c) => (
          <label key={c}>
            {c.replace("_", " ")}
            <input inputMode="decimal" value={p.conditionMultipliers[c]} onChange={(e) => setP({ ...p, conditionMultipliers: { ...p.conditionMultipliers, [c]: Number(e.target.value) || 0 } })} />
            <span className="small muted">tested {d.conditionMultipliers[c]}</span>
          </label>
        ))}
      </div>
      <div className="row">
        <button className="primary" onClick={save}>
          Save settings
        </button>
        <button onClick={() => setP(d)}>Restore tested pricing values</button>
        {msg && <span className={msg.startsWith("Saved") ? "ok" : "error"}>{msg}</span>}
      </div>
    </>
  );
}

/** The list of places a book can live: carts, shelves, back room. */
function Locations() {
  const { data, reload } = useData<{ locations: Location[] }>("/api/locations");
  const [name, setName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      setErr(null);
      reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const list = data?.locations ?? [];
  const active = list.filter((l) => l.active);
  const move = (l: Location, dir: -1 | 1) => {
    const i = active.findIndex((x) => x.id === l.id);
    const other = active[i + dir];
    if (!other) return;
    act(async () => {
      if (l.sort === other.sort) {
        await patch(`/api/locations/${l.id}`, { sort: Math.max(0, other.sort + dir) });
        return;
      }
      await patch(`/api/locations/${l.id}`, { sort: other.sort });
      await patch(`/api/locations/${other.id}`, { sort: l.sort });
    });
  };
  return (
    <div className="card">
      <h2>Locations</h2>
      <p className="muted small">The places a book can be: carts, shelves, the back room. They appear in this order in the scan bar and on items. Retiring a location keeps the books that are there but stops new ones being added.</p>
      <table className="compact">
        <tbody>
          {list.map((l) => (
            <tr key={l.id} className={l.active ? "" : "muted"}>
              <td>
                <input
                  defaultValue={l.name}
                  aria-label="Location name"
                  onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== l.name && act(() => patch(`/api/locations/${l.id}`, { name: e.target.value.trim() }))}
                />
              </td>
              <td className="num small">
                {l.copies} {l.copies === 1 ? "copy" : "copies"}
              </td>
              <td>
                <div className="actions">
                {l.active && (
                  <>
                    <button className="link" onClick={() => move(l, -1)} aria-label={`Move ${l.name} up`}>
                      ↑
                    </button>
                    <button className="link" onClick={() => move(l, 1)} aria-label={`Move ${l.name} down`}>
                      ↓
                    </button>
                  </>
                )}
                <button className="link" onClick={() => act(() => patch(`/api/locations/${l.id}`, { active: !l.active }))}>
                  {l.active ? "Retire" : "Bring back"}
                </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form
        className="row wrap"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          act(() => post("/api/locations", { name: name.trim() })).then(() => setName(""));
        }}
      >
        <input placeholder="New location, e.g. Cart 4 or Shelf B2" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="primary">Add location</button>
        {err && <span className="error">{err}</span>}
      </form>
    </div>
  );
}

/** Whether the Terminal and email receipts are set up on the server (they're set with cloudron env, not here). */
function SquareStatus() {
  const { data } = useData<{ squareConfigured: boolean; squareEnv: string; mailConfigured: boolean }>("/api/register");
  if (!data) return null;
  return (
    <p className="wide small">
      Square Terminal: {data.squareConfigured ? <b className="ok">connected ({data.squareEnv})</b> : <b className="error">not set up</b>} · Email receipts:{" "}
      {data.mailConfigured ? <b className="ok">ready</b> : <b className="error">not set up</b>}
      {!data.squareConfigured && <span className="muted"> — see the README, "Square Terminal".</span>}
    </p>
  );
}
