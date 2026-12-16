// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { showOrg, showDemoOrg } from "../../shared/org-line.js";
import { setDisabledReason } from "../../shared/button-reason.js";
import { contextFromParams } from "../../shared/urlcontext.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import { readObjectList, readFields, readCounts, plainProblem } from "./field-list-read.js";
import {
  FAMILIES, REQUIRED_NOTE, PICKLIST_NOTE, DEFINITION_NOTE, TIME_NOTE, searchTerms, filterRows, facetCounts, countLine, noDescriptionNote,
  summaryLine, problemList, matchObjects, enterTarget, isCommonObject, pickContextObject, descriptionCell, descriptionNote, STANDARD_NOTE, objectCellParts, helpCell, lastChangedTitle, requiredWords, lastChangedCell, breakPieces, zoneOnPage, controllerText,
  fieldsCsv, fieldsTsv, fieldTable, splitNote, csvFileName,
  countCell, countSummary, noValuesNote, COUNT_WHO_NOTE, COUNT_COST_NOTE, COUNT_RULE_NOTE,
} from "./field-list-logic.js";
import { readValueCounts, readOutsideValues, readCost } from "./field-list-values-read.js";
import { valueFields, valueTable, valueSummary, valuesCsv, valuesFileName, multiNote, VALUE_RULE_NOTE, outsideNotes, canFindOutside, costWords } from "./field-list-values-logic.js";
import { demoFetch, DEMO_ORG } from "./field-list-demo.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const PAGE_ROWS = 100;
const OBJECT_ROWS = 100;
const CLIP = 300; // a long text is drawn this long, with a button for the rest (the file always has all of it)
const PICKS_SHOWN = 6; // picklist values drawn before "Show all"
let TZ = "";
try { TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { TZ = ""; }

const $ = (sel, root = document) => root.querySelector(sel);
const nf = (n) => Number(n).toLocaleString("en-US");

/** Build an element. Text is always set with textContent (org data is never parsed as HTML). */
function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}

/** Text with places a line may break (`wbr`, made as DOM nodes, never HTML): the text is cut by `breakPieces`, so a long name breaks between its parts, not inside one. */
function soft(text) {
  const out = [];
  breakPieces(text).forEach((piece, i) => { if (i) out.push(document.createElement("wbr")); out.push(piece); });
  return out;
}

let manifestVersion = "";
try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }

// Kept in memory for this page only. Nothing is stored.
const state = {
  api: null, run: 0, reading: false, control: null,
  objects: [], // every object of the org: { api, label, custom }
  objectsRead: false,
  chosen: [], // API names, in the order picked
  objLimit: OBJECT_ROWS,
  result: null, // { objects, rows, ... } of the last read
  allTable: null, // the file for all rows (its split cells are told before anyone downloads)
  filter: { words: [], text: "", object: "", type: "", custom: false, noDescription: false, required: false, noValues: false },
  counts: new Map(), // object API name -> the result of counting it (see countCell in the logic file); this page only, never stored
  counting: false, countControl: null, countRun: 0,
  values: null, // the last count of each value of a picklist: { obj, field, res }; this page only, never stored
  shown: [],
  drawn: 0,
};

function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}

const NOT_CONNECTED = "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab.";

// ---------- picking objects ----------

const labelOf = (api) => state.objects.find((o) => o.api === api)?.label || api;

function drawObjectList() {
  const { items, total, commonTotal } = matchObjects(state.objects, $("#objSearch").value, state.objLimit);
  const chosen = new Set(state.chosen);
  const split = commonTotal > 0 && commonTotal < total; // a heading above each part only when both parts have something
  $("#objList").replaceChildren(...items.flatMap((o, i) => {
    const id = `obj_${o.api}`;
    const common = isCommonObject(o);
    const heading = split && (i === 0 || common !== isCommonObject(items[i - 1])) ? [el("li", { class: "grp", text: common ? "Common" : "All other objects" })] : [];
    return [...heading, el("li", {},
      el("label", { class: "objrow", for: id },
        el("input", { type: "checkbox", id, checked: chosen.has(o.api), onchange: (e) => choose(o.api, e.target.checked) }),
        el("span", { class: "nm", text: o.label }),
        el("span", { class: "api", text: o.api }),
        o.custom ? el("span", { class: "tag", text: "Custom" }) : null))];
  }));
  if (!items.length) $("#objList").replaceChildren(el("li", { class: "none", text: state.objects.length ? "No object matches. Try a different part of the name." : "" }));
  $("#objCount").textContent = state.objectsRead
    ? `${nf(total)} of ${nf(state.objects.length)} objects${$("#objSearch").value.trim() ? " match" : ""}${items.length < total ? `, ${nf(items.length)} listed` : ""}.`
    : "";
  $("#objMore").hidden = items.length >= total;
  if (items.length < total) $("#objMoreBtn").textContent = `Show ${nf(Math.min(OBJECT_ROWS, total - items.length))} more objects`;
}

function drawChosen() {
  $("#chosen").replaceChildren(...(state.chosen.length
    ? state.chosen.map((api) => el("span", { class: "chip chosen" }, labelOf(api), " ", el("button", { type: "button", class: "chipx", "aria-label": `Remove ${labelOf(api)}`, text: "×", onclick: () => choose(api, false) })))
    : [el("span", { class: "quiet", text: "No object chosen yet." })]));
  const reason = state.reading ? "" : state.counting ? "Wait until the count has finished."
    : (!state.api && !DEMO) ? "Not connected to an org." : !state.chosen.length ? "Pick at least one object first." : "";
  setDisabledReason($("#read"), reason);
  if (state.reading) $("#read").disabled = true; // the Stop button and the progress line say why
  $("#clearChosen").hidden = state.chosen.length < 2;
}

function choose(api, on) {
  const had = state.chosen.includes(api);
  if (on && !had) state.chosen.push(api);
  if (!on && had) state.chosen = state.chosen.filter((a) => a !== api);
  drawChosen();
  drawObjectList();
}

$("#objSearch").addEventListener("input", () => { state.objLimit = OBJECT_ROWS; drawObjectList(); });
$("#objSearch").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  if (state.reading || state.counting) return;
  const text = $("#objSearch").value;
  if (!text.trim()) { if (state.chosen.length) runRead(); return; } // nothing typed: read what is already chosen
  const api = enterTarget(state.objects, text); // one match, or one exact name: tick it and read it now; otherwise Enter does nothing
  if (!api) return;
  if (!state.chosen.includes(api)) choose(api, true);
  runRead();
});
$("#objMoreBtn").addEventListener("click", () => { state.objLimit += OBJECT_ROWS; drawObjectList(); });
$("#clearChosen").addEventListener("click", () => { state.chosen = []; drawChosen(); drawObjectList(); });

// ---------- reading ----------

function setBusy(on) {
  state.reading = on;
  $("#stop").hidden = !on;
  $("#stop").disabled = false;
  $("#objSearch").disabled = on;
  drawChosen();
}

async function runRead() {
  if (state.reading || state.counting || !state.chosen.length || (!state.api && !DEMO)) return;
  showError("");
  const run = ++state.run;
  const control = { cancel: false };
  state.control = control;
  $("#results").hidden = true;
  setBusy(true);
  const objects = state.chosen.map((api) => ({ api, label: labelOf(api) }));
  $("#progress").textContent = `Reading ${nf(objects.length)} object${objects.length === 1 ? "" : "s"}...`;
  try {
    const result = await readFields(state.api, objects, {
      control,
      onProgress: (p) => { if (run === state.run) $("#progress").textContent = `Read ${nf(p.done)} of ${nf(p.total)} objects (${p.label})...`; },
    });
    if (run !== state.run) return;
    // an object that was never started (Stop) is told, not dropped
    const read = new Set(result.objects.map((o) => o.api));
    result.notRead = objects.filter((o) => !read.has(o.api));
    showResult(result);
    $("#progress").textContent = result.cancelled ? `Stopped. ${nf(result.objects.length)} of ${nf(objects.length)} objects were read.` : "";
  } catch (e) {
    if (run !== state.run) return;
    const p = plainProblem(e, "the fields");
    $("#progress").textContent = "";
    showError(p.message, p.raw);
  } finally {
    if (run === state.run) setBusy(false);
  }
}

$("#read").addEventListener("click", runRead);
$("#stop").addEventListener("click", () => { if (state.control) state.control.cancel = true; $("#stop").disabled = true; $("#progress").textContent = "Stopping after the objects being read..."; });

// ---------- the result ----------

function resetFilter() {
  state.filter = { words: [], text: "", object: "", type: "", custom: false, noDescription: false, required: false, noValues: false };
  $("#noValues").checked = false;
  $("#textFilter").value = "";
  $("#customOnly").checked = false;
  $("#noDesc").checked = false;
  $("#requiredOnly").checked = false;
}

function showResult(result) {
  state.result = result;
  state.counts = new Map(); // a new read: the counts of the old one no longer match its fields
  state.values = null;
  resetFilter();
  $("#copyFallback").hidden = true;
  $("#copied").textContent = "";
  $("#fileNote").textContent = "";
  const problems = problemList(result);
  const lines = problems.map((p) => el("li", {}, p.text, p.raw ? el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: p.raw })) : null));
  if (result.notRead.length) lines.push(el("li", { text: `Not read because you pressed Stop: ${result.notRead.map((o) => o.label).join(", ")}. Choose them again and press Get the fields.` }));
  if (result.versionListFailed) lines.push(el("li", { text: "This page could not ask Salesforce which versions it offers, so it read at its standard version. A field that only the newest version has may be missing. Reload the page and read again." }));
  $("#problemBox").hidden = !lines.length;
  $("#problemLine").textContent = lines.length ? "Some things could not be read, and the list below says so where it matters." : "";
  $("#problemList").replaceChildren(...lines);
  $("#summary").textContent = summaryLine(result);
  $("#results").hidden = false;
  // the file with every field: told now if a cell is longer than Excel allows, before anyone downloads
  const okObjects = result.objects.filter((o) => o.state === "ok");
  $("#countObject").replaceChildren(...okObjects.map((o) => el("option", { value: o.api, text: `${o.label} (${nf(o.fields)} field${o.fields === 1 ? "" : "s"})` })));
  $("#countObjectBox").hidden = okObjects.length < 2;
  $("#countBox").hidden = !okObjects.length;
  $("#countProgress").textContent = "";
  showCountError("");
  drawCountLines();
  drawValueFields();
  drawValues();
  const multi = okObjects.length > 1;
  $("#objectBox").hidden = !multi;
  updateAllTable();
  refresh();
}

function updateAllTable() {
  state.allTable = fieldTable(state.result.rows, { tz: TZ, counts: state.counts });
  $("#splitNote").textContent = splitNote(state.allTable.splits) ? `In the file with all fields: ${splitNote(state.allTable.splits)}` : "";
}

function currentFilter() {
  const f = state.filter;
  return { words: f.words, object: f.object, type: f.type, custom: f.custom, noDescription: f.noDescription, required: f.required, noValues: f.noValues, counts: state.counts };
}

function refresh() {
  const rows = state.result.rows;
  const f = currentFilter();
  state.shown = filterRows(rows, f);
  state.drawn = 0;
  const c = facetCounts(rows, f);
  $("#customText").textContent = `Custom fields only (${nf(c.custom)})`;
  $("#noDescText").textContent = `Custom fields with no description (${nf(c.noDescription)})`;
  $("#requiredText").textContent = `Required fields only (${nf(c.required)})`;
  const anyCounted = state.counts.size > 0;
  $("#noValues").disabled = !anyCounted;
  $("#noValuesText").textContent = anyCounted ? `Fields with no values or never checked (${nf(c.noValues)})` : "Fields with no values or never checked (count an object first)";
  // the type and object choices keep the picked value even if its count is 0
  $("#typeFilter").replaceChildren(el("option", { value: "", text: "All types" }),
    ...FAMILIES.filter((t) => c.types.get(t) || state.filter.type === t).map((t) => el("option", { value: t, text: `${t} (${nf(c.types.get(t) || 0)})`, selected: state.filter.type === t })));
  const okObjects = state.result.objects.filter((o) => o.state === "ok");
  $("#objectFilter").replaceChildren(el("option", { value: "", text: "All objects" }),
    ...okObjects.map((o) => el("option", { value: o.api, text: `${o.label} (${nf(c.objects.get(o.api) || 0)})`, selected: state.filter.object === o.api })));
  $("#countLine").textContent = countLine(state.shown.length, rows.length);
  $("#gapNote").textContent = [state.filter.noDescription ? noDescriptionNote(rows, f) : "", state.filter.noValues ? noValuesNote(rows, f) : ""].filter(Boolean).join(" ");
  drawButtons();
  drawTable();
}

function drawButtons() {
  const total = state.result.rows.length;
  const k = state.shown.length;
  $("#csvAll").textContent = `Download all ${nf(total)} field${total === 1 ? "" : "s"} (CSV for Excel)`;
  $("#csvAll").disabled = !total;
  $("#csvShown").hidden = k === total;
  $("#csvShown").textContent = `Download only the ${nf(k)} field${k === 1 ? "" : "s"} shown (CSV for Excel)`;
  $("#csvShown").disabled = !k;
  $("#copyShown").textContent = k === total ? `Copy all ${nf(total)} field${total === 1 ? "" : "s"} for Excel` : `Copy the ${nf(k)} field${k === 1 ? "" : "s"} shown for Excel`;
  $("#copyShown").disabled = !k;
}

// ---------- the table ----------

function headRow() {
  const multi = !$("#objectBox").hidden;
  const cols = [multi ? ["Object", "object"] : null, ["Field", "field"], ["Type", "type"], ["Required", "required"], ["Description", "description"],
    ["Help text", "helptext"], ["Picklist values", "picklistvalues"], [lastChangedTitle(TZ), "lastchanged"], state.counts.size ? ["Records with a value, or checked (records you can see)", "count"] : null].filter(Boolean);
  $("#table").classList.toggle("withcount", state.counts.size > 0);
  $("#headRow").replaceChildren(...cols.map(([c, id]) => {
    const th = el("th", { class: `c-${id}` });
    const m = id === "lastchanged" || id === "count" ? /^(.*?) (\(.*\))$/.exec(c) : null;
    if (!m) { th.textContent = c; return th; }
    // The time zone goes on its own line and breaks only after a "/" or at a space (the "_" of the name shows as a space on the page).
    th.append(m[1]);
    if (id === "count") { th.append(el("span", { class: "zone", text: m[2] })); return th; }
    const zone = el("span", { class: "zone" });
    zoneOnPage(m[2]).split(/(?<=\/)/).forEach((piece, i) => { if (i) zone.append(document.createElement("wbr")); zone.append(piece); });
    th.append(zone);
    return th;
  }));
}

/** A text drawn in full, or the first CLIP characters with a button for the rest. */
function clipped(text, kind) {
  const wrap = el("div", { class: `cell ${kind}` });
  if (text.length <= CLIP) { wrap.textContent = text; return wrap; }
  const body = el("span", { text: `${text.slice(0, CLIP)}...` });
  let open = false;
  const btn = el("button", { type: "button", class: "link", text: `Show all (${nf(text.length)} characters)` });
  btn.addEventListener("click", () => {
    open = !open;
    body.textContent = open ? text : `${text.slice(0, CLIP)}...`;
    btn.textContent = open ? "Show less" : `Show all (${nf(text.length)} characters)`;
  });
  wrap.append(body, " ", btn);
  return wrap;
}

function picklistCell(row) {
  const p = row.picklist;
  const td = el("td", { class: "c-picklistvalues" });
  if (!p) return td;
  if (p.controller) td.append(el("div", { class: "quiet small" }, soft(controllerText(p.controller))));
  if (!p.count) { td.append(el("span", { class: "quiet", text: "No values" })); return td; }
  const words = p.values.map(p.word);
  const body = el("span", { text: words.slice(0, PICKS_SHOWN).join("; ") + (p.count > PICKS_SHOWN ? "; ..." : "") });
  td.append(body);
  if (p.count > PICKS_SHOWN) {
    let open = false;
    const btn = el("button", { type: "button", class: "link", text: `Show all ${nf(p.count)} values` });
    btn.addEventListener("click", () => {
      open = !open;
      body.textContent = open ? words.join("; ") : words.slice(0, PICKS_SHOWN).join("; ") + "; ...";
      btn.textContent = open ? "Show fewer" : `Show all ${nf(p.count)} values`;
    });
    td.append(" ", btn);
  } else td.append(el("span", { class: "quiet small", text: ` (${nf(p.count)} value${p.count === 1 ? "" : "s"})` }));
  return td;
}

/** On the page the note sits in the Description cell, shorter than in the CSV (the "What to know" fold has the full wording). */
function pageNote(dn) {
  return dn.text === STANDARD_NOTE ? "Standard field" : dn.text;
}

function countTd(row) {
  const td = el("td", { class: "c-count" });
  const c = countCell(row, state.counts);
  if (!c.text) return td; // the object has not been counted: the cell says nothing, it is never a 0
  td.append(el("div", { class: `cell ${c.kind}`, text: c.text }));
  if (c.raw) td.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: c.raw })));
  return td;
}

function rowEl(row, multi) {
  const d = descriptionCell(row);
  const dn = descriptionNote(row);
  const h = helpCell(row);
  const lc = lastChangedCell(row, TZ);
  const required = requiredWords(row);
  return el("tr", { class: row.custom ? "custom" : "" },
    multi ? el("td", { class: "c-object" }, objectCellParts(row).map((t, i) => (i === 0 ? t : el("span", { class: "api" }, soft(t))))) : null,
    el("td", { class: "c-field" },
      el("strong", { text: row.label }),
      el("span", { class: "api" }, soft(row.api)),
      row.custom ? el("span", { class: "tag", text: "Custom" }) : null,
      row.partOf ? el("span", { class: "quiet small", text: ` Part of ${row.partOf}` }) : null,
      row.definitionOnly ? el("span", { class: "quiet small", text: " Only in Salesforce's field definition list, not in the object description" }) : null),
    el("td", { class: "c-type" }, soft(row.typeText)),
    el("td", { class: required.startsWith("Yes") ? "c-required yes" : "c-required", text: required }),
    el("td", { class: "c-description" }, d.text ? clipped(d.text, d.kind) : el("div", { class: `cell descnote ${dn.kind}`, text: pageNote(dn) })),
    el("td", { class: "c-helptext" }, clipped(h.text, h.kind)),
    picklistCell(row),
    el("td", { class: `c-lastchanged ${lc.kind}` }, lc.kind === "value" ? [el("span", { text: lc.when }), el("span", { class: "quiet small", text: `by ${lc.by}` })] : (lc.kind === "quiet" && row.lastChanged.state === "part" ? "\u2014" : lc.when)),
    state.counts.size ? countTd(row) : null);
}

function drawTable() {
  const multi = !$("#objectBox").hidden;
  const body = $("#rows");
  if (state.drawn === 0) body.replaceChildren();
  const next = state.shown.slice(state.drawn, state.drawn + PAGE_ROWS);
  headRow();
  body.append(...next.map((r) => rowEl(r, multi)));
  state.drawn += next.length;
  $("#table").hidden = !state.shown.length;
  const empty = $("#empty");
  empty.hidden = !!state.shown.length;
  empty.textContent = state.shown.length ? "" : (state.result.rows.length ? "No field matches these choices. Clear the search or untick a choice." : "There are no fields to show.");
  const left = state.shown.length - state.drawn;
  $("#moreRow").hidden = left <= 0;
  if (left > 0) $("#moreBtn").textContent = `Show ${nf(Math.min(PAGE_ROWS, left))} more fields (${nf(left)} not drawn yet; the download has them all)`;
}

$("#moreBtn").addEventListener("click", drawTable);

// ---------- counting how many records have a value ----------

function showCountError(msg, raw) {
  const box = $("#countError");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}

/** One line per counted object, and the problems that need to be said (the total that could not be read). */
function drawCountLines() {
  const lines = [];
  const problems = [];
  for (const o of state.result.objects.filter((x) => x.state === "ok")) {
    const sm = countSummary(o, state.result.rows, state.counts);
    if (sm.line) lines.push(el("li", { text: sm.line }));
    for (const p of sm.problems) problems.push(el("li", {}, p.text, p.raw ? el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: p.raw })) : null));
  }
  $("#countLines").replaceChildren(...lines);
  $("#countProblems").hidden = !problems.length;
  $("#countProblemList").replaceChildren(...problems);
}

async function runCount() {
  if (state.counting || state.reading || !state.result) return;
  const obj = state.result.objects.find((o) => o.api === $("#countObject").value && o.state === "ok");
  if (!obj) return;
  showCountError("");
  const run = ++state.countRun;
  const control = { cancel: false };
  state.countControl = control;
  state.counting = true;
  $("#countBtn").disabled = true;
  $("#valueBtn").disabled = true;
  $("#valueField").disabled = true;
  $("#countObject").disabled = true;
  $("#countStop").hidden = false;
  $("#countStop").disabled = false;
  drawChosen();
  $("#countProgress").textContent = `Counting the records of ${obj.label}...`;
  try {
    const res = await readCounts(state.api, obj, state.result.rows, {
      control,
      onProgress: (p) => { if (run === state.countRun) $("#countProgress").textContent = p.stage === "total" ? `Counting the records of ${obj.label}...` : `Counted ${nf(p.done)} of ${nf(p.total)} fields of ${obj.label}...`; },
    });
    if (run !== state.countRun) return;
    state.counts.set(obj.api, res); // counting the same object again replaces its earlier counts
    const mine = state.result.rows.filter((r) => r.object === obj.api);
    const left = mine.filter((r) => countCell(r, state.counts).state === "stopped").length;
    $("#countProgress").textContent = res.stopped ? `Stopped. ${nf(left)} field${left === 1 ? "" : "s"} of ${obj.label} ${left === 1 ? "was" : "were"} not counted and say so.` : "";
    drawCountLines();
    updateAllTable();
    refresh();
  } catch (e) {
    if (run !== state.countRun) return;
    const p = plainProblem(e, "the counts");
    $("#countProgress").textContent = "";
    showCountError(p.auth ? p.message : "The counts could not be read. Nothing was counted for this object.", p.raw);
  } finally {
    if (run === state.countRun) {
      state.counting = false;
      $("#countBtn").disabled = false;
      $("#valueField").disabled = false;
      $("#countObject").disabled = false;
      $("#countStop").hidden = true;
      drawValueFields();
      drawChosen();
    }
  }
}

// ---------- counting each value of a picklist (issue 273) ----------

function showValueError(msg, raw) {
  const box = $("#valueError");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}

/** The picklist and multi-select fields of the object chosen in "Object to count". */
function drawValueFields() {
  const objApi = $("#countObject").value;
  const list = state.result ? valueFields(state.result.rows, objApi) : [];
  const keep = $("#valueField").value;
  $("#valueField").replaceChildren(...list.map((f) => el("option", { value: f.api, text: f.text, disabled: !f.can })));
  const first = list.find((f) => f.can);
  if (first) $("#valueField").value = list.some((f) => f.api === keep && f.can) ? keep : first.api;
  $("#valueBtn").disabled = !first || state.counting;
  $("#valueWhy").textContent = !list.length ? "This object has no picklist fields." : !first ? "None of its picklists can be counted by value." : "";
}

function drawValues() {
  const v = state.values;
  $("#valueResult").hidden = !v;
  if (!v) return;
  const { res, obj, field } = v;
  const failed = res.state === "failed";
  $("#valueSummary").textContent = valueSummary(res, obj, field);
  $("#valueMulti").hidden = res.kind !== "multi" || res.state !== "ok";
  const cost = readCost(res);
  $("#valueMulti").textContent = res.kind === "multi" ? `${multiNote(res, canFindOutside(res, cost))} ${VALUE_RULE_NOTE}` : "";
  $("#valueOutside").hidden = !canFindOutside(res, cost) || (!!res.outside && res.outside.state !== "failed");
  $("#valueOutsideCost").textContent = costWords(field, cost);
  const notes = [...res.notes, ...outsideNotes(res)].map((n) => el("li", {}, n.text, n.raw ? el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: n.raw })) : null));
  if (res.total && res.total.state === "failed") notes.push(el("li", {}, `The number of records could not be read, so no percent is shown. ${res.total.problem}`, res.total.raw ? el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: res.total.raw })) : null));
  if (res.gaveUp) notes.push(el("li", { text: "Salesforce kept failing on this object, so the values that were not asked say so." }));
  $("#valueNotes").hidden = !notes.length;
  $("#valueNoteList").replaceChildren(...notes);
  $("#valueCsv").hidden = failed || res.state === "norecords";
  const table = $("#valueTable");
  table.hidden = failed || res.state === "norecords";
  if (table.hidden) { $("#valueRows").replaceChildren(); return; }
  const t = valueTable(res);
  $("#valueRows").replaceChildren(...t.rows.map((r) => el("tr", {},
    el("td", {}, r.label, r.marker ? el("span", { class: "mark", text: r.marker }) : null),
    el("td", { class: "stored", text: r.stored }),
    el("td", { class: r.entry.state === "counted" ? "num" : "warn", text: r.records }),
    el("td", { class: "num", text: r.percent }),
    el("td", { class: "quiet small", text: r.note }),
  )));
}

/** "Find values outside the list": reads the field on every record that has a value (only when pressed). */
async function runOutside() {
  if (state.counting || state.reading || !state.values) return;
  const { obj, field, res } = state.values;
  const row = state.result.rows.find((r) => r.object === obj.api && r.api === field.api && r.valueCount && r.valueCount.can);
  if (!row || res.kind !== "multi") return;
  showValueError("");
  const run = ++state.countRun;
  const control = { cancel: false };
  state.countControl = control;
  state.counting = true;
  for (const id of ["#countBtn", "#valueBtn", "#valueField", "#countObject", "#outsideBtn"]) $(id).disabled = true;
  $("#outsideStop").hidden = false;
  $("#outsideStop").disabled = false;
  drawChosen();
  $("#outsideProgress").textContent = "Reading the records...";
  try {
    const out = await readOutsideValues(state.api, obj, row, res, {
      control,
      onProgress: (p) => { if (run === state.countRun) $("#outsideProgress").textContent = `Read ${nf(p.read)}${p.total !== null && p.total !== undefined ? ` of ${nf(p.total)}` : ""} records...`; },
    });
    if (run !== state.countRun) return;
    res.outside = out;
    $("#outsideProgress").textContent = out.stopped ? (out.read === 0 ? "Stopped before any record was read. Nothing was added." : "Stopped. The values found come from the records read so far.") : "";
    drawValues();
  } catch (e) {
    if (run !== state.countRun) return;
    const p = plainProblem(e, "the records");
    $("#outsideProgress").textContent = "";
    showValueError(p.auth ? p.message : "The values stored on the records could not be read.", p.raw);
  } finally {
    if (run === state.countRun) {
      state.counting = false;
      $("#countBtn").disabled = false;
      $("#countObject").disabled = false;
      $("#valueField").disabled = false;
      $("#outsideBtn").disabled = false;
      $("#outsideStop").hidden = true;
      drawValueFields();
      drawChosen();
    }
  }
}

async function runValues() {
  if (state.counting || state.reading || !state.result) return;
  const obj = state.result.objects.find((o) => o.api === $("#countObject").value && o.state === "ok");
  const row = state.result.rows.find((r) => r.object === $("#countObject").value && r.api === $("#valueField").value && r.valueCount && r.valueCount.can);
  if (!obj || !row) return;
  showValueError("");
  const run = ++state.countRun;
  const control = { cancel: false };
  state.countControl = control;
  state.counting = true;
  for (const id of ["#countBtn", "#valueBtn", "#valueField", "#countObject"]) $(id).disabled = true;
  $("#valueStop").hidden = false;
  $("#valueStop").disabled = false;
  drawChosen();
  $("#valueProgress").textContent = `Counting the records of ${obj.label}...`;
  $("#outsideProgress").textContent = "";
  try {
    const res = await readValueCounts(state.api, obj, row, {
      control,
      onProgress: (p) => { if (run === state.countRun) $("#valueProgress").textContent = p.stage === "total" ? `Counting the records of ${obj.label}...` : `Counted ${nf(p.done)} of ${nf(p.total)} values of ${row.label}...`; },
    });
    if (run !== state.countRun) return;
    state.values = { obj, field: { api: row.api, label: row.label }, res };
    $("#valueProgress").textContent = res.stopped ? "Stopped. The values that were not counted say so." : "";
    if (res.state === "failed") showValueError(res.problem, res.raw);
    drawValues();
  } catch (e) {
    if (run !== state.countRun) return;
    const p = plainProblem(e, "the counts");
    $("#valueProgress").textContent = "";
    showValueError(p.auth ? p.message : "The values could not be counted. Nothing was counted for this field.", p.raw);
  } finally {
    if (run === state.countRun) {
      state.counting = false;
      $("#countBtn").disabled = false;
      $("#countObject").disabled = false;
      $("#valueField").disabled = false;
      $("#valueStop").hidden = true;
      drawValueFields();
      drawChosen();
    }
  }
}

$("#valueBtn").addEventListener("click", runValues);
$("#outsideBtn").addEventListener("click", runOutside);
$("#outsideStop").addEventListener("click", () => { if (state.countControl) state.countControl.cancel = true; $("#outsideStop").disabled = true; $("#outsideProgress").textContent = "Stopping after the page being read..."; });
$("#valueStop").addEventListener("click", () => { if (state.countControl) state.countControl.cancel = true; $("#valueStop").disabled = true; $("#valueProgress").textContent = "Stopping after the question being asked..."; });
// a new choice of object or field: the table above belongs to the old choice, so it goes (and the CSV button with it)
function forgetValues() { if (state.counting) return; state.values = null; showValueError(""); $("#valueProgress").textContent = ""; $("#outsideProgress").textContent = ""; drawValues(); }
$("#countObject").addEventListener("change", () => { forgetValues(); drawValueFields(); });
$("#valueField").addEventListener("change", forgetValues);
$("#valueCsv").addEventListener("click", () => {
  const v = state.values;
  if (!v) return;
  download(valuesFileName(v.obj.api, v.field.api, new Date()), valuesCsv(v.res, v.obj, v.field), "text/csv;charset=utf-8");
});

$("#countBtn").addEventListener("click", runCount);
$("#countStop").addEventListener("click", () => { if (state.countControl) state.countControl.cancel = true; $("#countStop").disabled = true; $("#countProgress").textContent = "Stopping after the question being asked..."; });

// ---------- filters ----------

let filterTimer = 0;
$("#textFilter").addEventListener("input", () => {
  clearTimeout(filterTimer);
  filterTimer = setTimeout(() => { state.filter.words = searchTerms($("#textFilter").value); refresh(); }, 120);
});
$("#typeFilter").addEventListener("change", () => { state.filter.type = $("#typeFilter").value; refresh(); });
$("#objectFilter").addEventListener("change", () => { state.filter.object = $("#objectFilter").value; refresh(); });
$("#customOnly").addEventListener("change", () => { state.filter.custom = $("#customOnly").checked; refresh(); });
$("#noDesc").addEventListener("change", () => { state.filter.noDescription = $("#noDesc").checked; refresh(); });
$("#requiredOnly").addEventListener("change", () => { state.filter.required = $("#requiredOnly").checked; refresh(); });
$("#noValues").addEventListener("change", () => { state.filter.noValues = $("#noValues").checked; refresh(); });

// ---------- copy and download ----------

async function copyText(text, okMessage) {
  let copied = false;
  try { await navigator.clipboard.writeText(text); copied = true; } catch { copied = false; }
  $("#copyFallback").hidden = copied;
  if (copied) { $("#copied").textContent = okMessage; setTimeout(() => { $("#copied").textContent = ""; }, 2500); }
  else { $("#copyText").value = text; $("#copyText").select(); $("#copied").textContent = ""; }
}

function download(name, text, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadRows(rows, partial) {
  const apis = [...new Set(rows.map((r) => r.object))];
  const f = fieldsCsv(rows, { tz: TZ, counts: state.counts });
  download(csvFileName(apis, new Date(), { partial }), f.text, "text/csv;charset=utf-8");
  $("#fileNote").textContent = `Downloaded ${nf(rows.length)} field${rows.length === 1 ? "" : "s"}. ${splitNote(f.splits)}`.trim();
}

$("#csvAll").addEventListener("click", () => downloadRows(state.result.rows, false));
$("#csvShown").addEventListener("click", () => downloadRows(state.shown, true));
$("#copyShown").addEventListener("click", () => {
  const f = fieldsTsv(state.shown, { tz: TZ, counts: state.counts });
  $("#fileNote").textContent = splitNote(f.splits);
  return copyText(f.text, `${nf(state.shown.length)} field${state.shown.length === 1 ? "" : "s"} copied. Paste into Excel.`);
});

// ---------- connecting ----------

const DEMO_HINTS = [
  "Type Account, press Enter, then look at the fields. Account has a 130-value picklist, one with 700 long values (the file continues it in a second column), a formula, a master-detail, a lookup to three objects, an address with its parts and a required field.",
  "Tick \"Custom fields with no description\": that is the list of fields to document (only custom fields can be given a description in Setup).",
  "Search for \"finance\" or \"Code\": the search looks in labels, API names, descriptions, help text and picklist values.",
  "Also pick \"Support Ticket\" (its descriptions cannot be read here, and the cells say so), \"Archive Entry\" (cannot be read at all, listed as failed) and \"Big Demo Object\" (522 fields).",
  "Pick Account, Case and Event Log, get the fields, then use \"Count how many records have a value\" for each object. Account shows every case, from all records to none, and Event Log times out (no field is shown as 0). Each question takes a moment, so you can press Stop.",
  "Pick Account and get the fields, then under \"Count each value of a picklist\" choose Industry and press Count each value: one value is no longer active but holds records, and most records have no value. Choose Interests (multi-select) for a record counted under several values; Event Log's Channels times out and gives up. Invoice's Stage has no records. On Interests, press \"Find values outside the list\" and then Stop part way: the values found come from the records read so far and the file has no counts for them. The demo gives 10 records a request, so its number of requests differs from the \"up to 2,000\" on the cost line.",
  "Help text with commas, quotes and line breaks, and a note that starts with an equals sign, come out right in the CSV and in the Excel text.",
];

async function start() {
  $("#countWho").textContent = `${COUNT_WHO_NOTE} ${COUNT_COST_NOTE}`;
  $("#knowList").replaceChildren(...[REQUIRED_NOTE, PICKLIST_NOTE, DEFINITION_NOTE, COUNT_RULE_NOTE, COUNT_WHO_NOTE, TIME_NOTE(TZ)].map((t) => el("li", { text: t })));
  drawChosen();
  let session;
  if (DEMO) {
    state.api = new SfApi({ apiHost: DEMO_ORG.host, sessionId: "demo", fetchImpl: demoFetch });
    showDemoOrg($("#org"));
    $("#demoHints").hidden = false;
    $("#demoTrySummary").textContent = `Things to try in this demo (${DEMO_HINTS.length})`;
    $("#demoHintList").replaceChildren(...DEMO_HINTS.map((h) => el("li", { text: h })));
  } else {
    try {
      if (DEV) {
        session = { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf` };
      } else if (HOST && typeof chrome !== "undefined" && chrome.cookies) {
        $("#org").textContent = `Connecting to ${HOST}...`;
        session = await findSession(HOST, chrome.cookies);
      } else {
        $("#org").textContent = NOT_CONNECTED;
        return;
      }
    } catch (e) {
      $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
      showError(e?.status === 401 || /session/i.test(e?.message || "") ? e.message : "Could not connect to the org. If you have been away a while, reload the Salesforce tab and try again.", e?.message);
      return;
    }
    state.api = new SfApi(session);
    const host = DEV ? (HOST || "") : (HOST || session.apiHost);
    $("#org").textContent = DEV ? "Local dev server" : host;
    readOrg(state.api, host).then((org) => {
      showOrg($("#org"), { org, host: DEV ? "" : host, dev: DEV });
    }).catch(() => { /* the header keeps the host */ });
  }
  $("#objCount").textContent = "Reading the list of objects...";
  try {
    state.objects = await readObjectList(state.api);
    state.objectsRead = true;
    $("#objSearch").disabled = false;
    const ctx = pickContextObject(state.objects, contextFromParams(params));
    if (ctx) { state.chosen = [ctx]; $("#objSearch").value = ""; }
    drawChosen();
    drawObjectList();
    if (ctx) $("#progress").textContent = `${labelOf(ctx)} is chosen because you came from its page in Salesforce. Add more objects, or press Get the fields.`;
  } catch (e) {
    $("#objCount").textContent = "";
    const p = plainProblem(e, "the list of objects");
    showError(p.message, p.raw);
  }
}

start().catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", {
    href: issueUrl({ kind, tool: FEEDBACK_TOOLS.fieldlist, version }), target: "_blank", rel: "noopener noreferrer", text,
  });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
