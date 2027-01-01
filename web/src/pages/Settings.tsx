import { useEffect, useState } from "react";
import { money, put } from "../api.ts";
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
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setP(data.pricing);
    setTax(String(Number(data.settings.tax_rate ?? 0.06) * 100));
    setBuyback(String(Number(data.settings.buyback_pct_of_list ?? 0.25) * 100));
  }, [data]);

  if (error) return <p className="error">{error}</p>;
  if (!data || !p) return <p className="muted">Loading…</p>;

  const save = async () => {
    try {
      await put("/api/settings/tax_rate", { value: Number(tax) / 100 });
      await put("/api/settings/buyback_pct_of_list", { value: Number(buyback) / 100 });
      await put("/api/settings/pricing", { value: p });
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
