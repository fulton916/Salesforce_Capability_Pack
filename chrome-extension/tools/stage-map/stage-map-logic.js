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

/** Why a stage's probability and forecast category are worth a second look (an empty list when they are not). The category
 *  rules use the fixed value (`ForecastCategory`: "Forecast" is Commit); the words use the name the org shows. */
export function oddities(stage) {
  const p = typeof stage.DefaultProbability === "number" ? stage.DefaultProbability : null;
  const cat = str(stage.ForecastCategory);
  const shown = str(stage.ForecastCategoryName) || cat || "not set";
  const why = [];
  if (stage.IsWon === true) {
    if (p !== 100) why.push(`probability ${pct(p)}, not 100%`);
    if (cat !== "Closed") why.push(`forecast category ${shown}, not Closed`);
    return why.length ? `won stage with ${why.join(" and ")}` : "";
  }
  if (stage.IsClosed === true) {
    if (p !== 0) why.push(`probability ${pct(p)}, not 0%`);
    if (cat !== "Omitted") why.push(`forecast category ${shown}, not Omitted`);
    return why.length ? `lost stage with ${why.join(" and ")}` : "";
  }
  if (cat === "Closed") why.push(`forecast category ${shown}`);
  if (p === 100) why.push("probability 100%");
  // at 100% the probability has just been said
  if (cat === "Omitted" && p !== null && p >= 50) why.push(`forecast category ${shown}${p === 100 ? "" : ` but probability ${pct(p)}`}`);
  if (cat === "Forecast" && p !== null && p < 50) why.push(`forecast category ${shown} but probability ${pct(p)}`);
  return why.length ? `open stage with ${why.join(" and ")}` : "";
}

/** The stages in Salesforce's order; inactive stages have no sort order and follow, by name. */
function inOrder(rows) {
  const order = (s) => (typeof s.SortOrder === "number" ? s.SortOrder : Number.POSITIVE_INFINITY);
  return [...rows].sort((a, b) => (order(a) === order(b) ? str(a.MasterLabel).localeCompare(str(b.MasterLabel)) : order(a) - order(b)));
}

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
  const processName = (p) => `${p.name}${p.isActive ? "" : " (inactive)"}`;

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
    let processLines; // the same, one name per line, for the page (a name may itself hold a comma)
    if (!listRead) inProcesses = NOT_CHECKED;
    else {
      const parts = [];
      if (holders.length) parts.push(holders.map(processName).join(", "));
      if (unreadNames.length) parts.push(`${NOT_CHECKED}: ${unreadNames.join(", ")}`);
      if (!parts.length) parts.push(!processes.length && !missing ? "No sales processes" : !active ? NOT_LISTED : certain ? "None" : NOT_CHECKED);
      inProcesses = parts.join("; ");
      if (holders.length || unreadNames.length) processLines = [...holders.map(processName), ...unreadNames.map((u) => `${NOT_CHECKED}: ${u}`)];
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
      probability: pct(s.DefaultProbability),
      category: s.ForecastCategoryName || s.ForecastCategory || "not set",
      cells, processes: inProcesses, processLines: processLines || [inProcesses],
      open: n === null ? NOT_CHECKED : nf(n),
      flags, notChecked,
    });
  }

  // ---- stages on open opportunities that are not in the stage list any more ----
  for (const [k, o] of [...open].sort((a, b) => a[1].stage.localeCompare(b[1].stage))) {
    if (known.has(k) || !o.n) continue;
    const name = o.stage || "(no stage name)";
    model.rows.push({
      label: name, apiName: name, deleted: true, type: "–", active: "Not in the stage list", probability: "–", category: "–",
      cells: model.columns.map(() => ({ state: "none", text: "–" })), processes: "–", processLines: ["–"], open: nf(o.n),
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

/** The rows the table shows. With "only stages that need a look" on, a stage that could not be fully checked stays: a
 *  failed read must never look like an all-clear. */
export const shownRows = (model, onlyFlagged) => (onlyFlagged ? model.rows.filter((r) => r.flags.length || r.notChecked.length) : model.rows);

/** The words by the switch when the shortened table holds stages that could not be fully checked. */
export function uncheckedWords(model, onlyFlagged) {
  const n = model.rows.filter((r) => r.notChecked.length).length;
  if (!onlyFlagged || !n) return "";
  return `Includes ${n} ${plural(n, "stage", "stages")} that could not be fully checked: see “Not checked” under “Needs a look”.`;
}

/** The words after a download. Rows, not stages: a name found only on open opportunities has a row too. */
export function downloadedWords(model, onlyFlagged) {
  const total = model.rows.length;
  return `Downloaded ${shownRows(model, onlyFlagged).length} of ${total} ${plural(total, "row", "rows")}${model.failed.length ? "; the file says what could not be checked" : ""}.`;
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

export function csvRows(model, { onlyFlagged = false } = {}) {
  const columns = model.recordTypesUnread ? ["Record types"] : model.columns.map((c) => `${c.name} (process: ${c.processName})${c.inactive ? " (inactive record type)" : ""}`);
  const out = [["Stage", "API name", "Open / won / lost", "Active", "Probability", "Forecast category", ...columns, "Sales processes", OPEN_HEADER, "Needs a look"]];
  for (const r of shownRows(model, onlyFlagged)) {
    out.push([r.label, r.apiName, r.type, r.active, r.probability, r.category, ...(model.recordTypesUnread ? [NOT_CHECKED] : r.cells.map((c) => c.text)), r.processes, r.open, lookLines(r).join("; ")]);
  }
  if (model.failed.length) out.push([], ["Not everything could be read:"], ...model.failed.map((f) => [f]));
  return out;
}

export const csvText = (model, options) => toCsv(csvRows(model, options));

export function csvName(model, date, { onlyFlagged = false } = {}) {
  const day = date.toISOString().slice(0, 10);
  return `opportunity-stage-map_${day}${onlyFlagged ? "_needs-a-look" : ""}${model.failed.length ? "_not-complete" : ""}.csv`;
}
