import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toCsv } from "../lib/csv.ts";

function score(rows: Record<string, unknown>[]): { code: number; out: string } {
  const dir = mkdtempSync(join(tmpdir(), "boss-score-"));
  const file = join(dir, "r.csv");
  writeFileSync(file, toCsv(["isbn", "condition", "suggested", "verdict", "your_price"], rows));
  try {
    return { code: 0, out: execFileSync(process.execPath, ["--import", "tsx", "src/pricing/score.ts", file], { encoding: "utf8" }) };
  } catch (e) {
    const err = e as { status: number; stdout: string };
    return { code: err.status, out: err.stdout };
  }
}

test("passes at 80% ok and reports counts", () => {
  const rows = [
    ...Array.from({ length: 8 }, (_, i) => ({ isbn: `a${i}`, condition: "good", suggested: "10.00", verdict: "ok" })),
    { isbn: "h", condition: "good", suggested: "10.00", verdict: "high", your_price: "7.00" },
    { isbn: "l", condition: "good", suggested: "10.00", verdict: "low", your_price: "14.00" },
  ];
  const r = score(rows);
  assert.match(r.out, /ok 8 {2}· {2}too high 1 {2}· {2}too low 1/);
  assert.match(r.out, /RESULT: PASS/);
});

test("your_price alone sets the verdict, and a consistent bias suggests a market factor", () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({ isbn: `b${i}`, condition: "good", suggested: "10.00", your_price: "8.00" }));
  const r = score(rows);
  assert.match(r.out, /too high 6/);
  assert.match(r.out, /RESULT: NOT YET/);
  assert.match(r.out, /try marketFactor 0\.80/);
});

test("no reviewed rows exits non-zero", () => {
  assert.equal(score([{ isbn: "x", condition: "good", suggested: "10.00" }]).code, 1);
});
