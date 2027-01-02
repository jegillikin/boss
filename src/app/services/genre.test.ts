import { test } from "node:test";
import assert from "node:assert/strict";
import { classify } from "./genre.ts";

const c = (subjects: string[], dewey: string | null = null, title: string | null = null) => classify({ subjects, dewey, title });

test("BISAC mystery heading", () => {
  const r = c(["FICTION / Mystery & Detective / Cozy / General", "Women detectives -- Fiction"]);
  assert.equal(r.code, "FIC-MYST");
  assert.equal(r.review, false);
});

test("LCSH 'Detective and mystery stories' counts as fiction", () => {
  assert.equal(c(["Detective and mystery stories", "Private investigators -- England -- Fiction"]).code, "FIC-MYST");
});

test("epic poetry beats the fiction Dewey form", () => {
  const r = c(["Epic poetry, Greek", "Odysseus (Greek mythology) -- Poetry"], "883.01");
  assert.equal(r.code, "LIT-POETRY");
  assert.equal(r.review, false);
});

test("children's and YA audiences win over genre", () => {
  assert.equal(c(["JUVENILE FICTION / Animals / Bears", "Bears -- Juvenile fiction"]).code, "FIC-CHILD");
  assert.equal(c(["YOUNG ADULT FICTION / Fantasy / Epic", "Magic -- Fiction"]).code, "FIC-YA");
  assert.equal(c([], "E").code, "FIC-CHILD");
});

test("cookbook, Bible, devotional by subject and Dewey", () => {
  assert.equal(c(["Cooking, American"], "641.5973").code, "LIFE-FOOD");
  assert.equal(c(["Bible. English. New Revised Standard"], "220.5").code, "REL-SACRED");
  assert.equal(c(["Devotional calendars"], "242.2").code, "REL-FAITH");
});

test("history vs historical fiction", () => {
  assert.equal(c(["World War, 1939-1945 -- Campaigns -- France"], "940.5421").code, "SOC-HIST");
  assert.equal(c(["World War, 1939-1945 -- France -- Fiction", "Historical fiction"], "813.6").code, "FIC-HIST");
});

test("biography: subdivision and Dewey -092", () => {
  assert.equal(c(["Lincoln, Abraham, 1809-1865 -- Biography"], "973.7092").code, "BIO-MEM");
  assert.equal(c(["Presidents -- United States"], "973.7092").code, "BIO-MEM");
});

test("crime: thriller in fiction, law in non-fiction", () => {
  assert.equal(c(["FICTION / Thrillers / Legal", "Lawyers -- Fiction"]).code, "FIC-THRILL");
  assert.equal(c(["Murder -- Kansas -- Case studies", "True crime"], "364.1523").code, "SOC-LAW");
});

test("Dewey alone places non-fiction", () => {
  assert.equal(c([], "635.9").code, "LIFE-HOME");
  assert.equal(c([], "636.7").code, "SCI-NATURE");
  assert.equal(c([], "005.133").code, "TECH-COMP");
  assert.equal(c([], "917.74").code, "LIFE-TRAVEL");
  assert.equal(c([], "796.357").code, "LIFE-SPORT");
});

test("nothing to go on: no genre, flagged", () => {
  const r = c([]);
  assert.equal(r.code, null);
  assert.equal(r.review, true);
});

test("split evidence is flagged for review", () => {
  const r = c(["Religion and science", "Science -- Religious aspects"]);
  assert.equal(r.review, true);
});

test("title alone is a guess and always flagged", () => {
  const r = c([], null, "The Joy of Cooking");
  assert.equal(r.code, "LIFE-FOOD");
  assert.equal(r.review, true);
  assert.match(r.basis, /title only/);
});

test("fiction with no genre words is general fiction, flagged as a weak call", () => {
  const r = c(["Fiction"]);
  assert.equal(r.code, "FIC-GEN");
  assert.equal(r.review, true);
});

test("BISAC sub-genres stay under their genre; confident calls aren't flagged", () => {
  const rom = c(["FICTION / Romance / Historical / Regency"]);
  assert.equal(rom.code, "FIC-ROM");
  assert.equal(rom.review, false);
  for (const [subjects, dewey, code] of [
    [["FICTION / Thrillers / Legal", "Lawyers -- Fiction"], null, "FIC-THRILL"],
    [["Dragons -- Fiction", "Magic -- Fiction"], "813.54", "FIC-FANT"],
    [["Western stories", "Frontier and pioneer life -- Fiction"], "813.54", "FIC-WEST"],
    [["SELF-HELP / Personal Growth / Happiness"], "158.1", "SOC-PSYCH"],
    [["Catholic Church -- Doctrines"], "230.2", "REL-THEOL"],
  ] as [string[], string | null, string][]) {
    const r = c(subjects, dewey);
    assert.equal(r.code, code);
    assert.equal(r.review, false, `${code} should be confident`);
  }
});

test("a classic that also reads as a genre book is general fiction, flagged to check", () => {
  const r = classify({ subjects: ["Totalitarianism -- Fiction", "Dystopias", "FICTION / Classics"], dewey: "823.912", title: "1984" });
  assert.equal(r.code, "FIC-GEN");
  assert.equal(r.review, true);
  assert.match(r.basis, /close to FIC-SCI-FI/);
});
