import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { money, post, type Batch } from "../api.ts";
import { useData } from "../hooks.ts";

export function BatchesPage() {
  const [showAll, setShowAll] = useState(false);
  const { data, error } = useData<{ batches: Batch[] }>(showAll ? "/api/batches" : "/api/batches?status=open");
  const nav = useNavigate();
  const suggested = `${new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" })} intake`;
  const [name, setName] = useState(suggested);

  const start = async () => {
    const { id } = await post<{ id: number }>("/api/batches", { name: name.trim() || suggested });
    nav(`/intake/${id}`);
  };

  return (
    <>
      <div className="row between">
        <h1>Intake</h1>
        <Link to="/items/new" className="button">
          Add item by hand
        </Link>
      </div>
      <div className="card row">
        <label className="grow">
          Batch name
          <input placeholder="e.g. Estate sale boxes 1–3" value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} />
        </label>
        <button className="primary" onClick={start}>
          Start a batch
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="row between">
        <h2>{showAll ? "All batches" : "Open batches"}</h2>
        <button className="link" onClick={() => setShowAll(!showAll)}>
          {showAll ? "Show open only" : "Show committed and cancelled too"}
        </button>
      </div>
      <table>
        <thead>
          <tr>
            <th>Batch</th>
            <th>Started</th>
            <th>By</th>
            <th className="num">Items</th>
            <th className="num">Drafts</th>
            <th className="num">Draft value</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {data?.batches.map((b) => (
            <tr key={b.id}>
              <td>
                <Link to={`/intake/${b.id}`}>{b.name || `Batch ${b.id}`}</Link>
              </td>
              <td>{new Date(b.started_at).toLocaleString()}</td>
              <td>{b.created_by_name}</td>
              <td className="num">{b.item_count}</td>
              <td className="num">{b.draft_count}</td>
              <td className="num">{money(b.draft_value)}</td>
              <td>
                {b.status === "committed"
                  ? `Committed${b.committed_by_name ? ` by ${b.committed_by_name}` : ""}`
                  : b.status === "cancelled"
                    ? `Cancelled${b.cancelled_by_name ? ` by ${b.cancelled_by_name}` : ""}`
                    : b.pending_count
                      ? `Looking up ${b.pending_count}`
                      : "Open"}
              </td>
            </tr>
          ))}
          {data && !data.batches.length && (
            <tr>
              <td colSpan={7} className="muted">
                No batches yet. Start one above, then scan books into it.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  );
}
