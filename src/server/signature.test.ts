import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifySquareSignature } from "./signature.ts";

const url = "https://boss.example.com/webhooks/square";
const key = "test-key";
const body = '{"type":"terminal.checkout.updated"}';
const good = createHmac("sha256", key).update(url + body).digest("base64");

test("accepts a correct signature", () => {
  assert.equal(verifySquareSignature(body, good, url, key), true);
});

test("rejects a tampered body, wrong URL or missing header", () => {
  assert.equal(verifySquareSignature(body + " ", good, url, key), false);
  assert.equal(verifySquareSignature(body, good, url + "/", key), false);
  assert.equal(verifySquareSignature(body, undefined, url, key), false);
});
