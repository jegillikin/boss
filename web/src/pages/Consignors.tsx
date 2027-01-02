import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { money, patch, post, type Consignor } from "../api.ts";
import { useStaff } from "../App.tsx";
import { useData } from "../hooks.ts";

export function ConsignorsPage() {
  const staff = useStaff();
  const { data, error, reload } = useData<{ consignors: Consignor[] }>("/api/consignors");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [split, setSplit] = useState("60");
  const [msg, setMsg] = useState<string | null>(null);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await post("/api/consignors", { name, email: email || null, phone: phone || null, default_split_pct: Number(split) });
      setName("");
      setEmail("");
      setPhone("");
      setMsg(null);
      reload();
    } catch (err) {
      setMsg((err as Error).message);
    }
  };

  return (
    <>
      <h1>Consignors</h1>
      {error && <p className="error">{error}</p>}
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Contact</th>
            <th className="num">Their share</th>
            <th className="num">Titles</th>
            <th className="num">Copies</th>
            <th className="num">Owed</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {data?.consignors.map((c) => (
            <tr key={c.id} className={c.active ? "" : "muted"}>
              <td>
                <Link to={`/items?consignor_id=${c.id}`}>{c.name}</Link>
              </td>
              <td className="small">{[c.email, c.phone].filter(Boolean).join(" · ")}</td>
              <td className="num">
                {staff.is_manager ? (
                  <input
                    className="short num"
                    defaultValue={c.default_split_pct}
                    inputMode="numeric"
                    onBlur={(e) => Number(e.target.value) !== c.default_split_pct && patch(`/api/consignors/${c.id}`, { default_split_pct: Number(e.target.value) }).then(reload)}
                    aria-label={`${c.name}'s share`}
                  />
                ) : (
                  c.default_split_pct
                )}
                %
              </td>
              <td className="num">{c.titles}</td>
              <td className="num">
                {c.copies}
                {c.copies_in_drafts > 0 && <div className="small muted">{c.copies_in_drafts} not yet committed</div>}
              </td>
              <td className="num">{staff.is_manager ? <Link to={`/consignors/${c.id}`}>{money(c.balance_owed)}</Link> : money(c.balance_owed)}</td>
              <td>
                {staff.is_manager && (
                  <button className="link" onClick={() => patch(`/api/consignors/${c.id}`, { active: !c.active }).then(reload)}>
                    {c.active ? "Deactivate" : "Reactivate"}
                  </button>
                )}
              </td>
            </tr>
          ))}
          {data && !data.consignors.length && (
            <tr>
              <td colSpan={7} className="muted">
                No consignors yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="muted small">The share is the consignor's percentage of each sale. Amounts owed start building up once checkout arrives in Release 2.</p>
      {staff.is_manager && (
        <form className="card row wrap" onSubmit={add}>
          <input placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} required />
          <input placeholder="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <input placeholder="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <label className="check">
            Share{" "}
            <input className="short" inputMode="numeric" value={split} onChange={(e) => setSplit(e.target.value)} required />%
          </label>
          <button className="primary">Add consignor</button>
          {msg && <span className="error">{msg}</span>}
        </form>
      )}
    </>
  );
}
