import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ApiError, conditionLabel, del, get, money, parseMoney, patch, post } from "../api.ts";
import { useData } from "../hooks.ts";
import { CameraScanner } from "../Scanner.tsx";
import { STATUS_LABEL, TENDER_LABEL, type RegisterInfo, type Sale, type SaleLine } from "../sale.ts";

interface Choice {
  id: number;
  sku: string;
  title: string;
  condition: string | null;
  price: number;
  location_name: string | null;
  quantity: number;
}

/**
 * The register. With no sale open it offers New sale; each sale has its own
 * URL (/register/12) so a parked cart can be picked up again.
 */
export function RegisterPage({ manual = false }: { manual?: boolean }) {
  const id = Number(useParams().id) || null;
  const nav = useNavigate();
  const info = useData<RegisterInfo>("/api/register");
  const [err, setErr] = useState<string | null>(null);

  const start = async () => {
    try {
      const { sale } = await post<{ sale: Sale }>("/api/sales", { type: manual ? "manual_sale" : "sale" });
      nav(`${manual ? "/manual-sale" : "/register"}/${sale.id}`);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  if (!id) {
    const r = info.data;
    return (
      <>
        <h1>{manual ? "Manual sale" : "Register"}</h1>
        {manual && (
          <p className="muted">
            For a sale taken outside BOSS, for example on the Square app during an internet outage. Payments are recorded here, not charged.
          </p>
        )}
        {r && !r.squareConfigured && !manual && (
          <p className="card warn">The Square Terminal isn't set up yet, so cards can't be taken here. Cash and comps work.</p>
        )}
        {r?.todayClosed && !manual && <p className="card warn">Today is closed. A Manager can reopen it from Daily close.</p>}
        <p>
          <button className="primary big" onClick={start}>
            {manual ? "Start a manual sale" : "New sale"}
          </button>
        </p>
        {err && <p className="error">{err}</p>}
        {r && r.openSales.length > 0 && (
          <div className="card">
            <h2>Open sales</h2>
            <ul className="plain">
              {r.openSales.map((o) => (
                <li key={o.id}>
                  <Link to={`${o.type === "manual_sale" ? "/manual-sale" : "/register"}/${o.id}`}>{o.number}</Link>{" "}
                  <span className="muted small">
                    {o.line_count} line{o.line_count === 1 ? "" : "s"} · {o.staff_name} · {new Date(o.created_at).toLocaleTimeString([], { timeStyle: "short" })}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </>
    );
  }
  return <SaleScreen id={id} info={info.data} onNew={start} />;
}

function SaleScreen({ id, info, onNew }: { id: number; info: RegisterInfo | null; onNew: () => void }) {
  const [sale, setSale] = useState<Sale | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [quick, setQuick] = useState<{ description: string } | null>(null);
  const [gift, setGift] = useState<{ gan: string } | null>(null);
  const [camera, setCamera] = useState(false);
  const [code, setCode] = useState("");
  const scanRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      setSale((await get<{ sale: Sale }>(`/api/sales/${id}`)).sale);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [id]);
  useEffect(() => {
    load();
  }, [load]);

  /** Run a call that returns the sale; show its error in the banner. */
  const act = async (fn: () => Promise<{ sale: Sale }>) => {
    try {
      const r = await fn();
      setSale(r.sale);
      setErr(null);
      return r;
    } catch (e) {
      setErr((e as Error).message);
      return null;
    }
  };

  // Poll a Terminal payment in progress.
  const pending = sale?.tenders.find((t) => t.status === "pending");
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => act(() => get(`/api/sales/${id}/tenders/${pending.id}`)), 2000);
    return () => clearInterval(t);
  }, [pending?.id, id]);

  const addCode = async (c: string) => {
    const v = c.trim();
    if (!v) return;
    setCode("");
    try {
      setSale((await post<{ sale: Sale }>(`/api/sales/${id}/lines`, { code: v })).sale);
      setErr(null);
    } catch (e) {
      const ae = e as ApiError;
      if (ae.status === 300 && Array.isArray(ae.data.choices)) setChoices(ae.data.choices as Choice[]);
      else if (ae.data?.giftCard) {
        setErr(null);
        setGift({ gan: String(ae.data.giftCard) });
      }
      else if (ae.data?.quickAdd) {
        setErr(ae.message);
        setQuick({ description: `ISBN ${String(ae.data.isbn13)}` });
      } else setErr(ae.message);
    }
    scanRef.current?.focus();
  };

  if (!sale) return <p className="muted">{err ?? "Loading…"}</p>;
  const open = sale.status === "open";
  const manual = sale.type === "manual_sale";
  const t = sale.totals;

  return (
    <>
      <div className="row between">
        <h1>
          {manual ? "Manual sale" : "Sale"} {sale.number}
        </h1>
        <span className="muted small">
          {sale.staff_name}
          {sale.business_date ? ` · ${sale.business_date}` : ""}
          {" · "}
          <Link to={manual ? "/manual-sale" : "/register"}>All open sales</Link>
        </span>
      </div>
      {err && <p className="error banner">{err}</p>}

      {sale.status !== "open" ? (
        <Finished sale={sale} onNew={onNew} onChange={setSale} mailReady={!!info?.mailConfigured} />
      ) : (
        <div className="register">
          <section className="cart">
            {!sale.locked && (
              <>
                <form
                  className="row scanrow"
                  onSubmit={(e) => {
                    e.preventDefault();
                    addCode(code);
                  }}
                >
                  <input
                    ref={scanRef}
                    className="scan grow"
                    placeholder="Scan a SKU label or ISBN"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    autoFocus
                    autoComplete="off"
                    inputMode="text"
                  />
                  <button className="primary">Add</button>
                  <button type="button" onClick={() => setCamera(!camera)}>
                    Camera
                  </button>
                  <button type="button" onClick={() => setQuick({ description: "" })}>
                    Quick add
                  </button>
                  <button type="button" onClick={() => setGift({ gan: "" })} disabled={!info?.squareConfigured} title={info?.squareConfigured ? undefined : "Square isn't set up"}>
                    Sell gift card
                  </button>
                </form>
                {camera && <CameraScanner onCode={addCode} onClose={() => setCamera(false)} />}
                {info && info.cafe.length > 0 && (
                  <div className="cafe-buttons">
                    {info.cafe.map((c) => (
                      <button key={c.id} type="button" onClick={() => act(() => post(`/api/sales/${id}/lines`, { item_id: c.id }))}>
                        {c.name}
                        <span className="small muted">{money(c.price)}</span>
                      </button>
                    ))}
                  </div>
                )}
                {quick && info && (
                  <QuickAdd
                    initial={quick.description}
                    types={info.productTypes}
                    onCancel={() => setQuick(null)}
                    onAdd={async (q) => {
                      const r = await act(() => post(`/api/sales/${id}/lines`, { quick: q }));
                      if (r) setQuick(null);
                    }}
                  />
                )}
                {gift && (
                  <GiftCardForm
                    initialGan={gift.gan}
                    onCancel={() => setGift(null)}
                    onAdd={async (gan, amount) => {
                      const r = await act(() => post(`/api/sales/${id}/lines`, { gift_card: { gan, amount } }));
                      if (r) setGift(null);
                    }}
                  />
                )}
                {choices && (
                  <div className="card">
                    <strong>More than one copy is in stock. Which one?</strong>
                    <ul className="plain choices">
                      {choices.map((c) => (
                        <li key={c.id}>
                          <button
                            className="link"
                            onClick={async () => {
                              setChoices(null);
                              await act(() => post(`/api/sales/${id}/lines`, { item_id: c.id }));
                            }}
                          >
                            {c.sku}
                          </button>{" "}
                          {c.title} · {conditionLabel(c.condition)} · <b>{money(c.price)}</b>
                          {c.location_name ? ` · ${c.location_name}` : ""}
                        </li>
                      ))}
                    </ul>
                    <button className="link" onClick={() => setChoices(null)}>
                      Cancel
                    </button>
                  </div>
                )}
              </>
            )}

            <table className="cart-lines">
              <tbody>
                {sale.lines.map((l) => (
                  <CartLine key={l.id} line={l} locked={sale.locked} saleId={id} act={act} />
                ))}
                {!sale.lines.length && (
                  <tr>
                    <td className="muted">Scan a label or ISBN, tap a café item, or use Quick add.</td>
                  </tr>
                )}
              </tbody>
            </table>
            {sale.locked && <p className="muted small">The sale is locked while payments are attached. Remove the payments to change it.</p>}
            {manual && <ManualDate sale={sale} act={act} />}
          </section>

          <section className="pay card">
            <Totals sale={sale} act={act} />
            <Tenders sale={sale} act={act} squareReady={!!info?.squareConfigured} />
            <Receipt sale={sale} act={act} mailReady={!!info?.mailConfigured} />
            {open && (
              <p>
                <button
                  className="link danger"
                  onClick={async () => {
                    if (!confirm(`Abandon ${sale.number}? Any card approvals are cancelled and no money moves.`)) return;
                    await act(() => post(`/api/sales/${id}/abandon`));
                  }}
                >
                  Abandon this sale
                </button>
              </p>
            )}
          </section>
        </div>
      )}
    </>
  );
}

function CartLine({ line, locked, saleId, act }: { line: SaleLine; locked: boolean; saleId: number; act: (fn: () => Promise<{ sale: Sale }>) => Promise<unknown> }) {
  const [editing, setEditing] = useState(false);
  const save = (b: Record<string, unknown>) => act(() => patch(`/api/sales/${saleId}/lines/${line.id}`, b));
  const overridden = line.unit_price !== line.list_price && !line.quick_add;
  const discount = line.gross - line.net - line.cart_share;
  return (
    <>
      <tr>
        <td className="cl-desc">
          <div>{line.description}</div>
          <div className="muted small">
            {[line.sku, line.product_type, line.quick_add ? "quick add" : null, line.consignor_name ? `consigned: ${line.consignor_name}` : null, line.taxable ? null : "no tax"]
              .filter(Boolean)
              .join(" · ")}
          </div>
          {overridden && <div className="small">Was {money(line.list_price)}</div>}
          {line.gift_card_gan && (
            <div className="small muted">{line.gift_card_action === "load" ? "Adds to the card's balance" : "New card: activated"} when the sale is paid. Pay with cash or a card.</div>
          )}
          {discount > 0 && <div className="small ok">−{money(discount)} {line.line_discount_pct ? `(${line.line_discount_pct}% off)` : "off"}</div>}
        </td>
        <td className="cl-qty num">
          {locked || line.gift_card_gan ? (
            `× ${line.quantity}`
          ) : (
            <select value={line.quantity} aria-label="Quantity" onChange={(e) => save({ quantity: Number(e.target.value) })}>
              {Array.from({ length: Math.max(10, line.quantity) }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  × {n}
                </option>
              ))}
            </select>
          )}
        </td>
        <td className="cl-amt num">
          <b>{money(line.gross - discount)}</b>
          {!locked && (
            <div className="small">
              {!line.gift_card_gan && (
                <button className="link" onClick={() => setEditing(!editing)}>
                  Price/discount
                </button>
              )}{" "}
              <button className="link danger" onClick={() => act(() => del(`/api/sales/${saleId}/lines/${line.id}`))}>
                Remove
              </button>
            </div>
          )}
        </td>
      </tr>
      {editing && !locked && (
        <tr className="subrow">
          <td colSpan={3}>
            <LineEditor line={line} onSave={async (b) => (await save(b), setEditing(false))} onCancel={() => setEditing(false)} />
          </td>
        </tr>
      )}
    </>
  );
}

function LineEditor({ line, onSave, onCancel }: { line: SaleLine; onSave: (b: Record<string, unknown>) => void; onCancel: () => void }) {
  const [price, setPrice] = useState((line.unit_price / 100).toFixed(2));
  const [disc, setDisc] = useState(line.line_discount_pct ? String(line.line_discount_pct) : line.line_discount ? (line.line_discount / 100).toFixed(2) : "");
  const [mode, setMode] = useState<"pct" | "amt">(line.line_discount_pct ? "pct" : "amt");
  const [reason, setReason] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const p = parseMoney(price);
    const b: Record<string, unknown> = { reason: reason || null };
    if (p !== null && p !== line.unit_price) b.unit_price = p;
    if (mode === "pct") b.line_discount_pct = disc ? Number(disc) : null;
    else b.line_discount = disc ? parseMoney(disc) : 0;
    onSave(b);
  };
  return (
    <form className="row wrap" onSubmit={submit}>
      <label>
        Price each ($)
        <input className="short" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
      </label>
      <label>
        Discount
        <span className="row tight">
          <input className="short" inputMode="decimal" value={disc} onChange={(e) => setDisc(e.target.value)} placeholder="0" />
          <select value={mode} onChange={(e) => setMode(e.target.value as "pct" | "amt")} aria-label="Discount type">
            <option value="amt">$ off</option>
            <option value="pct">% off</option>
          </select>
        </span>
      </label>
      <label className="grow">
        Reason (optional)
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Slight wear" />
      </label>
      <button className="primary">Apply</button>
      <button type="button" className="link" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

function QuickAdd({
  initial,
  types,
  onAdd,
  onCancel,
}: {
  initial: string;
  types: RegisterInfo["productTypes"];
  onAdd: (q: { description: string; price: number; product_type_id: number; quantity: number }) => void;
  onCancel: () => void;
}) {
  const used = types.find((t) => t.name === "Used Book")?.id ?? types[0]?.id ?? 0;
  const [description, setDescription] = useState(initial);
  const [price, setPrice] = useState("");
  const [type, setType] = useState(used);
  const [qty, setQty] = useState(1);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const p = parseMoney(price);
    if (p === null) return;
    onAdd({ description: description.trim() || "Uncataloged book", price: p, product_type_id: type, quantity: qty });
  };
  return (
    <form className="card row wrap" onSubmit={submit}>
      <strong className="wide">Quick add (not in BOSS yet)</strong>
      <label className="grow">
        Description
        <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Used paperback" autoFocus />
      </label>
      <label>
        Price ($)
        <input className="short" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} required />
      </label>
      <label>
        Type
        <select value={type} onChange={(e) => setType(Number(e.target.value))}>
          {types.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Qty
        <input className="short" type="number" min={1} value={qty} onChange={(e) => setQty(Number(e.target.value) || 1)} />
      </label>
      <button className="primary">Add</button>
      <button type="button" className="link" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

function Totals({ sale, act }: { sale: Sale; act: (fn: () => Promise<{ sale: Sale }>) => Promise<unknown> }) {
  const t = sale.totals;
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState("");
  const [mode, setMode] = useState<"pct" | "amt">("pct");
  const [reason, setReason] = useState("");
  return (
    <div className="totals">
      <div className="row between">
        <span>Subtotal</span>
        <span>{money(t.subtotal)}</span>
      </div>
      {t.cartDiscount > 0 && (
        <div className="row between ok">
          <span>Discount{sale.cart_discount_pct ? ` (${sale.cart_discount_pct}%)` : ""}</span>
          <span>−{money(t.cartDiscount)}</span>
        </div>
      )}
      <div className="row between">
        <span>Sales tax</span>
        <span>{money(t.tax)}</span>
      </div>
      <div className="row between total">
        <span>Total</span>
        <span>{money(t.total)}</span>
      </div>
      {!sale.locked && sale.status === "open" && (
        <>
          {!editing ? (
            <button className="link small" onClick={() => setEditing(true)}>
              {t.cartDiscount ? "Change discount" : "Discount the whole sale"}
            </button>
          ) : (
            <form
              className="row wrap"
              onSubmit={async (e) => {
                e.preventDefault();
                const body = mode === "pct" ? { cart_discount_pct: val ? Number(val) : null, reason } : { cart_discount: parseMoney(val) ?? 0, cart_discount_pct: null, reason };
                await act(() => patch(`/api/sales/${sale.id}`, body));
                setEditing(false);
              }}
            >
              <input className="short" inputMode="decimal" value={val} onChange={(e) => setVal(e.target.value)} placeholder="0" autoFocus aria-label="Discount" />
              <select value={mode} onChange={(e) => setMode(e.target.value as "pct" | "amt")} aria-label="Discount type">
                <option value="pct">% off</option>
                <option value="amt">$ off</option>
              </select>
              <input className="grow" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" />
              <button className="primary">Apply</button>
              <button type="button" className="link" onClick={() => setEditing(false)}>
                Cancel
              </button>
            </form>
          )}
        </>
      )}
    </div>
  );
}

function Tenders({ sale, act, squareReady }: { sale: Sale; act: (fn: () => Promise<{ sale: Sale }>) => Promise<unknown>; squareReady: boolean }) {
  const t = sale.totals;
  const manual = sale.type === "manual_sale";
  const [panel, setPanel] = useState<null | "cash" | "card" | "square_gift_card" | "comp">(null);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const pending = sale.tenders.some((x) => x.status === "pending");
  const shown = sale.tenders.filter((x) => x.status !== "canceled" || sale.status === "open");

  useEffect(() => {
    setAmount(panel === "cash" ? "" : (t.due / 100).toFixed(2));
    setNote(manual && (panel === "card" || panel === "square_gift_card") ? "Taken on the Square app" : "");
  }, [panel, t.due, manual]);

  const pay = async (kind: string, body: Record<string, unknown>) => {
    const r = await act(() => post(`/api/sales/${sale.id}/tenders`, { kind, ...body }));
    if (r) setPanel(null);
  };
  const quickCash = [t.due, ...[500, 1000, 2000, 5000, 10000].filter((v) => v > t.due).slice(0, 3)];

  return (
    <div className="tenders">
      {shown.length > 0 && (
        <ul className="plain tender-list">
          {shown.map((x) => (
            <li key={x.id} className={x.status === "canceled" || x.status === "failed" ? "muted" : ""}>
              <span>
                {TENDER_LABEL[x.kind] ?? x.kind}
                {x.last4 ? ` ····${x.last4}` : ""} {x.status === "pending" ? money(x.requested ?? 0) : money(x.amount)}
                {x.kind === "cash" && x.change_given > 0 && <span className="small"> (given {money(x.cash_given ?? 0)}, change {money(x.change_given)})</span>}
                {x.status !== "pending" && x.requested !== null && x.amount > 0 && x.amount < x.requested && (
                  <span className="small"> — the card covered {money(x.amount)} of {money(x.requested)}</span>
                )}
                {x.note && <span className="small muted"> · {x.note}</span>}
              </span>
              <span className="small">
                {STATUS_LABEL[x.status]}
                {x.error && x.status !== "captured" && <span className="error"> {x.error}</span>}{" "}
                {sale.status === "open" && (x.status === "pending" || x.status === "approved") && (
                  <button className="link danger" onClick={() => act(() => del(`/api/sales/${sale.id}/tenders/${x.id}`))}>
                    {x.status === "pending" ? "Cancel on Terminal" : "Remove"}
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {sale.status === "open" && (
        <>
          <div className="due">
            <span>Due</span> <b>{money(t.due)}</b>
          </div>
          {pending && <p className="terminal-wait">Waiting for the customer on the Terminal…</p>}
          {!pending && t.due > 0 && sale.lines.length > 0 && (
            <div className="pay-buttons">
              <button className={panel === "cash" ? "primary" : ""} onClick={() => setPanel("cash")}>
                Cash
              </button>
              <button className={panel === "card" ? "primary" : ""} onClick={() => setPanel("card")} disabled={!manual && !squareReady} title={!manual && !squareReady ? "Square Terminal isn't set up" : undefined}>
                Card
              </button>
              <button className={panel === "square_gift_card" ? "primary" : ""} onClick={() => setPanel("square_gift_card")} disabled={!manual && !squareReady}>
                Gift card
              </button>
              <button className={panel === "comp" ? "primary" : ""} onClick={() => setPanel("comp")}>
                Comp
              </button>
            </div>
          )}
          {!pending && panel === "cash" && (
            <form
              className="pay-panel"
              onSubmit={(e) => {
                e.preventDefault();
                const c = parseMoney(amount);
                if (c) pay("cash", { given: c });
              }}
            >
              <div className="row wrap">
                {quickCash.map((v, i) => (
                  <button type="button" key={i} onClick={() => pay("cash", { given: v })}>
                    {i === 0 ? `Exact ${money(v)}` : money(v)}
                  </button>
                ))}
              </div>
              <label>
                Cash handed over ($)
                <span className="row tight">
                  <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
                  <button className="primary">Take cash</button>
                </span>
              </label>
              {parseMoney(amount) !== null && parseMoney(amount)! > t.due && <p className="big-change">Change: {money(parseMoney(amount)! - t.due)}</p>}
            </form>
          )}
          {!pending && (panel === "card" || panel === "square_gift_card") && (
            <form
              className="pay-panel"
              onSubmit={(e) => {
                e.preventDefault();
                pay(panel, { amount: parseMoney(amount), note: manual ? note : undefined });
              }}
            >
              <label>
                Amount ($)
                <span className="row tight">
                  <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
                  <button className="primary">{manual ? "Record payment" : "Send to Terminal"}</button>
                </span>
              </label>
              {manual ? (
                <label>
                  Note
                  <input value={note} onChange={(e) => setNote(e.target.value)} />
                </label>
              ) : (
                <p className="small muted">
                  {panel === "square_gift_card"
                    ? "If the gift card has less on it, the Terminal takes what's there and the rest stays due."
                    : "Lower the amount to split the sale across cards or with cash."}
                </p>
              )}
            </form>
          )}
          {!pending && panel === "comp" && (
            <form
              className="pay-panel"
              onSubmit={(e) => {
                e.preventDefault();
                pay("comp", { amount: parseMoney(amount), note });
              }}
            >
              <p className="small muted">Writes the amount off with no cash or card. Comps are reported separately.</p>
              <label>
                Amount ($)
                <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </label>
              <label>
                Reason
                <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Author event, staff coffee, replacement" required autoFocus />
              </label>
              <button className="primary">Comp it</button>
            </form>
          )}
          {t.total === 0 && sale.lines.length > 0 && (
            <button className="primary" onClick={() => act(() => post(`/api/sales/${sale.id}/complete`))}>
              Complete $0 sale
            </button>
          )}
        </>
      )}
    </div>
  );
}

function Receipt({ sale, act, mailReady }: { sale: Sale; act: (fn: () => Promise<{ sale: Sale }>) => Promise<unknown>; mailReady: boolean }) {
  const [email, setEmail] = useState(sale.receipt_email ?? "");
  const choose = (receipt: string) => act(() => patch(`/api/sales/${sale.id}`, { receipt, ...(receipt === "email" && email ? { receipt_email: email } : {}) }));
  return (
    <div className="receipt-choice">
      <span className="small muted">Receipt</span>
      <div className="row wrap">
        {(["none", "terminal", "email"] as const).map((r) => (
          <label key={r} className="check">
            <input type="radio" name="receipt" checked={(sale.receipt ?? "none") === r} onChange={() => choose(r)} disabled={r === "email" && !mailReady} />{" "}
            {r === "none" ? "None" : r === "terminal" ? "Card slip (amounts only)" : "Email (itemized)"}
          </label>
        ))}
      </div>
      {sale.receipt === "email" && (
        <input
          type="email"
          placeholder="customer@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onBlur={() => email !== (sale.receipt_email ?? "") && act(() => patch(`/api/sales/${sale.id}`, { receipt_email: email || null }))}
        />
      )}
      {sale.receipt === "terminal" && (
        <p className="small muted">The Terminal prints a slip for each card or gift card payment, showing the amount only. Cash and comps get no slip.</p>
      )}
      {!mailReady && <p className="small muted">Email receipts need the server's mail set up.</p>}
    </div>
  );
}

function ManualDate({ sale, act }: { sale: Sale; act: (fn: () => Promise<{ sale: Sale }>) => Promise<unknown> }) {
  return (
    <label className="card">
      Date of the sale
      <input type="date" value={sale.business_date ?? ""} onChange={(e) => act(() => patch(`/api/sales/${sale.id}`, { business_date: e.target.value }))} />
      <span className="small muted">Leave empty for today.</span>
    </label>
  );
}

function Finished({ sale, onNew, onChange, mailReady }: { sale: Sale; onNew: () => void; onChange: (s: Sale) => void; mailReady: boolean }) {
  const change = sale.totals.change;
  return (
    <div className="card finished">
      {sale.status === "completed" ? (
        <>
          <h2>Sale complete: {money(sale.totals.total)}</h2>
          {change > 0 && <p className="big-change">Change due: {money(change)}</p>}
          {sale.receipt_sent_at && <p className="ok">Receipt emailed to {sale.receipt_email}.</p>}
          {sale.receipt === "email" && !sale.receipt_sent_at && <p className="error">The email receipt didn't go out. Send it again below.</p>}
          <GiftCardStatus sale={sale} onChange={onChange} />
        </>
      ) : (
        <h2>{sale.void_reason === "Abandoned before payment" ? "Sale abandoned" : "Sale voided"}</h2>
      )}
      <p className="row wrap">
        <button className="primary big" onClick={onNew}>
          New sale
        </button>
        <Link to={`/sales/${sale.id}`} className="button">
          View sale
        </Link>
      </p>
      {sale.status === "completed" && mailReady && <EmailReceipt sale={sale} onSent={onChange} />}
    </div>
  );
}

export function EmailReceipt({ sale, onSent }: { sale: Sale; onSent: (s: Sale) => void }) {
  const [email, setEmail] = useState(sale.receipt_email ?? "");
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <form
      className="row wrap"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          onSent((await post<{ sale: Sale }>(`/api/sales/${sale.id}/receipt`, { email })).sale);
          setMsg(`Sent to ${email}.`);
        } catch (x) {
          setMsg((x as Error).message);
        }
      }}
    >
      <input type="email" placeholder="Email a receipt" value={email} onChange={(e) => setEmail(e.target.value)} required />
      <button>Send receipt</button>
      {msg && <span className="small">{msg}</span>}
    </form>
  );
}

function GiftCardForm({ initialGan, onAdd, onCancel }: { initialGan: string; onAdd: (gan: string, amount: number) => void; onCancel: () => void }) {
  const [gan, setGan] = useState(initialGan);
  const [amount, setAmount] = useState("");
  const [card, setCard] = useState<null | { status: string; balance: number | null; error?: string }>(null);
  const digits = gan.replace(/[\s-]/g, "");
  const valid = /^7783\d{12}$/.test(digits);
  useEffect(() => {
    setCard(null);
    if (!valid) return;
    get<{ status: string; card: { balance: number } | null }>(`/api/gift-cards/${digits}`)
      .then((r) => setCard({ status: r.status, balance: r.card?.balance ?? null }))
      .catch((e) => setCard({ status: "unknown", balance: null, error: (e as Error).message }));
  }, [digits, valid]);
  const blocked = card && !["new", "pending", "active", "unknown"].includes(card.status);
  return (
    <form
      className="card row wrap"
      onSubmit={(e) => {
        e.preventDefault();
        const c = parseMoney(amount);
        if (valid && c) onAdd(digits, c);
      }}
    >
      <strong className="wide">Sell or reload a Square gift card</strong>
      <label className="grow">
        Card number (scan the back of the card)
        <input value={gan} onChange={(e) => setGan(e.target.value)} inputMode="numeric" autoFocus placeholder="7783 …" />
      </label>
      <label>
        Amount ($)
        <input className="short" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required />
      </label>
      <button className="primary" disabled={!valid || !parseMoney(amount) || !!blocked}>
        {card?.status === "active" ? "Add reload" : "Add gift card"}
      </button>
      <button type="button" className="link" onClick={onCancel}>
        Cancel
      </button>
      <p className="wide small">
        {!digits ? (
          <span className="muted">The card's number is 16 digits starting with 7783.</span>
        ) : !valid ? (
          <span className="error">That isn't a Square gift card number (16 digits starting with 7783).</span>
        ) : !card ? (
          <span className="muted">Checking the card…</span>
        ) : card.error ? (
          <span className="error">{card.error}</span>
        ) : card.status === "active" ? (
          <span>Active card, balance {money(card.balance)}. The amount is added to it.</span>
        ) : card.status === "new" || card.status === "pending" ? (
          <span>New card. It's activated with this amount when the sale is paid.</span>
        ) : (
          <span className="error">Square says this card is {card.status}. It can't be loaded.</span>
        )}
      </p>
    </form>
  );
}

/** After a sale: which gift cards were loaded, and a retry if Square refused one. */
function GiftCardStatus({ sale, onChange }: { sale: Sale; onChange: (s: Sale) => void }) {
  const cards = sale.lines.filter((l) => l.gift_card_gan);
  const [busy, setBusy] = useState(false);
  if (!cards.length) return null;
  const failed = cards.some((l) => l.gift_card_status === "failed");
  return (
    <div className={failed ? "card warn" : ""}>
      {cards.map((l) => (
        <p key={l.id} className={l.gift_card_status === "failed" ? "error" : l.gift_card_status === "done" ? "ok" : ""}>
          Gift card ····{l.gift_card_gan!.slice(-4)}:{" "}
          {l.gift_card_status === "done"
            ? `${money(l.gross)} ${l.gift_card_action === "load" ? "added" : "loaded; the card is active"}.`
            : l.gift_card_status === "reversed"
              ? "taken back off the card (sale voided)."
              : l.gift_card_status === "failed"
                ? `not loaded yet. ${l.gift_card_error ?? ""}`
                : "waiting to be loaded."}
        </p>
      ))}
      {failed && (
        <button
          className="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              onChange((await post<{ sale: Sale }>(`/api/sales/${sale.id}/gift-cards/retry`)).sale);
            } finally {
              setBusy(false);
            }
          }}
        >
          Try loading again
        </button>
      )}
    </div>
  );
}

export const GiftCardStatusExport = GiftCardStatus;
