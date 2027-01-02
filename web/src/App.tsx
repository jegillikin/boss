import { createContext, useCallback, useContext, useEffect, useState, type FormEvent } from "react";
import { Navigate, NavLink, Route, Routes } from "react-router-dom";
import { ApiError, get, onAuthProblem, post, type Staff } from "./api.ts";
import { AddItemPage } from "./pages/AddItem.tsx";
import { BatchPage } from "./pages/Batch.tsx";
import { BatchesPage } from "./pages/Batches.tsx";
import { ConsignorsPage } from "./pages/Consignors.tsx";
import { ItemPage } from "./pages/Item.tsx";
import { ItemsPage } from "./pages/Items.tsx";
import { SettingsPage } from "./pages/Settings.tsx";
import { StaffPage } from "./pages/Staff.tsx";
import { ClosePage } from "./pages/Close.tsx";
import { ConsignorLedgerPage } from "./pages/ConsignorLedger.tsx";
import { RegisterPage } from "./pages/Register.tsx";
import { ReportsPage } from "./pages/Reports.tsx";
import { SaleDetailPage, SalesPage } from "./pages/Sales.tsx";

const StaffCtx = createContext<Staff | null>(null);
export const useStaff = () => useContext(StaffCtx)!;
export const can = (s: Staff, role: "manager" | "inventory" | "sales") =>
  s.is_manager || (role === "inventory" && s.is_inventory) || (role === "sales" && s.is_sales);

export function App() {
  const [staff, setStaff] = useState<Staff | null | undefined>(undefined);
  const [mustChange, setMustChange] = useState(false);

  const load = useCallback(async () => {
    try {
      const { staff } = await get<{ staff: Staff }>("/api/auth/me");
      setStaff(staff);
      setMustChange(staff.must_change_password);
    } catch {
      setStaff(null);
    }
  }, []);

  useEffect(() => {
    onAuthProblem((status) => {
      if (status === 401) setStaff(null);
      else setMustChange(true);
    });
    load();
  }, [load]);

  if (staff === undefined) return <p className="center muted">Loading…</p>;
  if (staff === null) return <Login onDone={load} />;
  if (mustChange) return <ChangePassword forced onDone={load} />;

  const signOut = async () => {
    await post("/api/auth/logout");
    setStaff(null);
  };

  return (
    <StaffCtx.Provider value={staff}>
      <header className="top">
        <span className="brand"><img src="/icon.svg" alt="" className="logo" />BOSS <span className="version">v{__BOSS_VERSION__}</span></span>
        <nav>
          {can(staff, "sales") && <NavLink to="/register">Register</NavLink>}
          {can(staff, "sales") && <NavLink to="/sales">Sales</NavLink>}
          {can(staff, "inventory") && <NavLink to="/intake">Intake</NavLink>}
          <NavLink to="/items">Items</NavLink>
          {can(staff, "inventory") && <NavLink to="/consignors">Consignors</NavLink>}
          {can(staff, "sales") && <NavLink to="/close">Close</NavLink>}
          {can(staff, "sales") && <NavLink to="/reports">Reports</NavLink>}
          {staff.is_manager && <NavLink to="/staff">Staff</NavLink>}
          {staff.is_manager && <NavLink to="/settings">Settings</NavLink>}
        </nav>
        <span className="who">
          {staff.name}
          <NavLink to="/password">Password</NavLink>
          <button className="link" onClick={signOut}>
            Sign out
          </button>
        </span>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<Navigate to={can(staff, "sales") ? "/register" : can(staff, "inventory") ? "/intake" : "/items"} replace />} />
          <Route path="/register" element={<RegisterPage key="reg" />} />
          <Route path="/register/:id" element={<RegisterPage key="reg" />} />
          <Route path="/manual-sale" element={<RegisterPage key="man" manual />} />
          <Route path="/manual-sale/:id" element={<RegisterPage key="man" manual />} />
          <Route path="/sales" element={<SalesPage />} />
          <Route path="/sales/:id" element={<SaleDetailPage />} />
          <Route path="/close" element={<ClosePage />} />
          <Route path="/reports" element={<ReportsPage />} />
          <Route path="/consignors/:id" element={<ConsignorLedgerPage />} />
          <Route path="/intake" element={<BatchesPage />} />
          <Route path="/intake/:id" element={<BatchPage />} />
          <Route path="/items" element={<ItemsPage />} />
          <Route path="/items/new" element={<AddItemPage />} />
          <Route path="/items/:id" element={<ItemPage />} />
          <Route path="/consignors" element={<ConsignorsPage />} />
          <Route path="/staff" element={<StaffPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/password" element={<ChangePassword onDone={() => history.back()} />} />
          <Route path="*" element={<p>Page not found.</p>} />
        </Routes>
      </main>
    </StaffCtx.Provider>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post("/api/auth/login", { email, password });
      onDone();
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card narrow" onSubmit={submit}>
      <img src="/icon.svg" alt="" className="login-logo" />
      <h1>BOSS <span className="version">v{__BOSS_VERSION__}</span></h1>
      <p className="muted">Jason's Books &amp; Coffee</p>
      <label>
        Email
        <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
      </label>
      <label>
        Password
        <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </label>
      {error && <p className="error">{error}</p>}
      <button className="primary" disabled={busy}>
        Sign in
      </button>
    </form>
  );
}

export function ChangePassword({ forced, onDone }: { forced?: boolean; onDone: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== again) return setError("The new passwords don't match.");
    try {
      await post("/api/auth/password", { current, new: next });
      onDone();
    } catch (err) {
      setError((err as ApiError).message);
    }
  };
  return (
    <form className="card narrow" onSubmit={submit}>
      <h1>{forced ? "Set your password" : "Change password"}</h1>
      {forced && <p className="muted">Replace the temporary password with one of your own (at least 10 characters).</p>}
      <label>
        {forced ? "Temporary password" : "Current password"}
        <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
      </label>
      <label>
        New password
        <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={10} />
      </label>
      <label>
        New password again
        <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />
      </label>
      {error && <p className="error">{error}</p>}
      <button className="primary">Save password</button>
    </form>
  );
}
