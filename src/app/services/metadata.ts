import { fetchJson, hasEnv, HttpError } from "../../lib/http.ts";
import { isbndbLookup } from "../../pricing/sources/isbndb.ts";

export interface Metadata {
  source: "isbndb" | "openlibrary" | "google";
  title: string;
  subtitle: string | null;
  authors: string[];
  publisher: string | null;
  pubYear: number | null;
  binding: string | null;
  pages: number | null;
  listPriceCents: number | null;
  coverUrl: string | null;
  description: string | null;
}

const year = (s: string | null | undefined) => {
  const m = /\b(1[5-9]\d\d|20\d\d)\b/.exec(s ?? "");
  return m ? Number(m[1]) : null;
};

async function fromIsbndb(isbn13: string): Promise<Metadata | null> {
  if (!hasEnv("ISBNDB_API_KEY")) return null;
  const b = await isbndbLookup(isbn13);
  if (!b?.title) return null;
  return {
    source: "isbndb",
    title: b.title,
    subtitle: null,
    authors: b.authors,
    publisher: b.publisher,
    pubYear: year(b.published),
    binding: b.binding,
    pages: b.pages,
    listPriceCents: b.listPriceCents,
    coverUrl: b.coverUrl,
    description: null,
  };
}

async function fromOpenLibrary(isbn13: string): Promise<Metadata | null> {
  const key = `ISBN:${isbn13}`;
  const data = await fetchJson<Record<string, {
    title?: string;
    subtitle?: string;
    authors?: { name: string }[];
    publishers?: { name: string }[];
    publish_date?: string;
    number_of_pages?: number;
    cover?: { medium?: string; large?: string };
  }>>(`https://openlibrary.org/api/books?bibkeys=${key}&format=json&jscmd=data`);
  const b = data[key];
  if (!b?.title) return null;
  return {
    source: "openlibrary",
    title: b.title,
    subtitle: b.subtitle ?? null,
    authors: (b.authors ?? []).map((a) => a.name),
    publisher: b.publishers?.[0]?.name ?? null,
    pubYear: year(b.publish_date),
    binding: null,
    pages: b.number_of_pages ?? null,
    listPriceCents: null,
    coverUrl: b.cover?.large ?? b.cover?.medium ?? null,
    description: null,
  };
}

async function fromGoogle(isbn13: string): Promise<Metadata | null> {
  const data = await fetchJson<{ items?: { volumeInfo?: {
    title?: string;
    subtitle?: string;
    authors?: string[];
    publisher?: string;
    publishedDate?: string;
    pageCount?: number;
    description?: string;
    imageLinks?: { thumbnail?: string };
  } }[] }>(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn13}`);
  const v = data.items?.[0]?.volumeInfo;
  if (!v?.title) return null;
  return {
    source: "google",
    title: v.title,
    subtitle: v.subtitle ?? null,
    authors: v.authors ?? [],
    publisher: v.publisher ?? null,
    pubYear: year(v.publishedDate),
    binding: null,
    pages: v.pageCount ?? null,
    listPriceCents: null,
    coverUrl: v.imageLinks?.thumbnail?.replace(/^http:/, "https:") ?? null,
    description: v.description ?? null,
  };
}

/**
 * ISBNdb first (it has binding and list price), then Open Library, then
 * Google Books. Missing fields from ISBNdb are filled from the others.
 */
export async function lookupMetadata(isbn13: string): Promise<Metadata | null> {
  const errors: string[] = [];
  const attempt = async (f: (i: string) => Promise<Metadata | null>) => {
    try {
      return await f(isbn13);
    } catch (e) {
      if (!(e instanceof HttpError && e.status === 404)) errors.push((e as Error).message);
      return null;
    }
  };
  let best = await attempt(fromIsbndb);
  if (!best || !best.coverUrl || best.authors.length === 0) {
    const ol = await attempt(fromOpenLibrary);
    if (!best) best = ol;
    else if (ol) best = { ...best, coverUrl: best.coverUrl ?? ol.coverUrl, authors: best.authors.length ? best.authors : ol.authors };
  }
  if (!best || !best.coverUrl) {
    const g = await attempt(fromGoogle);
    if (!best) best = g;
    else if (g) best = { ...best, coverUrl: best.coverUrl ?? g.coverUrl, description: best.description ?? g.description };
  }
  if (!best && errors.length) throw new Error(errors.join(" | "));
  return best;
}
