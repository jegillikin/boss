import { test } from "node:test";
import assert from "node:assert/strict";
import { isbn10To13, isbn13To10, parseIsbn, splitAddon } from "./isbn.ts";

test("converts between ISBN-10 and ISBN-13", () => {
  assert.equal(isbn10To13("0140449132"), "9780140449136");
  assert.equal(isbn13To10("9780140449136"), "0140449132");
  assert.equal(isbn13To10("9780306406157"), "0306406152");
});

test("handles an X check digit", () => {
  assert.equal(isbn13To10("9780804429573"), "080442957X");
  assert.deepEqual(parseIsbn("0-8044-2957-x"), { isbn13: "9780804429573", isbn10: "080442957X" });
});

test("979 ISBNs have no ISBN-10; invalid input is rejected", () => {
  assert.deepEqual(parseIsbn("979-10-90636-07-1"), { isbn13: "9791090636071", isbn10: null });
  assert.equal(parseIsbn("9780140449137"), null);
  assert.equal(parseIsbn("hello"), null);
});

test("restores a leading zero dropped by a spreadsheet", () => {
  assert.deepEqual(parseIsbn("801025540"), { isbn13: "9780801025549", isbn10: "0801025540" });
});

test("a scanned price add-on is split off the ISBN", () => {
  assert.deepEqual(splitAddon("9781943548507 52195"), { isbn: "9781943548507", addon: "52195", listPriceCents: 2195 });
  assert.equal(splitAddon("9781943548507 59999").listPriceCents, null);
  assert.equal(splitAddon("9780316565103").addon, null);
  assert.deepEqual(parseIsbn("9781943548507 52195"), { isbn13: "9781943548507", isbn10: "1943548501" });
});
