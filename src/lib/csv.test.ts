import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCsv, toCsv } from "./csv.ts";

test("round-trips quoted fields with commas, quotes and newlines", () => {
  const rows = [{ a: 'Say "hi", friend', b: "line1\nline2" }, { a: "plain", b: "" }];
  const parsed = parseCsv(toCsv(["a", "b"], rows));
  assert.deepEqual(parsed, rows);
});

test("ignores a BOM and blank lines, trims cells", () => {
  const parsed = parseCsv("\uFEFFisbn, my_price\n\n9780140449136 , 12.50\n");
  assert.deepEqual(parsed, [{ isbn: "9780140449136", my_price: "12.50" }]);
});
