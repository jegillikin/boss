import { useState, type FormEvent } from "react";
import { patch, post } from "../api.ts";
import { useStaff } from "../App.tsx";
import { useData } from "../hooks.ts";

interface Row {
  id: number;
  name: string;
  email: string;
  is_manager: boolean;
  is_inventory: boolean;
  is_sales: boolean;
  active: boolean;
  must_change_password: boolean;
}

export function StaffPage() {
  const me = useStaff();
  const { data, error, reload } = useData<{ staff: Row[] }>("/api/staff");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [roles, setRoles] = useState({ is_manager: false, is_inventory: true, is_sales: true });
  const [notice, setNotice] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const r = await post<{ temporaryPassword: string }>("/api/staff", { name, email, ...roles });
      setNotice(`${name} can sign in as ${email} with the temporary password ${r.temporaryPassword}. Give it to them now; it won't be shown again.`);
      setName("");
      setEmail("");
      setErr(null);
      reload();
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  };

  const toggle = async (row: Row, key: "is_manager" | "is_inventory" | "is_sales" | "active") => {
    try {
      await patch(`/api/staff/${row.id}`, { [key]: !row[key] });
      reload();
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  };

  const reset = async (row: Row) => {
    if (!confirm(`Reset ${row.name}'s password? They'll be signed out everywhere.`)) return;
    const r = await patch<{ temporaryPassword: string }>(`/api/staff/${row.id}`, { reset_password: true });
    setNotice(`${row.name}'s temporary password is ${r.temporaryPassword}. Give it to them now; it won't be shown again.`);
  };

  return (
    <>
      <h1>Staff</h1>
      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}
      {err && <p className="error">{err}</p>}
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Email</th>
            <th>Manager</th>
            <th>Inventory</th>
            <th>Sales</th>
            <th>Active</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {data?.staff.map((s) => (
            <tr key={s.id} className={s.active ? "" : "muted"}>
              <td>
                {s.name}{" "}
                <button
                  className="link small"
                  onClick={async () => {
                    const name = prompt("Name", s.name);
                    if (name && name !== s.name) await patch(`/api/staff/${s.id}`, { name }).then(reload);
                  }}
                >
                  rename
                </button>
                {s.must_change_password && <div className="small muted">hasn't set a password yet</div>}
              </td>
              <td>
                {s.email}{" "}
                <button
                  className="link small"
                  onClick={async () => {
                    const email = prompt(`New sign-in email for ${s.name}`, s.email);
                    if (!email || email === s.email) return;
                    try {
                      await patch(`/api/staff/${s.id}`, { email });
                      reload();
                    } catch (e2) {
                      setErr((e2 as Error).message);
                    }
                  }}
                >
                  change
                </button>
              </td>
              {(["is_manager", "is_inventory", "is_sales", "active"] as const).map((k) => (
                <td key={k}>
                  <input type="checkbox" checked={s[k]} disabled={s.id === me.id && (k === "is_manager" || k === "active")} onChange={() => toggle(s, k)} aria-label={`${s.name} ${k}`} />
                </td>
              ))}
              <td>
                <button className="link" onClick={() => reset(s)}>
                  Reset password
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form className="card row wrap" onSubmit={add}>
        <input placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} required />
        <input placeholder="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        {(["is_manager", "is_inventory", "is_sales"] as const).map((k) => (
          <label key={k} className="check">
            <input type="checkbox" checked={roles[k]} onChange={(e) => setRoles({ ...roles, [k]: e.target.checked })} />{" "}
            {k === "is_manager" ? "Manager" : k === "is_inventory" ? "Inventory" : "Sales"}
          </label>
        ))}
        <button className="primary">Add staff member</button>
      </form>
      <p className="muted small">Managers can do everything. Inventory clerks run intake and edit items. Sales clerks use checkout (Release 2) and can look items up.</p>
    </>
  );
}
