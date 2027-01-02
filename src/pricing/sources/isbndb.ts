import { fetchJson, HttpError, requireEnv } from "../../lib/http.ts";

export interface BookMetadata {
  isbn13: string;
  title: string | null;
  authors: string[];
  publisher: string | null;
  published: string | null;
  binding: string | null;
  pages: number | null;
  /** Publisher's list price in cents, used for buyback offers. */
  listPriceCents: number | null;
  coverUrl: string | null;
  subjects: string[];
  dewey: string | null;
}

interface IsbndbBook {
  title?: string;
  title_long?: string;
  authors?: string[];
  publisher?: string;
  date_published?: string;
  binding?: string;
  pages?: number;
  msrp?: number | string;
  image?: string;
  subjects?: string[];
  dewey_decimal?: string | string[];
}

/** Look up one ISBN in ISBNdb. Returns null when ISBNdb has no record. */
export async function isbndbLookup(isbn13: string): Promise<BookMetadata | null> {
  const key = requireEnv("ISBNDB_API_KEY");
  try {
    const data = await fetchJson<{ book?: IsbndbBook }>(`https://api2.isbndb.com/book/${isbn13}`, {
      headers: { Authorization: key, Accept: "application/json" },
    });
    const b = data.book;
    if (!b) return null;
    const msrp = b.msrp === undefined ? NaN : Number(b.msrp);
    return {
      isbn13,
      title: b.title_long ?? b.title ?? null,
      authors: b.authors ?? [],
      publisher: b.publisher ?? null,
      published: b.date_published ?? null,
      binding: b.binding ?? null,
      pages: b.pages ?? null,
      listPriceCents: Number.isFinite(msrp) && msrp > 0 ? Math.round(msrp * 100) : null,
      coverUrl: b.image ?? null,
      subjects: (b.subjects ?? []).filter((x) => typeof x === "string" && x.trim()),
      dewey: (Array.isArray(b.dewey_decimal) ? b.dewey_decimal[0] : b.dewey_decimal) ?? null,
    };
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return null;
    throw e;
  }
}
