/**
 * Writes data/dymo-sample.csv for the Phase 0 label test.
 *
 *   npm run dymo:sample           UTF-8
 *   npm run dymo:sample -- --bom  UTF-8 with a byte-order mark (try this if accents print wrong)
 *
 * In DYMO Connect: create a label, add Text and Barcode objects, then use
 * Import Data to load the CSV and link each object to a column. The Barcode
 * object should be Code 128 linked to the Barcode column.
 */
import { writeFileSync } from "node:fs";
import { toCsv } from "../lib/csv.ts";

const columns = ["SKU", "Barcode", "Title", "Author", "Price", "Condition", "Location"];

// Deliberately awkward values: long titles, commas, quotes, accents, $ amounts.
const rows = [
  { SKU: "B000001", Title: "The Odyssey", Author: "Homer; trans. Robert Fagles", Price: "$6.00", Condition: "Good", Location: "Floor / Classics 3" },
  { SKU: "B000002", Title: "One Hundred Years of Solitude", Author: "Gabriel García Márquez", Price: "$7.50", Condition: "Very Good", Location: "Floor / Fiction G" },
  { SKU: "B000003", Title: 'The "Lost" Sermons, Volume 1', Author: "Anon.", Price: "$45.00", Condition: "Fine", Location: "Back room / Rare 1" },
  { SKU: "B000004", Title: "A Very Long Title That Will Test How the Label Wraps or Truncates Its Text: A Novel", Author: "Writer, Local", Price: "$12.00", Condition: "New", Location: "Floor / Local Authors" },
  { SKU: "G000101", Title: "Hand-thrown mug (Crafters' Shelves)", Author: "", Price: "$18.00", Condition: "", Location: "Floor / Gifts" },
].map((r) => ({ ...r, Barcode: r.SKU }));

const bom = process.argv.includes("--bom") ? "\uFEFF" : "";
writeFileSync("data/dymo-sample.csv", bom + toCsv(columns, rows));
console.log(`Wrote data/dymo-sample.csv (${rows.length} labels${bom ? ", with BOM" : ""}).`);
