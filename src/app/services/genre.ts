/**
 * Assigns one of the store's 40 genre categories to a book from the evidence
 * the metadata lookups return: subject headings (Library of Congress style,
 * "World War, 1939-1945 -- Fiction"), BISAC strings ("FICTION / Mystery &
 * Detective / Cozy") and the Dewey number. The title is a weak last resort.
 *
 * It returns a category code plus `review: true` when the evidence is thin or
 * two categories are close, so a person checks it.
 */

export interface GenreInput {
  subjects: string[];
  dewey: string | null;
  title?: string | null;
}

export interface GenreResult {
  code: string | null;
  review: boolean;
  basis: string;
  scores: Record<string, number>;
}

type Rule = [code: string, pattern: RegExp, weight?: number];

// Genre words that only mean a genre when the book is fiction.
const FICTION_GENRES: Rule[] = [
  ["FIC-MYST", /\b(mystery|mysteries|detective|detectives|sleuths?|whodunits?|cozy)\b/],
  ["FIC-THRILL", /\b(thrillers?|suspense|crime|espionage|spy|spies|legal|psychological)\b/],
  ["FIC-ROM", /\b(romance|romances|love stories|romantic)\b/],
  ["FIC-SCI-FI", /\b(science fiction|space opera|cyberpunk|dystopias?|dystopian|time travel|robots?|extraterrestrial|aliens?)\b/],
  ["FIC-FANT", /\b(fantasy|magic|dragons?|wizards?|sword and sorcery|magical realism|elves|quests?)\b/],
  ["FIC-HORR", /\b(horror|gothic|ghost stories|ghosts?|vampires?|zombies?|supernatural|occult)\b/],
  ["FIC-ADV", /\b(adventure|adventures|action|sea stories|survival|war stories|military)\b/],
  ["FIC-WEST", /\b(westerns?|western stories|frontier|cowboys?|ranch)\b/],
  ["FIC-HIST", /\b(historical|history|world war|civil war|middle ages|medieval|regency|victorian)\b/],
  ["FIC-GEN", /\b(literary|general|contemporary|domestic|family life|coming of age)\b/, 1],
];

// Literature forms: true whether or not the word "fiction" appears.
const LITERARY_FORMS: Rule[] = [
  ["LIT-SHORT", /\b(short stories|short story|anthologies|anthology|literary collections|collections)\b/],
  ["LIT-POETRY", /\b(poetry|poems|poets?|verse|sonnets|epic poetry|haiku)\b/],
  ["LIT-DRAMA", /\b(drama|plays|playwrights?|screenplays?|tragedies|comedies)\b/],
  ["LIT-GRAPHIC", /\b(comics|comic books?|graphic novels?|manga|cartoons|comic strips)\b/],
];

// Non-fiction areas.
const NONFICTION: Rule[] = [
  ["REL-SACRED", /\b(bibles?|quran|koran|torah|scriptures?|concordances?|psalms|gospels|new testament|old testament|talmud|apocrypha)\b/, 4],
  ["REL-THEOL", /\b(theology|doctrines?|apologetics|church history|comparative religion|christianity|catholic church|ecclesiology|papacy|religions?|religious|judaism|islam|buddhism|hinduism|reformation|saints)\b/],
  ["REL-FAITH", /\b(devotional|devotions|prayers?|worship|sermons|spiritual life|christian life|meditations|spiritual formation|inspirational|hymns|bible study|discipleship)\b/, 4],
  ["REL-SPIRIT", /\b(new age|occultism|occult|astrology|tarot|divination|mysticism|paranormal|spiritualism|witchcraft|wicca|crystals|psychic|esoteric|body, mind & spirit)\b/, 4],
  ["SOC-HIST", /\b(history|historical|archaeology|antiquities|civilizations?|military history|world war|civil war|revolution|ancient|medieval|middle ages)\b/],
  ["BIO-MEM", /\b(biography|biographies|autobiography|memoirs?|diaries|correspondence|personal narratives)\b/, 4],
  ["SOC-POL", /\b(politics|political|government|public policy|diplomacy|international relations|elections|democracy|presidents)\b/],
  ["SOC-SOC", /\b(sociology|anthropology|social|cultural studies|culture|demography|race relations|women'?s studies|gender|ethnic|folklore|journalism|popular culture)\b/],
  ["SOC-PHIL", /\b(philosophy|philosophers|ethics|logic|existentialism|moral|metaphysics|epistemology|stoicism)\b/],
  ["SOC-PSYCH", /\b(psychology|self-help|self help|self-actualization|motivation|personal growth|happiness|success|mindfulness|self-esteem|emotions)\b/],
  ["SOC-LAW", /\b(law|legal|criminology|criminal justice|police|prisons?|courts|true crime|crime|murder|criminals)\b/],
  ["SOC-FAMILY", /\b(parenting|marriage|family|families|child rearing|relationships|dating|divorce|child development|motherhood|fatherhood)\b/],
  ["SCI-GEN", /\b(science|sciences|physics|chemistry|biology|astronomy|mathematics|math|cosmology|evolution|genetics|quantum)\b/],
  ["SCI-NATURE", /\b(nature|ecology|environment|environmental|conservation|geology|climate|agriculture|farming|forestry|zoology|animals|birds|pets|dogs|cats|horses|veterinary|wildlife|natural history|plants|trees|insects)\b/],
  ["SCI-HEALTH", /\b(medicine|medical|health|nutrition|anatomy|diseases?|wellness|diet|diets|nursing|mental health|cancer)\b/],
  ["TECH-COMP", /\b(computers?|computing|programming|software|engineering|electronics|technology|internet|computer science|artificial intelligence)\b/],
  ["BUS-FIN", /\b(business|economics|finance|financial|investing|investments|management|accounting|marketing|entrepreneurs?|entrepreneurship|money|personal finance|leadership)\b/],
  ["EDU-LANG", /\b(education|teaching|language|languages|linguistics|grammar|dictionaries|english language|study guides|textbooks|foreign language)\b/],
  ["ART-DESIGN", /\b(art|arts|painting|paintings|drawing|sculpture|photography|architecture|design|artists|illustration)\b/],
  ["ART-MUSIC", /\b(music|musicians|dance|theater|theatre|performing arts|opera|film|films|motion pictures|television|songs)\b/],
  ["LIFE-FOOD", /\b(cooking|cookbooks?|cookery|recipes|food|baking|wine|beverages|cuisine|coffee)\b/, 4],
  ["LIFE-HOME", /\b(gardening|gardens|house|houses|home improvement|diy|do-it-yourself|interior decoration|interior design|sewing|knitting|quilting|woodworking|crafts|handicraft|needlework)\b/, 4],
  ["LIFE-TRAVEL", /\b(travel|guidebooks|description and travel|maps|atlases|geography|voyages|travelers)\b/, 4],
  ["LIFE-SPORT", /\b(sports|games|recreation|fitness|exercise|outdoor|hiking|fishing|hunting|baseball|football|basketball|golf|chess|puzzles|hobbies|camping)\b/],
];

const FICTION_MARK = /\b(fiction|novels?|fictitious|stories|tales)\b/;
const JUVENILE = /\b(juvenile|children'?s|picture books?|easy readers?|board books?|middle grade|stories for children)\b/;
const YOUNG_ADULT = /\b(young adult|teen|teens|adolescents?|ya fiction)\b/;

/** Dewey number → category, with its weight. Handles fiction and biography specially. */
function fromDewey(raw: string | null): { code: string; weight: number; fiction?: boolean; juvenile?: boolean } | null {
  if (!raw) return null;
  const d = raw.trim().toUpperCase();
  if (/^\[?(FIC|F)\]?$/.test(d)) return { code: "FIC-GEN", weight: 2, fiction: true };
  if (/^\[?E\]?$/.test(d)) return { code: "FIC-CHILD", weight: 5, juvenile: true };
  const m = /^(\d{3})(\.\d+)?/.exec(d);
  if (!m) return null;
  const n = Number(m[1]);
  const frac = m[2] ?? "";
  // Standard subdivision -092 is biography, in any class.
  if (/^\.(\d*?)092/.test(frac) || (n >= 920 && n <= 929)) return { code: "BIO-MEM", weight: 4 };
  const r = (lo: number, hi: number) => n >= lo && n <= hi;
  if (r(4, 6)) return { code: "TECH-COMP", weight: 4 };
  if (r(70, 79)) return { code: "SOC-SOC", weight: 3 };
  if (r(130, 139)) return { code: "REL-SPIRIT", weight: 4 };
  if (r(150, 159)) return { code: "SOC-PSYCH", weight: 4 };
  if (r(100, 199)) return { code: "SOC-PHIL", weight: 4 };
  if (r(220, 229)) return { code: "REL-SACRED", weight: 4 };
  if ([242, 248, 252, 264].includes(n) || r(245, 246)) return { code: "REL-FAITH", weight: 4 };
  if (r(200, 299)) return { code: "REL-THEOL", weight: 4 };
  if (n === 306 && frac.startsWith(".8")) return { code: "SOC-FAMILY", weight: 4 };
  if (r(320, 329)) return { code: "SOC-POL", weight: 4 };
  if (r(330, 339)) return { code: "BUS-FIN", weight: 4 };
  if (r(340, 349) || r(363, 365)) return { code: "SOC-LAW", weight: 4 };
  if (r(355, 359)) return { code: "SOC-HIST", weight: 3 };
  if (r(370, 379)) return { code: "EDU-LANG", weight: 4 };
  if (r(300, 399)) return { code: "SOC-SOC", weight: 3 };
  if (r(400, 499)) return { code: "EDU-LANG", weight: 4 };
  if (r(550, 559) || n === 577 || r(580, 599)) return { code: "SCI-NATURE", weight: 4 };
  if (r(500, 579)) return { code: "SCI-GEN", weight: 4 };
  if (r(610, 619)) return { code: "SCI-HEALTH", weight: 4 };
  if (r(620, 629) || r(660, 679) || r(690, 699)) return { code: "TECH-COMP", weight: 3 };
  if (n === 635 || r(640, 640) || r(642, 648) || r(680, 689)) return { code: "LIFE-HOME", weight: 4 };
  if (r(630, 639)) return { code: "SCI-NATURE", weight: 4 };
  if (n === 641) return { code: "LIFE-FOOD", weight: 5 };
  if (n === 649) return { code: "SOC-FAMILY", weight: 4 };
  if (r(650, 659)) return { code: "BUS-FIN", weight: 4 };
  if (r(745, 746)) return { code: "LIFE-HOME", weight: 4 };
  if (r(780, 792)) return { code: "ART-MUSIC", weight: 4 };
  if (r(793, 799)) return { code: "LIFE-SPORT", weight: 4 };
  if (r(700, 779)) return { code: "ART-DESIGN", weight: 4 };
  if (n === 808 && frac.startsWith(".8")) return { code: "LIT-SHORT", weight: 4 };
  if (r(810, 899)) {
    const form = n % 10; // 8x1 poetry, 8x2 drama, 8x3 fiction, 8x4 essays, 8x6 letters
    if (form === 1) return { code: "LIT-POETRY", weight: 4 };
    if (form === 2) return { code: "LIT-DRAMA", weight: 4 };
    // Classical Latin and Greek (87x, 88x): form 3 is epic poetry.
    if (form === 3 && r(870, 889)) return { code: "LIT-POETRY", weight: 3 };
    if (form === 3) return { code: "FIC-GEN", weight: 3, fiction: true };
    if (form === 6) return { code: "BIO-MEM", weight: 3 };
    return { code: "LIT-SHORT", weight: 2 };
  }
  if (r(800, 809)) return { code: "LIT-SHORT", weight: 2 };
  if (r(910, 919)) return { code: "LIFE-TRAVEL", weight: 4 };
  if (r(900, 999)) return { code: "SOC-HIST", weight: 4 };
  return null;
}

/** Split "A -- B" (LCSH) and "A / B" (BISAC) into a main heading and its subdivisions. */
function parts(subject: string): { main: string; subs: string[] } {
  const bits = subject
    .toLowerCase()
    .split(/\s+--\s+|\s+\/\s+|\s+>\s+/)
    .map((s) => s.replace(/[.,;:]+$/, "").trim())
    .filter(Boolean);
  return { main: bits[0] ?? "", subs: bits.slice(1) };
}

export function classify(input: GenreInput): GenreResult {
  const scores: Record<string, number> = {};
  const why: Record<string, string[]> = {};
  const add = (code: string, w: number, because: string) => {
    scores[code] = (scores[code] ?? 0) + w;
    (why[code] ??= []).includes(because) || why[code]!.push(because);
  };

  const subjects = input.subjects.map((s) => s.trim()).filter(Boolean);
  const all = subjects.map((s) => s.toLowerCase()).join(" | ");
  const dewey = fromDewey(input.dewey);

  const fiction = FICTION_MARK.test(all) || !!dewey?.fiction;
  const juvenile = JUVENILE.test(all) || !!dewey?.juvenile;
  const youngAdult = YOUNG_ADULT.test(all);

  // Audience first: the children's and YA sections win over genre.
  if (youngAdult) add("FIC-YA", 8, "young adult subject");
  else if (juvenile) add("FIC-CHILD", 8, input.dewey && dewey?.juvenile ? `Dewey ${input.dewey}` : "children's subject");

  for (const s of subjects) {
    const { main, subs } = parts(s);
    // LCSH: the main heading is strong evidence, subdivisions ("-- History") weak.
    // BISAC ("FICTION / Thrillers / Legal"): the second level names the genre.
    const bisac = s.includes(" / ");
    const pieces: [string, number][] = bisac
      ? [[main, 0.5], ...subs.map((x, i): [string, number] => [x, i === 0 ? 1.2 : 0.3])]
      : [[main, 1], ...subs.map((x): [string, number] => [x, 0.4])];
    for (const [text, scale] of pieces) {
      if (!text) continue;
      for (const [code, re, w = 3] of LITERARY_FORMS) if (re.test(text)) add(code, w * Math.max(scale, 0.8), s);
      if (fiction) {
        for (const [code, re, w = 3] of FICTION_GENRES) if (re.test(text)) add(code, w * scale, s);
      } else {
        for (const [code, re, w = 3] of NONFICTION) {
          // A biography subdivision ("Lincoln, Abraham -- Biography") is as strong as a heading.
          const sc = code === "BIO-MEM" ? 1 : scale;
          if (re.test(text)) add(code, w * sc, s);
        }
      }
    }
  }
  if (fiction) add("FIC-GEN", 1, "marked as fiction");
  if (dewey) add(dewey.code, dewey.weight, `Dewey ${input.dewey}`);

  // Title, only as a weak hint.
  let titleOnly = false;
  if (!Object.keys(scores).length && input.title) {
    const t = input.title.toLowerCase();
    const rules = [...LITERARY_FORMS, ...NONFICTION, ["FIC-GEN", /\ba novel\b/] as Rule];
    for (const [code, re] of rules) if (re.test(t)) add(code, 1, `title "${input.title}"`);
    titleOnly = Object.keys(scores).length > 0;
  }

  // A specific fiction genre beats "general fiction".
  const specific = Object.entries(scores).some(([c, v]) => c.startsWith("FIC-") && c !== "FIC-GEN" && c !== "FIC-CHILD" && c !== "FIC-YA" && v >= 3);
  if (specific && scores["FIC-GEN"]) scores["FIC-GEN"] /= 3;
  // ...unless the publisher's BISAC code files it as Classics or Literary: then
  // it's a real contender, and a close call with the genre gets a review flag.
  for (const s of subjects) {
    const m = /^fiction\s*\/\s*(classics|literary)\b/i.exec(s);
    if (m) add("FIC-GEN", 3, s);
  }

  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [top, second] = ranked;
  if (!top) return { code: null, review: true, basis: "No subject or Dewey information found", scores };

  const review = titleOnly || top[1] < 3 || (!!second && second[1] >= top[1] * 0.6);
  const basis = [
    why[top[0]]!.slice(0, 3).join("; "),
    review && second ? `close to ${second[0]}` : "",
    titleOnly ? "title only" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const rounded = Object.fromEntries(ranked.map(([c, v]) => [c, Math.round(v * 10) / 10]));
  return { code: top[0], review, basis, scores: rounded };
}
