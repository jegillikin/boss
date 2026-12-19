import { randomUUID } from "node:crypto";
import { fetchJson, requireEnv } from "../lib/http.ts";

export interface Money {
  amount: number;
  currency: "USD";
}
export const usd = (cents: number): Money => ({ amount: cents, currency: "USD" });

export function squareBase(): string {
  return (process.env.SQUARE_ENV || "sandbox") === "production"
    ? "https://connect.squareup.com"
    : "https://connect.squareupsandbox.com";
}

/** Call a Square REST endpoint. All BOSS Square traffic goes through here. */
export async function square<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
  return fetchJson<T>(squareBase() + path, {
    method,
    headers: {
      Authorization: `Bearer ${requireEnv("SQUARE_ACCESS_TOKEN")}`,
      "Square-Version": process.env.SQUARE_VERSION || "2025-10-16",
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export const idem = () => randomUUID();

export const locationId = () => requireEnv("SQUARE_LOCATION_ID");
export const deviceId = () => requireEnv("SQUARE_DEVICE_ID");
