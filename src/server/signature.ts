import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Square signs each webhook as base64(HMAC-SHA256(signatureKey, notificationUrl + rawBody))
 * in the x-square-hmacsha256-signature header. The URL must match the one
 * registered in the Square Developer Dashboard exactly.
 */
export function verifySquareSignature(rawBody: string, signature: string | undefined, url: string, key: string): boolean {
  if (!signature) return false;
  const expected = createHmac("sha256", key).update(url + rawBody).digest("base64");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}
