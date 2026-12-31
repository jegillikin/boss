/** ISBN helpers. Amazon book ASINs are usually the ISBN-10. */

export function normalizeIsbn(raw: string): string {
  return raw.replace(/[^0-9Xx]/g, "").toUpperCase();
}

export function isValidIsbn13(isbn: string): boolean {
  if (!/^\d{13}$/.test(isbn)) return false;
  const sum = [...isbn].reduce((s, d, i) => s + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  return sum % 10 === 0;
}

export function isValidIsbn10(isbn: string): boolean {
  if (!/^\d{9}[\dX]$/.test(isbn)) return false;
  const sum = [...isbn].reduce((s, d, i) => s + (d === "X" ? 10 : Number(d)) * (10 - i), 0);
  return sum % 11 === 0;
}

export function isbn10To13(isbn10: string): string {
  const core = "978" + isbn10.slice(0, 9);
  const sum = [...core].reduce((s, d, i) => s + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  return core + ((10 - (sum % 10)) % 10);
}

/** Only 978-prefixed ISBN-13s have an ISBN-10. */
export function isbn13To10(isbn13: string): string | null {
  if (!isbn13.startsWith("978")) return null;
  const core = isbn13.slice(3, 12);
  const sum = [...core].reduce((s, d, i) => s + Number(d) * (10 - i), 0);
  const check = (11 - (sum % 11)) % 11;
  return core + (check === 10 ? "X" : String(check));
}

/** Returns { isbn13, isbn10 } for any valid ISBN input, or null. */
export function parseIsbn(raw: string): { isbn13: string; isbn10: string | null } | null {
  let n = normalizeIsbn(raw);
  // Spreadsheets drop the leading zero of ISBN-10s such as 0801025540; 9-digit SBNs need it too.
  if (/^\d{8}[\dX]$/.test(n)) n = "0" + n;
  if (isValidIsbn13(n)) return { isbn13: n, isbn10: isbn13To10(n) };
  if (isValidIsbn10(n)) return { isbn13: isbn10To13(n), isbn10: n };
  return null;
}
