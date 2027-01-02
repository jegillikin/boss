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
  /** Subject headings, BISAC strings and categories from every source, for genre routing. */
  subjects: string[];
  dewey: string | null;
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
    subjects: b.subjects,
    dewey: b.dewey,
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
    subjects?: { name: string }[];
    classifications?: { dewey_decimal_class?: string[] };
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
    subjects: (b.subjects ?? []).map((x) => x.name).filter(Boolean).slice(0, 25),
    dewey: b.classifications?.dewey_decimal_class?.[0] ?? null,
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
    categories?: string[];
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
    subjects: v.categories ?? [],
    dewey: null,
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
  // ISBNdb first; Open Library and Google Books fill gaps (cover, authors) and add
  // subject evidence for genre routing when ISBNdb has little.
  const merge = (a: Metadata, b: Metadata | null): Metadata =>
    !b
      ? a
      : {
          ...a,
          coverUrl: a.coverUrl ?? b.coverUrl,
          authors: a.authors.length ? a.authors : b.authors,
          description: a.description ?? b.description,
          subjects: [...new Set([...a.subjects, ...b.subjects])].slice(0, 40),
          dewey: a.dewey ?? b.dewey,
        };
  let best = await attempt(fromIsbndb);
  const thin = (m: Metadata | null) => !m || !m.coverUrl || m.authors.length === 0 || (m.subjects.length < 3 && !m.dewey);
  if (thin(best)) {
    const ol = await attempt(fromOpenLibrary);
    best = best ? merge(best, ol) : ol;
  }
  if (thin(best)) {
    const g = await attempt(fromGoogle);
    best = best ? merge(best, g) : g;
  }
  if (!best && errors.length) throw new Error(errors.join(" | "));
  return best;
}
