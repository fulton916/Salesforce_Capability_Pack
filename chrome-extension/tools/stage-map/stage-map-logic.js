// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Opportunity stage map". Pure logic: no browser, no network. The reader (stage-map-read.js) hands in facts
// (schema "sf-stage-map/1"); `analyze(facts)` turns them into the table the page shows and `csvText` into a file.
//
// The rules:
//   - stages are matched by API name, never by Id;
//   - a part that could not be read is named, its cells say "not checked" or "not read" (never blank, "No" or 0), and a
//     stage is never claimed to be in no sales process unless every sales process was read and understood;
//   - "nothing needs a look" is only said when every read succeeded.
//
// Facts: {schema, readAt, apiVersion,
//   stages:      {state: "read", rows: [OpportunityStage rows]} | {state: "unreadable", raw},
//   processes:   {state: "read", rows: [{id, name, isActive, values: {state: "read", names: [valueName]} | {state: "unreadable", raw}}]} | {state: "unreadable", raw},
//   recordTypes: {state: "read", rows: [{id, name, isActive, processId}]} | {state: "unreadable", raw},
//   open:        {state: "read", rows: [{stage, n}]} | {state: "unreadable", raw}}

import { toCsv } from "../../shared/csv.js";
import { matchesWords, searchWords } from "../../shared/pick.js";

export const FACTS_SCHEMA = "sf-stage-map/1";
export const NOT_CHECKED = "not checked";
export const NOT_READ = "not read";
export const NOT_LISTED = "Not listed";

const str = (x) => (x === undefined || x === null ? "" : String(x));
const key = (x) => str(x).toLowerCase();
export const plural = (n, one, many) => (n === 1 ? one : many);
export const nf = (n) => Number(n).toLocaleString("en-US");

/** A stage name as a sales process writes it: punctuation is percent-encoded ("Id%2E Decision Makers"), spaces and
 *  letters such as "é" are not. Each run of %XX is decoded on its own; a run that is not valid stays as it is. */
export function decodeValueName(value) {
  return str(value).replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

const pct = (n) => (typeof n === "number" ? `${n}%` : "not set");
const num = (n) => (typeof n === "number" ? n : null);

/** Why a stage's probability and forecast category are worth a second look (an empty list when they are not). The category
 *  rules use the fixed value (`ForecastCategory`: "Forecast" is Commit); the words use the name the org shows. */
export function oddities(stage) {
  const p = typeof stage.DefaultProbability === "number" ? stage.DefaultProbability : null;
  const cat = str(stage.ForecastCategory);
  const shown = str(stage.ForecastCategoryName) || cat;
  // "probability 90%, not 100%", or "no probability set" when the field is empty
  const prob = (want) => (p === null ? "no probability set" : `probability ${p}%, not ${want}%`);
  const category = (want) => (shown ? `forecast category ${shown}, not ${want}` : "no forecast category set");
  const why = [];
  if (stage.IsWon === true) {
    if (p !== 100) why.push(prob(100));
    if (cat !== "Closed") why.push(category("Closed"));
    return why.length ? `won stage with ${why.join(" and ")}` : "";
  }
  if (stage.IsClosed === true) {
    if (p !== 0) why.push(prob(0));
    if (cat !== "Omitted") why.push(category("Omitted"));
    return why.length ? `lost stage with ${why.join(" and ")}` : "";
  }
  if (cat === "Closed") why.push(`forecast category ${shown}`);
  if (p === 100) why.push("probability 100%");
  // at 100% the probability has just been said
  if (cat === "Omitted" && p !== null && p >= 50) why.push(`forecast category ${shown}${p === 100 ? "" : ` but probability ${p}%`}`);
  if (cat === "Forecast" && p !== null && p < 50) why.push(`forecast category ${shown} but probability ${p}%`);
  return why.length ? `open stage with ${why.join(" and ")}` : "";
}

/** The stages in Salesforce's order; inactive stages have no sort order and follow, by name. */
function inOrder(rows) {
  const order = (s) => (typeof s.SortOrder === "number" ? s.SortOrder : Number.POSITIVE_INFINITY);
  return [...rows].sort((a, b) => (order(a) === order(b) ? str(a.MasterLabel).localeCompare(str(b.MasterLabel)) : order(a) - order(b)));
}

/** One line of the "Sales processes" column in words. The page draws `inactive` on its own line, from the flag: a name may
 *  itself end in "(inactive)". */
const lineText = (line) => `${line.name}${line.inactive ? " (inactive)" : ""}`;

const oppWords = (n) => `${nf(n)} open ${plural(n, "opportunity", "opportunities")}`;

/** The table and everything around it. */
export function analyze(facts) {
  const model = {
    readAt: facts.readAt, apiVersion: facts.apiVersion || "",
    stagesUnreadable: false, rows: [], columns: [], recordTypesUnread: false, noRecordTypes: false,
    failed: [], raws: [], summary: "", headline: { tone: "unsure", text: "" },
  };
  const fail = (what, raw) => {
    model.failed.push(what);
    if (raw) model.raws.push(`${what} ${raw}`);
  };
  if (facts.stages?.state !== "read") {
    model.stagesUnreadable = true;
    fail("The opportunity stages could not be read, so there is no table.", facts.stages?.raw);
    return model;
  }

  const stages = inOrder(facts.stages.rows);
  const known = new Set(stages.map((s) => key(s.ApiName)));

  // ---- sales processes: which stages each one holds ----
  const listRead = facts.processes?.state === "read";
  if (!listRead) fail("The sales processes could not be read.", facts.processes?.raw);
  const processes = listRead ? facts.processes.rows.map((p) => {
    const out = { id: p.id, name: p.name, isActive: p.isActive !== false, read: p.values?.state === "read", stages: new Set() };
    if (!out.read) {
      fail(`The sales process “${p.name}” could not be read.`, p.values?.raw);
      return out;
    }
    for (const value of p.values.names) {
      const hit = [decodeValueName(value), str(value)].map(key).find((k) => known.has(k));
      if (hit === undefined) {
        out.unmatched = true;
        fail(`The sales process “${p.name}” lists a stage that could not be matched to the stage list: “${decodeValueName(value)}”.`);
      } else out.stages.add(hit);
    }
    return out;
  }) : [];
  processes.sort((a, b) => str(a.name).localeCompare(str(b.name)));
  const unreadNames = processes.filter((p) => !p.read).map((p) => p.name);
  // A record type can point to a process the list did not return: that process was not read.
  const missing = listRead && facts.recordTypes?.state === "read" && facts.recordTypes.rows.some((rt) => !processes.some((p) => p.id === rt.processId));
  // "In no sales process" is certain only when every process was read and every value in them was understood.
  const certain = listRead && !missing && processes.every((p) => p.read && !p.unmatched);
  const processLine = (p) => ({ name: p.name, inactive: !p.isActive });
  const processName = (p) => lineText(processLine(p));

  // ---- record types: one column each ----
  if (facts.recordTypes?.state !== "read") {
    model.recordTypesUnread = true;
    fail("The record types could not be read.", facts.recordTypes?.raw);
  } else {
    const list = [...facts.recordTypes.rows].sort((a, b) => Number(b.isActive) - Number(a.isActive) || str(a.name).localeCompare(str(b.name)));
    model.noRecordTypes = !list.length;
    model.columns = list.map((rt) => {
      const process = processes.find((p) => p.id === rt.processId) || null;
      if (listRead && !process) fail(`The sales process of the record type “${rt.name}” was not returned.`);
      return { id: rt.id, name: rt.name, inactive: rt.isActive === false, process, processName: process ? processName(process) : NOT_READ };
    });
  }

  // ---- open opportunities per stage ----
  const openRead = facts.open?.state === "read";
  if (!openRead) fail("Open opportunities could not be counted, so inactive stages still in use and stages missing from the stage list were not checked.", facts.open?.raw);
  const open = new Map();
  if (openRead) {
    for (const r of facts.open.rows) {
      const k = key(r.stage);
      open.set(k, { stage: str(r.stage), n: (open.get(k)?.n || 0) + Number(r.n || 0) });
    }
  }

  for (const s of stages) {
    const k = key(s.ApiName);
    const active = s.IsActive === true;
    const holders = processes.filter((p) => p.stages.has(k));
    const n = openRead ? open.get(k)?.n || 0 : null;
    const flags = [];
    const notChecked = [];

    // With no record types every opportunity offers every active stage, so there is nothing to flag or to check.
    if (active && !holders.length && !model.noRecordTypes && (!listRead || processes.length || missing)) {
      if (certain) flags.push({ code: "no-process", text: "In no sales process" });
      else notChecked.push("whether it is in a sales process");
    }
    if (!active) {
      if (n === null) notChecked.push("open opportunities on this inactive stage");
      else if (n > 0) flags.push({ code: "inactive-open", text: `Inactive, but still on ${oppWords(n)}` });
    }
    const odd = active ? oddities(s) : "";
    if (odd) flags.push({ code: "check", text: `Check this: ${odd}` });

    // the "Sales processes" column
    let inProcesses;
    let processLines; // the same, one {name, inactive} per line, for the page (a name may itself hold a comma)
    if (!listRead) inProcesses = NOT_CHECKED;
    else {
      const parts = [];
      if (holders.length) parts.push(holders.map(processName).join(", "));
      if (unreadNames.length) parts.push(`${NOT_CHECKED}: ${unreadNames.join(", ")}`);
      if (!parts.length) parts.push(!processes.length && !missing ? "No sales processes" : !active ? NOT_LISTED : certain ? "None" : NOT_CHECKED);
      inProcesses = parts.join("; ");
      if (holders.length || unreadNames.length) processLines = [...holders.map(processLine), ...unreadNames.map((u) => ({ name: `${NOT_CHECKED}: ${u}`, inactive: false }))];
    }

    // one cell per record type. Salesforce leaves inactive stages out of a sales process, so their absence is not a "No".
    const cells = model.columns.map((c) => {
      if (!c.process?.read) return { state: "unread", text: NOT_READ };
      if (c.process.stages.has(k)) return { state: "yes", text: "Yes" };
      if (!active) return { state: "none", text: NOT_LISTED };
      if (c.process.unmatched) return { state: "unread", text: NOT_CHECKED };
      return { state: "no", text: "No" };
    });

    model.rows.push({
      label: s.MasterLabel || s.ApiName, apiName: s.ApiName, deleted: false,
      type: s.IsWon === true ? "Closed won" : s.IsClosed === true ? "Closed lost" : "Open",
      active: active ? "Yes" : "No",
      probability: pct(s.DefaultProbability), probabilityValue: num(s.DefaultProbability),
      category: s.ForecastCategoryName || s.ForecastCategory || "not set",
      cells, processes: inProcesses, processLines: processLines || [{ name: inProcesses, inactive: false }],
      open: n === null ? NOT_CHECKED : nf(n), openValue: n,
      flags, notChecked,
    });
  }

  // ---- stages on open opportunities that are not in the stage list any more ----
  for (const [k, o] of [...open].sort((a, b) => a[1].stage.localeCompare(b[1].stage))) {
    if (known.has(k) || !o.n) continue;
    const name = o.stage || "(no stage name)";
    model.rows.push({
      label: name, apiName: name, deleted: true, type: "–", active: "Not in the stage list", probability: "–", probabilityValue: null, category: "–",
      cells: model.columns.map(() => ({ state: "none", text: "–" })), processes: "–", processLines: [{ name: "–", inactive: false }], open: nf(o.n), openValue: o.n,
      flags: [{ code: "deleted-open", text: `Not in the stage list, but on ${oppWords(o.n)}` }], notChecked: [],
    });
  }

  const listed = stages.length;
  const activeCount = stages.filter((s) => s.IsActive === true).length;
  const extra = model.rows.filter((r) => r.deleted).length;
  model.summary = [
    `${listed} ${plural(listed, "stage", "stages")} (${activeCount} active)${extra ? ` plus ${extra} ${plural(extra, "stage name", "stage names")} found only on open opportunities` : ""}`,
    listRead ? `${processes.length} sales ${plural(processes.length, "process", "processes")}` : `sales processes: ${NOT_CHECKED}`,
    model.recordTypesUnread ? `record types: ${NOT_CHECKED}` : `${model.columns.length} record ${plural(model.columns.length, "type", "types")}`,
  ].join(", ");

  const flagged = flaggedRows(model).length;
  if (flagged) {
    model.headline = { tone: "warn", text: `${flagged} ${plural(flagged, "stage needs", "stages need")} a look.${model.failed.length ? " Not everything could be read, so there may be more." : ""}` };
  } else if (model.failed.length) {
    model.headline = { tone: "unsure", text: "No problem was found in what could be read, but not everything could be checked." };
  } else model.headline = { tone: "good", text: "Nothing needs a look." };
  return model;
}

export const flaggedRows = (model) => model.rows.filter((r) => r.flags.length);

// ---------- search ----------

export const isSearching = (search) => searchWords(search).length > 0;

/** What a row is found by. Record types count when the stage is in them, or could not be checked, so an unread part never
 *  hides a stage; not when the answer is "No" or "Not listed". */
function searchText(model, row) {
  const state = row.active === "Yes" ? "Active" : row.active === "No" ? "Inactive" : row.active;
  return [row.label, row.apiName, row.type, state, row.category, ...lookLines(row), ...row.processLines.map(lineText),
    ...model.columns.filter((c, i) => ["yes", "unread"].includes(row.cells[i]?.state)).map((c) => c.name)].join(" ");
}

/** Every word typed must be in the row. One exception to "part of a word is enough": the whole word "active" is not found
 *  inside "inactive", or typing it would list the inactive stages too. */
function matchesSearch(model, row, words) {
  const text = searchText(model, row);
  const rest = words.filter((w) => w !== "active");
  return matchesWords(text, rest) && (rest.length === words.length || matchesWords(text.replace(/inactive/gi, " "), ["active"]));
}

// ---------- sorting ----------

const UNKNOWN = new Set(["", "–", "not set", NOT_CHECKED, NOT_READ]);
const byWords = (a, b) => a.localeCompare(b, "en", { numeric: true });
const byRank = (a, b) => a - b;
const rank = (order, value) => { const i = order.indexOf(value); return i < 0 ? null : i; };
const known = (text) => (UNKNOWN.has(text) ? null : text);

// How each kind of column sorts: the order of the first click, whether that order is "ascending" to aria-sort, and the
// words that say what a click does.
const KINDS = {
  words: { compare: byWords, aria: "ascending", first: "A to Z", reverse: "Z to A" },
  number: { compare: (a, b) => b - a, aria: "descending", first: "highest first", reverse: "lowest first" },
  yes: { compare: byRank, aria: "descending", first: "“Yes” first", reverse: "“Yes” last" },
  look: { compare: byRank, aria: "descending", first: "stages that need a look first, then those not checked", reverse: "stages with nothing to look at first" },
  type: { compare: byRank, aria: "ascending", first: "Open, Closed won, Closed lost", reverse: "Closed lost, Closed won, Open" },
};

/** The kind of a column and the value of a row in it (null: missing or unknown). Column ids: "stage", "look", "type",
 *  "active", "probability", "category", "rt:<record type id>", "processes", "open". */
function column(model, id) {
  if (id.startsWith("rt:")) {
    const i = model.columns.findIndex((c) => `rt:${c.id}` === id);
    return i < 0 ? null : { kind: "yes", value: (r) => rank(["yes", "no", "none"], r.deleted ? "" : r.cells[i].state) };
  }
  return {
    stage: { kind: "words", value: (r) => r.label },
    look: { kind: "look", value: (r) => (r.flags.length ? 0 : r.notChecked.length ? 1 : 2) },
    type: { kind: "type", value: (r) => rank(["Open", "Closed won", "Closed lost"], r.type) },
    active: { kind: "yes", value: (r) => rank(["Yes", "No"], r.active) },
    probability: { kind: "number", value: (r) => r.probabilityValue },
    category: { kind: "words", value: (r) => known(r.category) },
    // the names of the processes that hold the stage come first in the text; "not checked: ..." alone is unknown
    processes: { kind: "words", value: (r) => (r.processes.startsWith(NOT_CHECKED) ? null : known(r.processes)) },
    open: { kind: "number", value: (r) => r.openValue },
  }[id] || null;
}

/** The sort after a click on a column: its first order, then the reverse, and so on. A sort is {col, reverse}; null is
 *  Salesforce's order. */
export const nextSort = (sort, col) => ({ col, reverse: sort?.col === col && !sort.reverse });

/** aria-sort of a column's heading: "none", "ascending" or "descending". */
export function ariaSort(model, col, sort) {
  if (sort?.col !== col) return "none";
  const first = KINDS[column(model, col).kind].aria;
  if (!sort.reverse) return first;
  return first === "ascending" ? "descending" : "ascending";
}

/** What a click on a column heading will do, in plain words. */
export function sortTitle(model, col, sort) {
  const kind = KINDS[column(model, col).kind];
  if (sort?.col !== col) return `Click to sort: ${kind.first}`;
  const [now, next] = sort.reverse ? [kind.reverse, kind.first] : [kind.first, kind.reverse];
  return `Sorted: ${now}. Click to sort: ${next}`;
}

/** Rows in the chosen order. Missing and unknown values are last in both directions; ties keep Salesforce's order. */
function sortRows(model, rows, sort) {
  const col = sort ? column(model, sort.col) : null;
  if (!col) return rows;
  const { compare } = KINDS[col.kind];
  return [...rows].sort((a, b) => {
    const x = col.value(a);
    const y = col.value(b);
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return (sort.reverse ? -1 : 1) * compare(x, y);
  });
}

// ---------- the rows on screen ----------

/** The rows the table shows: the switch, then the search, in the chosen order. With "only stages that need a look" on, a
 *  stage that could not be fully checked stays: a failed read must never look like an all-clear. */
export function shownRows(model, onlyFlagged = false, search = "", sort = null) {
  const words = searchWords(search);
  const rows = model.rows.filter((r) => (!onlyFlagged || r.flags.length || r.notChecked.length) && (!words.length || matchesSearch(model, r, words)));
  return sortRows(model, rows, sort);
}

const MAY_BE_MISSING = "Not everything could be read, so a stage may be missing here.";

/** The line above the table. A search after a failed read says so while rows are left; with none left the sentence in
 *  place of the table says it (emptyWords), so it is not said twice. */
export function countWords(model, shown, search = "") {
  const text = `Showing ${shown} of ${model.rows.length} ${plural(model.rows.length, "row", "rows")}`;
  return shown && model.failed.length && isSearching(search) ? `${text}. ${MAY_BE_MISSING}` : text;
}

/** The sentence in place of the table when no row is left: it says whether the search, the switch or both emptied it. */
export function emptyWords(model, onlyFlagged, search = "") {
  const failed = model.failed.length > 0;
  if (!isSearching(search)) return failed ? "No problem was found in what could be read, but not everything could be checked." : "No stage needs a look.";
  const found = shownRows(model, false, search).length;
  const flagged = shownRows(model, onlyFlagged).length;
  const only = "“Show only stages that need a look”";
  let text;
  if (!onlyFlagged || (!found && flagged)) text = "No stage matches your search.";
  else if (!found) text = `No stage matches your search, and ${only} leaves no rows either.`;
  else if (!flagged) text = `${only} leaves no rows. Turn it off to see what your search finds (${found} ${plural(found, "row", "rows")}).`;
  else text = `No row matches both your search and ${only}. Turn the switch off to see what your search finds (${found} ${plural(found, "row", "rows")}).`;
  return failed ? `${text} ${MAY_BE_MISSING}` : text;
}

/** The words by the switch when the shortened table holds stages that could not be fully checked. */
export function uncheckedWords(model, onlyFlagged, search = "") {
  const n = shownRows(model, onlyFlagged, search).filter((r) => r.notChecked.length).length;
  if (!onlyFlagged || !n) return "";
  return `Includes ${n} ${plural(n, "stage", "stages")} that could not be fully checked: see “Not checked” under “Needs a look”.`;
}

/** The words after a download. Rows, not stages: a name found only on open opportunities has a row too. */
export function downloadedWords(model, onlyFlagged, search = "") {
  const total = model.rows.length;
  return `Downloaded ${shownRows(model, onlyFlagged, search).length} of ${total} ${plural(total, "row", "rows")}${model.failed.length ? "; the file says what could not be checked" : ""}.`;
}

/** The sentence above the table: what the record type columns mean, and "Not listed" wherever the table says it. */
export function recordTypeWords(model) {
  const words = [];
  if (model.noRecordTypes) words.push("This org has no opportunity record types, so every opportunity offers every active stage.");
  else if (!model.recordTypesUnread) words.push("Each record type has its own column: “Yes” means the stage is in that record type’s sales process.");
  if (model.rows.some((r) => r.processes === NOT_LISTED || r.cells.some((c) => c.text === NOT_LISTED))) words.push(`“${NOT_LISTED}”: Salesforce leaves inactive stages out of sales processes.`);
  return words.join(" ");
}

/** The "Needs a look" cell as lines: each problem once, then what could not be checked for this stage. */
export const lookLines = (row) => [...row.flags.map((f) => f.text), ...(row.notChecked.length ? [`Not checked: ${row.notChecked.join("; ")}`] : [])];

const SELF_WRAPPING = String.raw`[\p{scx=Hani}\p{scx=Hira}\p{scx=Kana}\p{scx=Hang}\p{scx=Thai}\p{scx=Laoo}\p{scx=Khmr}\p{scx=Mymr}]`;
const LONG_RUN = new RegExp(String.raw`((?:(?!${SELF_WRAPPING})[\p{L}\p{N}]\p{M}*){21,}|(?:[\p{P}\p{S}]\p{M}*){21,})`, "u");

/** A name cut into the pieces a record type header may put on separate lines. A line may break (spaces need no cut):
 *  before a word that follows punctuation with no space ("_", "." and so on), before an opening bracket, after an
 *  apostrophe or quote with 3 or more letters or digits on both sides (so "O'Brien" and "Children's" stay whole), and
 *  between a dash and an emoji (in right-to-left text Chrome sizes the column for a break there but does not take it).
 *  A piece marked `long` may break anywhere. It is only ever one unbroken run of more than 20 letters and digits, or of
 *  more than 20 punctuation marks and symbols, so a word of up to 20 is never split (stage-map.css keeps the browser
 *  from splitting one on its own). Letters and digits of the scripts the browser wraps by itself (Han, kana, Hangul,
 *  Thai, Lao, Khmer, Myanmar) do not count toward a run, so a word beside them stays whole. The pieces joined give the
 *  name back. */
export function headPieces(text) {
  return str(text)
    .split(/(?<=(?![\p{Ps}\p{Pi}'’"])[\p{P}\p{S}])(?=[\p{L}\p{N}])|(?<=(?:[\p{L}\p{N}]\p{M}*){3}['’"]+)(?=(?:[\p{L}\p{N}]\p{M}*){3})|(?=[\p{Ps}\p{Pi}])|(?<=\p{Pd})(?=\p{Extended_Pictographic})/u)
    .flatMap((chunk) => chunk.split(LONG_RUN).map((part, i) => ({ text: part, long: i % 2 === 1 })))
    .filter((p) => p.text);
}

/** The narrowest (px) a record type column may get. It grows a little with each character of its two names, with no
 *  step, so the header stays about 200px or less (measured up to 80 characters each). */
export const headWidth = (column) => Math.round(26 + 0.85 * (column.name.length + column.processName.length));

export const OPEN_HEADER = "Open opportunities you can see";

export function csvRows(model, { onlyFlagged = false, search = "", sort = null } = {}) {
  const columns = model.recordTypesUnread ? ["Record types"] : model.columns.map((c) => `${c.name} (process: ${c.processName})${c.inactive ? " (inactive record type)" : ""}`);
  const out = [["Stage", "API name", "Type", "Active", "Probability", "Forecast category", ...columns, "Sales processes", OPEN_HEADER, "Needs a look"]];
  for (const r of shownRows(model, onlyFlagged, search, sort)) {
    out.push([r.label, r.apiName, r.type, r.active, r.probability, r.category, ...(model.recordTypesUnread ? [NOT_CHECKED] : r.cells.map((c) => c.text)), r.processes, r.open, lookLines(r).join("; ")]);
  }
  if (model.failed.length) out.push([], ["Not everything could be read:"], ...model.failed.map((f) => [f]));
  return out;
}

export const csvText = (model, options) => toCsv(csvRows(model, options));

export function csvName(model, date, { onlyFlagged = false, search = "" } = {}) {
  const day = date.toISOString().slice(0, 10);
  return `opportunity-stage-map_${day}${onlyFlagged ? "_needs-a-look" : ""}${isSearching(search) ? "_search" : ""}${model.failed.length ? "_not-complete" : ""}.csv`;
}
