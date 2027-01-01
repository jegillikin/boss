import { HttpProblem } from "./auth.ts";

/** Small input readers: throw a 400 with a plain message when a field is wrong. */
type Obj = Record<string, unknown>;

export const body = (b: unknown): Obj => (b && typeof b === "object" && !Array.isArray(b) ? (b as Obj) : {});

export function str(o: Obj, key: string, opts: { required?: boolean; max?: number } = {}): string | null | undefined {
  const v = o[key];
  if (v === undefined) {
    if (opts.required) throw new HttpProblem(400, `${key} is required.`);
    return undefined;
  }
  if (v === null || v === "") {
    if (opts.required) throw new HttpProblem(400, `${key} is required.`);
    return null;
  }
  if (typeof v !== "string") throw new HttpProblem(400, `${key} must be text.`);
  const t = v.trim();
  if (opts.max && t.length > opts.max) throw new HttpProblem(400, `${key} is too long (max ${opts.max}).`);
  return t;
}

export function int(o: Obj, key: string, opts: { required?: boolean; min?: number; max?: number } = {}): number | null | undefined {
  const v = o[key];
  if (v === undefined) {
    if (opts.required) throw new HttpProblem(400, `${key} is required.`);
    return undefined;
  }
  if (v === null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isInteger(n)) throw new HttpProblem(400, `${key} must be a whole number.`);
  if (opts.min !== undefined && n < opts.min) throw new HttpProblem(400, `${key} must be at least ${opts.min}.`);
  if (opts.max !== undefined && n > opts.max) throw new HttpProblem(400, `${key} must be at most ${opts.max}.`);
  return n;
}

export function bool(o: Obj, key: string): boolean | undefined {
  const v = o[key];
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") throw new HttpProblem(400, `${key} must be true or false.`);
  return v;
}

export function oneOf<T extends string>(o: Obj, key: string, allowed: readonly T[]): T | null | undefined {
  const v = o[key];
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  if (typeof v !== "string" || !allowed.includes(v as T)) throw new HttpProblem(400, `${key} must be one of: ${allowed.join(", ")}.`);
  return v as T;
}

export const idParam = (params: unknown): number => {
  const n = Number((params as { id?: string })?.id);
  if (!Number.isInteger(n) || n <= 0) throw new HttpProblem(404, "Not found.");
  return n;
};

/** Build "SET a = $2, b = $3" from defined entries, starting after existing params. */
export function setClause(fields: Record<string, unknown>, startAt: number): { sql: string; values: unknown[] } {
  const entries = Object.entries(fields).filter(([, v]) => v !== undefined);
  return {
    sql: entries.map(([k], i) => `${k} = $${startAt + i}`).join(", "),
    values: entries.map(([, v]) => v),
  };
}
