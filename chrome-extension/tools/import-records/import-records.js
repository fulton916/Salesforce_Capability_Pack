// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Import or update records: the page. It updates records that exist, from pasted rows or a CSV file. The rules are in import-records-logic.js, the
// org reads in import-records-read.js. Nothing is sent from this file except through planUpdate and the shared panel (shared/org-write.js,
// shared/change-panel.js): the save is exactly what the preview showed, and any change to the rows, the matching or a choice closes the preview.
// Org and file text goes onto the page with textContent only. Nothing is stored: everything lives in this page until it is closed.
import { SfApi, findSession } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { readAllowChanges, watchAllowChanges } from "../../shared/menu-settings.js";
import { blockedByName, canChangeObject, planUpdate, WriteError } from "../../shared/org-write.js";
import { mountChangePanel, OFF_TEXT } from "../../shared/change-panel.js";
import { receiveHandover, isKey } from "../../shared/records-handover.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import {
  MAX_BYTES, DELIMITER_NAMES, decodeBytes, readTable, tableFromRows, listFields, idLabel, matchColumns, mappingProblems, questionsFor, needsZone, browserZone, zoneList, zoneLabel,
  checkRows, summarizeCheck, checkSentence, rowsToSend, mayPreview, rowOutcomes, outcomeCounts, OUTCOME_WORDS, NOT_SAVED, resultsCsv, notSavedCsv, problemsCsv,
  tableFromNotSaved, showInZone, ownCells, shortRowsText, resolveObject, previewRows, problemText, checkFixed, tableToText, idOnlyMapping, RICH_NOTE, createListGate,
} from "./import-records-logic.js";
import { readObjectList, readDescribe, readExisting } from "./import-records-read.js";
import { demoApi, DEMO_ORG, DEMO_HINTS, sampleText } from "./import-records-demo.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev");
const HOST = params.get("host");
const $ = (sel, root = document) => root.querySelector(sel);
const nf = (n) => Number(n).toLocaleString("en-US");
const PROBLEMS_PAGE = 50, RESULTS_PAGE = 100, PREVIEW_LIST = 100;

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
let manifestVersion = "";
try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }

// Everything the page knows, in memory only.
const S = {
  api: null, orgName: "", isSandbox: null, allowed: false,
  objects: [], prefixes: new Map(), object: "", describe: null, fields: [], fieldsByName: new Map(), idFieldLabel: "",
  table: null, source: "", mapping: null, choices: { blanks: "leave", dates: {}, numbers: {}, zone: browserZone(), fixed: [] }, fixedDone: null, held: null, boxText: null, boxFromRows: false,
  rev: 0, checked: null, summary: null, leftOut: false, checking: false, problemsShown: PROBLEMS_PAGE,
  preview: null, previewing: false, phase: "setup", outcomes: null, resultFilter: "all", resultsShown: RESULTS_PAGE,
  leftBehind: false, // rows were not saved and neither download was used, and they were not taken back: leaving or starting over warns
};
const listGate = createListGate();
let objSeq = 0, readSeq = 0, checkSeq = 0, prevSeq = 0, switchSeq = 0;

// ---------- small helpers ----------
function say(node, text, tone = "") { node.textContent = text; node.classList.toggle("bad", tone === "bad"); node.classList.toggle("good", tone === "good"); }
function showError(node, text) { node.hidden = !text; node.textContent = text || ""; }
function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = el("a", { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
const stamp = () => new Date().toISOString().replace(/[:T]/g, "-").slice(0, 16);
const rowName = (no) => { const r = S.table?.rows.find((x) => x.no === no); return r?.was ? `${no} (was ${r.was})` : String(no); };
const clip = (t, n = 40) => (String(t).length > n ? String(t).slice(0, n) + "…" : String(t));
/** Whether the person's focus is nowhere useful: on the page body, on something removed, hidden or disabled. */
function focusLost() {
  const a = document.activeElement;
  return !a || a === document.body || a === document.documentElement || !a.isConnected || a.matches(":disabled") || !!a.closest("[hidden]");
}
/** Puts the focus on the first of these (selectors) that is visible and usable, but only when it is lost or sits in something the action itself owns
 *  (`own`: selectors). Focus that the person is using is never taken away. */
function settle(targets, own = []) {
  const a = document.activeElement;
  if (!focusLost() && !own.some((sel) => a.closest(sel))) return;
  for (const sel of targets) {
    const n = $(sel);
    if (n && !n.matches(":disabled") && !n.closest("[hidden]")) { n.focus(); return; }
  }
}
const plural = (n, one, many) => `${nf(n)} ${n === 1 ? one : many}`;

// ---------- the switch ----------
function offNote() {
  const mark = "the extension's Settings", at = OFF_TEXT.indexOf(mark);
  const link = el("a", { href: new URL("../../settings.html", import.meta.url).href, target: "_blank", rel: "noopener", text: mark });
  link.addEventListener("click", (e) => { try { if (globalThis.chrome?.runtime?.openOptionsPage) { e.preventDefault(); chrome.runtime.openOptionsPage(); } } catch { /* the plain link still works */ } });
  return [OFF_TEXT.slice(0, at), link, OFF_TEXT.slice(at + mark.length), " You can still load rows and check them here, but not preview or save."];
}
async function readSwitch() {
  const t = ++switchSeq, v = await readAllowChanges();
  if (t !== switchSeq) return; // an older answer never replaces a newer one
  S.allowed = v;
  const note = $("#switchNote");
  note.hidden = v;
  note.replaceChildren(...(v ? [] : offNote()));
  gates();
}

// ---------- the object ----------
function objNote(text, tone = "") { say($("#objectNote"), text, tone); }

/** Clears the rows and everything made from them (not the object). */
function clearRows() {
  S.table = null; S.source = ""; S.mapping = null; S.outcomes = null; S.phase = "setup"; S.leftBehind = false;
  S.choices = { blanks: "leave", dates: {}, numbers: {}, zone: S.choices.zone, fixed: [] };
  S.held = null; S.boxText = null; S.boxFromRows = false;
  readSeq++;
  $("#paste").value = ""; $("#file").value = "";
  for (const r of document.querySelectorAll('input[name="blanks"]')) r.checked = r.value === "leave";
  invalidate("");
  $("#readNote").textContent = ""; showError($("#readError"), "");
  $("#boxNote").hidden = true; $("#boxDiff").hidden = true; $("#fixedNote").textContent = "";
  $("#firstRowsBox").hidden = true; $("#stepMatch").hidden = true; $("#stepCheck").hidden = true; $("#stepSave").hidden = true; $("#stepResults").hidden = true;
}

/** Chooses the kind of record from what was typed. Returns true when records of it can be changed. */
async function useObject(text) {
  const my = ++objSeq;
  if (listGate.state !== "ready") {
    // The list of kinds of record is still being read, or could not be read: wait for it (a try again after a failure), never say "there is no such kind of record" from an empty list.
    if (listGate.state === "failed") readObjects();
    objNote("Reading the kinds of record in your org...");
    const ok = await listGate.wait();
    if (my !== objSeq) return false; // a later choice wins
    if (!ok) { objNote(`The kinds of record in your org could not be read: ${listGate.error}. Press Go to try again.`, "bad"); return false; }
  }
  const r = resolveObject(text, S.objects);
  if (r.error) { objNote(r.error, "bad"); return false; }
  if (r.object === S.object && S.describe) { objNote(`Records of ${S.describe.label} can be changed here.`, "good"); return true; }
  if (S.table && S.phase === "setup" && S.object && !confirm(`You have ${plural(S.table.dataRows, "row", "rows")} loaded and nothing is saved. Changing the kind of record clears them. Change anyway?`)) { $("#objectInput").value = S.object; return false; }
  const early = blockedByName(r.object);
  if (early) { clearObject(); objNote(`Records of ${r.object} cannot be changed with this tool: ${early}.`, "bad"); return false; }
  objNote(`Reading the fields of ${r.object}...`);
  let describe;
  try { describe = await readDescribe(S.api, r.object); } catch (e) { if (my === objSeq) { clearObject(); objNote(`The fields of ${r.object} could not be read: ${e?.message || e}`, "bad"); } return false; }
  if (my !== objSeq) return false; // a newer choice was made while this one was read
  const can = canChangeObject(r.object, describe);
  if (!can.ok) { clearObject(); objNote(can.why, "bad"); return false; }
  clearRows();
  S.object = r.object; S.describe = describe; S.fields = listFields(describe); S.fieldsByName = new Map(S.fields.map((f) => [f.name, f])); S.idFieldLabel = idLabel(describe);
  $("#objectInput").value = r.object;
  objNote(`Records of ${describe.label || r.object} can be changed here (${nf(S.fields.filter((f) => f.changeable).length)} of its fields can be set).`, "good");
  $("#stepRows").hidden = false;
  return true;
}
function clearObject() { clearRows(); S.object = ""; S.describe = null; S.fields = []; S.fieldsByName = new Map(); $("#stepRows").hidden = true; }

// ---------- the rows ----------
/** `box`: where the rows came from. "box" = the paste box (what it holds is the rows), "rows" = rows nobody can edit on the page (a query, a take-back): they are put into the
 *  box too, so they can be changed there, "file" = a file (the box is emptied). `idOnly`: match only the Id column (rows read from the org earlier). */
function loadTable(table, source, { keep = false, box = "box", idOnly = false } = {}) {
  const sameHeader = keep && S.table && S.table.header.length === table.header.length && S.table.header.every((h, i) => h === table.header[i]);
  let mapping = sameHeader && S.mapping ? S.mapping : matchColumns(table.header, S.fields, S.idFieldLabel);
  if (!(sameHeader && S.mapping)) {
    if (idOnly) { const r = idOnlyMapping(mapping); mapping = r.mapping; S.held = r.held; } else S.held = null;
  }
  if (!sameHeader) S.choices = { ...S.choices, dates: {}, numbers: {} };
  if (box === "rows") $("#paste").value = tableToText(table.header, table.rows.map((r) => ownCells(r, table.header.length)));
  else if (box === "file") $("#paste").value = "";
  S.boxText = box === "file" ? null : $("#paste").value; S.boxFromRows = box === "rows";
  S.table = table; S.source = source; S.mapping = mapping; S.outcomes = null; S.phase = "setup";
  invalidate("");
  renderRows(); renderMatch(); renderResults(); renderBoxNote();
  $("#stepMatch").hidden = false; $("#stepCheck").hidden = false; $("#stepSave").hidden = false;
  gates();
}

const boxDiffers = () => S.boxText !== null && $("#paste").value !== S.boxText;
function renderBoxNote() {
  $("#boxNote").hidden = !S.boxFromRows;
  $("#boxNote").textContent = S.boxFromRows ? "These rows did not come from this box, so there was nothing to edit them in. They are in the box now: change them here, or copy them to Excel and paste them back, then press \"Read the pasted rows\"." : "";
  const d = boxDiffers();
  $("#boxDiff").hidden = !d;
  $("#boxDiff").textContent = d ? "The text in the box is not the rows used below. Press \"Read the pasted rows\" to use it. Until then the preview cannot start, so what you see in the box is never different from what is saved." : "";
}

function renderRows() {
  const t = S.table;
  const bits = [`${plural(t.dataRows, "row", "rows")} and ${plural(t.header.length, "column", "columns")} read`, S.source];
  if (t.emptyRows) bits.push(`${plural(t.emptyRows, "empty row", "empty rows")} will be ignored`);
  if (shortRowsText(t)) bits.push(shortRowsText(t));
  if (t.apostrophes) bits.push(`${plural(t.apostrophes, "cell", "cells")} started with ' before a sign; that is how downloaded files protect a spreadsheet, so it was taken away`);
  { const t = bits.filter(Boolean).join(". "); $("#readNote").textContent = /[.!?]$/.test(t) ? t : t + "."; }
  const head = el("tr", {}, el("th", { class: "num", scope: "col", text: "Row" }), t.header.map((h, i) => el("th", { scope: "col", title: h, text: h || `(column ${i + 1}, no name)` })));
  const body = previewRows(t).map((r) => el("tr", {}, el("td", { class: "num", text: rowName(r.no) }), r.cells.slice(0, t.header.length).map((c) => el("td", { title: c, text: c }))));
  $("#firstRows").replaceChildren(el("thead", {}, head), el("tbody", {}, body));
  $("#firstRowsBox").hidden = false;
}

const readFailed = (text) => showError($("#readError"), S.table ? `${text} The rows read before are still the ones in use below.` : text);
function readPasted() {
  const my = ++readSeq;
  showError($("#readError"), "");
  const text = $("#paste").value;
  if (!text.trim()) { showError($("#readError"), "There is nothing in the box. Paste the rows you copied in Excel (with their first row of column names)."); return; }
  const r = readTable(text);
  if (my !== readSeq) return;
  if (!r.ok) { readFailed(r.error); return; }
  loadTable(r.table, `Read from the pasted text (${DELIMITER_NAMES[r.table.delimiter] || "comma"} separated)`, { idOnly: S.held !== null });
}

async function readFile(file) {
  const my = ++readSeq;
  showError($("#readError"), "");
  if (!file) return;
  if (file.size > MAX_BYTES) { showError($("#readError"), `This file is ${(file.size / 1048576).toFixed(1)} MB. At most ${MAX_BYTES / 1048576} MB can be read here. Split it into parts.`); return; }
  let bytes;
  try { bytes = await file.arrayBuffer(); } catch { if (my === readSeq) showError($("#readError"), "The file could not be read."); return; }
  if (my !== readSeq) return; // a newer choice was made while this file was read
  const d = decodeBytes(bytes);
  const r = readTable(d.text);
  if (!r.ok) { readFailed(r.error); return; }
  loadTable(r.table, `Read from ${file.name} (${DELIMITER_NAMES[r.table.delimiter] || "comma"} separated, ${d.encoding})${d.note ? ". " + d.note : ""}`, { box: "file" });
}

// ---------- matching ----------
const optionTexts = () => S.fields.map((f) => ({ value: f.name, disabled: !f.changeable, text: f.changeable ? `${f.label} (${f.name})` : `${f.label} (${f.name}) - cannot be changed: ${f.why}` }));

function renderMatch() {
  const t = S.table, opts = optionTexts();
  const first = (i) => t.rows.find((r) => !r.empty && String(r.cells[i] ?? "").trim() !== "")?.cells[i] ?? "";
  $("#mapList").replaceChildren(...t.header.map((h, i) => {
    const sel = el("select", { id: `map-${i}` },
      el("option", { value: "", text: "Do not use" }), el("option", { value: "__id__", text: "The record Id" }),
      opts.map((o) => el("option", { value: o.value, disabled: o.disabled, text: o.text })));
    sel.addEventListener("change", () => onMap(i, sel.value));
    return el("li", { class: "maprow" },
      el("div", { class: "mcol" }, el("strong", { text: h || `(column ${i + 1}, no name)` }), el("span", { class: "sample", text: first(i) ? `e.g. ${clip(first(i), 50)}` : "(all blank)" })),
      el("div", {}, el("label", { class: "sr", for: `map-${i}`, text: `Field for the column ${h || i + 1}` }), sel),
      el("p", { class: "mnote", id: `mnote-${i}` }));
  }));
  syncMap();
  renderFixed();
  renderQuestions();
}

const fixed = (i) => ["dotted", "attributes", "unnamed"].includes(S.mapping.kinds[i]);
function syncMap() {
  const m = S.mapping, fieldCount = new Map();
  m.fieldOf.forEach((n, i) => { if (n && i !== m.idCol) fieldCount.set(n, (fieldCount.get(n) || 0) + 1); });
  for (const x of S.choices.fixed) if (fieldCount.has(x.field)) fieldCount.set(x.field, fieldCount.get(x.field) + 1);
  $("#idOnlyBox").hidden = !S.held;
  S.table.header.forEach((h, i) => {
    const sel = $(`#map-${i}`), note = $(`#mnote-${i}`);
    sel.value = i === m.idCol ? "__id__" : m.fieldOf[i] || "";
    sel.disabled = fixed(i);
    let text = "", bad = false;
    if (i === m.idCol) text = "This column holds the record Id.";
    else if (m.fieldOf[i]) {
      if (fieldCount.get(m.fieldOf[i]) > 1) { text = "Another column, or \"Set one value for every row\" below, is set to the same field. Use only one of them."; bad = true; } else if (m.kinds[i] === "label") text = m.notes[i];
      if (S.fieldsByName.get(m.fieldOf[i])?.rich) text = [text, RICH_NOTE].filter(Boolean).join(" ");
    }
    else text = m.notes[i] || "Not used.";
    note.textContent = text; note.classList.toggle("bad", bad);
  });
}

function onMap(i, value) {
  const m = S.mapping;
  if (value === "__id__") { if (m.idCol >= 0 && m.idCol !== i) m.fieldOf[m.idCol] = ""; m.idCol = i; m.fieldOf[i] = ""; }
  else { if (m.idCol === i) m.idCol = -1; m.fieldOf[i] = value; }
  m.kinds[i] = "chosen";
  syncMap(); renderQuestions(); invalidate();
}

function matchProblemsNow() { return [...mappingProblems(S.mapping, S.table.header, S.fieldsByName, S.choices.fixed), ...checkFixed(S.choices.fixed, S.fieldsByName, { zone: S.choices.zone, refPrefixes: S.prefixes }).problems]; }

function useAllMatched() {
  const m = S.mapping, from = matchColumns(S.table.header, S.fields, S.idFieldLabel);
  S.table.header.forEach((_, i) => { if (m.kinds[i] === "held" && !m.fieldOf[i] && i !== m.idCol) { m.fieldOf[i] = from.fieldOf[i]; m.kinds[i] = from.kinds[i]; m.notes[i] = from.notes[i]; } });
  S.held = null;
  syncMap(); renderQuestions(); invalidate();
  settle(["#map-0", "#check"]);
}

// ---------- one value for every row ----------
function renderFixed() {
  const sel = $("#fixedField");
  sel.replaceChildren(el("option", { value: "", text: "Choose a field" }), ...optionTexts().map((o) => el("option", { value: o.value, disabled: o.disabled, text: o.text })));
  $("#fixedList").replaceChildren(...S.choices.fixed.map((x) => {
    const f = S.fieldsByName.get(x.field), shown = x.empty ? "(empty)" : x.text;
    return el("li", {}, el("span", { text: `${f?.label || x.field} = ${clip(shown, 60)}` }), " ", f?.rich ? el("span", { class: "hint", text: RICH_NOTE }) : null, " ",
      el("button", { type: "button", class: "mini", text: "Remove", "aria-label": `Remove the value for ${f?.label || x.field}`, onclick: () => { S.choices.fixed = S.choices.fixed.filter((y) => y !== x); renderFixed(); renderQuestions(); syncMap(); invalidate(); settle(["#fixedField"]); } }));
  }));
}
function addFixed() {
  const note = $("#fixedNote"), name = $("#fixedField").value, empty = $("#fixedEmpty").checked, text = $("#fixedText").value;
  const f = S.fieldsByName.get(name);
  if (!f) return say(note, "Choose the field first.", "bad");
  const col = S.mapping.fieldOf.findIndex((n, i) => n === name && i !== S.mapping.idCol);
  if (col >= 0) return say(note, `${f.label} is matched to the column "${S.table.header[col] || `column ${col + 1}`}". Set it with the column or here, not both: choose "Do not use" for that column first.`, "bad");
  if (S.choices.fixed.some((x) => x.field === name)) return say(note, `${f.label} already has a value for every row. Remove it first to give another.`, "bad");
  const x = { field: name, text: empty ? "" : text, empty };
  const c = checkFixed([x], S.fieldsByName, { zone: S.choices.zone, refPrefixes: S.prefixes });
  if (c.problems.length) return say(note, c.problems.join(" "), "bad");
  S.choices.fixed = [...S.choices.fixed, x];
  say(note, `${f.label} will be ${empty ? "emptied" : `set to ${clip(c.lines[0].shown, 60)}`} on every row.`, "good");
  $("#fixedField").value = ""; $("#fixedText").value = ""; $("#fixedEmpty").checked = false; $("#fixedText").disabled = false;
  renderFixed(); renderQuestions(); syncMap(); invalidate();
  settle(["#fixedField"]);
}

// ---------- the questions ----------
function renderQuestions() {
  const box = $("#questions");
  const qs = questionsFor(S.table, S.mapping, S.fieldsByName, S.choices);
  const parts = qs.map((q) => {
    const name = `q-${q.id}`;
    const examples = el("p", { class: "examples", "aria-live": "polite" });
    const paint = (cur) => { const now = questionsFor(S.table, S.mapping, S.fieldsByName, S.choices).find((x) => x.id === q.id); examples.textContent = now?.examples.length ? `Two examples from your rows: ${now.examples.join("; ")}` : ""; fs.classList.toggle("open", !now?.answered); };
    const fs = el("fieldset", { class: `choice ${q.answered ? "" : "open"}` },
      el("legend", { text: q.kind === "number" ? `How are numbers written? ${q.label}` : `How are dates written? ${q.label}` }),
      el("p", { class: "hint", text: `${nf(q.count)} ${q.count === 1 ? "cell is" : "cells are"} not written ${q.kind === "number" ? "as plain digits with a dot (1234.5)" : "as YYYY-MM-DD"}. Nothing is guessed: say how they are written.` }),
      q.options.map((o) => {
        const input = el("input", { type: "radio", name, value: o.id });
        input.checked = q.chosen === o.id;
        input.addEventListener("change", () => { (q.kind === "number" ? S.choices.numbers : S.choices.dates)[q.col] = o.id; paint(); invalidate(); });
        return el("label", { class: "check" }, input, el("span", {}, o.label, o.sample ? el("span", { class: "sample", text: ` (your first one: ${o.sample})` }) : null));
      }), examples);
    paint();
    return fs;
  });
  if (needsZone(S.table, S.mapping, S.fieldsByName, S.choices.fixed)) {
    const zones = zoneList(), label = el("p", { class: "examples" });
    const sel = el("select", { id: "zone" }, zones.map((z) => el("option", { value: z, text: z })));
    sel.value = zones.includes(S.choices.zone) ? S.choices.zone : browserZone();
    S.choices.zone = sel.value;
    const paint = () => { try { label.textContent = `Date and time cells without their own time zone are read in ${zoneLabel(Date.now(), sel.value)}. A time the clocks skip or repeat is refused.`; } catch { label.textContent = ""; } };
    sel.addEventListener("change", () => { S.choices.zone = sel.value; paint(); invalidate(); });
    paint();
    parts.push(el("fieldset", { class: "choice" }, el("legend", { text: "Time zone" }), el("p", { class: "hint", text: `Your browser's time zone is ${browserZone()}. Change it if the times in your file are in another zone.` }), el("label", { class: "pick-label inline", for: "zone", text: "Times in the file are in " }), sel, label));
  }
  box.replaceChildren(...parts);
  gates();
}

// ---------- gates: what is ready ----------
function gates() {
  if (!S.table || !S.mapping) return;
  const problems = matchProblemsNow();
  const open = questionsFor(S.table, S.mapping, S.fieldsByName, S.choices).filter((q) => !q.answered);
  const mp = $("#matchProblems");
  mp.hidden = !problems.length;
  mp.replaceChildren(...(problems.length ? [el("ul", {}, problems.map((p) => el("li", { text: p })))] : []));
  const why = [...problems, ...open.map((q) => `Say how the ${q.kind === "number" ? "numbers" : "dates"} are written in ${q.label}.`)];
  const saving = S.phase !== "setup";
  $("#check").disabled = saving || S.checking || why.length > 0;
  $("#checkWhy").textContent = why.length ? "Not yet: finish step 3 first." : "";
  const may = S.summary ? mayPreview(S.summary, S.leftOut) : { ok: false, why: "Check the rows first (step 4)." };
  const boxDiff = boxDiffers();
  const canPreview = !saving && !S.checking && may.ok && !S.previewing && !!S.checked && S.allowed && !boxDiff;
  $("#preview").disabled = !canPreview;
  $("#previewWhy").textContent = saving || S.previewing ? "" : !S.allowed ? "Changes are turned off in Settings (see the note at the top of the page)." : boxDiff ? "The text in the box in step 2 is not the rows used here. Press \"Read the pasted rows\" first." : may.ok ? "" : may.why;
}

/** Something the preview depends on changed (the rows, the matching, a choice). The check and the preview no longer fit: both are dropped. */
function invalidate(note) {
  S.rev++;
  S.checked = null; S.fixedDone = null; S.summary = null; S.leftOut = false; checkSeq++; S.checking = false;
  showError($("#checkError"), ""); $("#checkProgress").textContent = "";
  closePreview(note === undefined ? "You changed the rows, the matching or a choice after the preview, so the preview was closed. Nothing was saved. Check and preview again." : note);
  renderCheck();
  if (S.table) gates();
}

function closePreview(note) {
  if (S.phase !== "setup") return; // a save that has started is never cut short; its true result is shown when it ends
  const had = !!S.preview || S.previewing;
  prevSeq++; S.previewing = false;
  S.preview?.panel.destroy();
  S.preview = null;
  $("#changePanel").replaceChildren(); $("#previewRows").hidden = true;
  if (had || note === "") $("#previewStatus").textContent = had && note ? note : ""; // the sentence about a closed preview stays until the next preview, check or save
  if (S.table) gates();
  settle(["#preview", "#check", "#paste"]); // the preview, with the focus that was in it, is gone
}

// ---------- checking ----------
async function runCheck() {
  if (S.checking || !S.table) return;
  const my = ++checkSeq, rev = S.rev;
  S.checking = true; showError($("#checkError"), ""); $("#previewStatus").textContent = "";
  gates();
  const rows = S.table.rows.filter((r) => !r.empty);
  $("#checkProgress").textContent = `Looking for the records in your org: 0 of ${nf(rows.length)}`;
  let existing;
  try {
    existing = await readExisting(S.api, S.object, rows.map((r) => String(r.cells[S.mapping.idCol] ?? "").trim()), {
      progress: (done, total) => { if (my === checkSeq) $("#checkProgress").textContent = `Looking for the records in your org: ${nf(done)} of ${nf(total)}`; },
      isStale: () => my !== checkSeq || rev !== S.rev,
    });
  } catch (e) {
    if (my !== checkSeq || rev !== S.rev) return;
    S.checking = false; $("#checkProgress").textContent = "";
    showError($("#checkError"), `The records could not be looked up, so nothing was checked: ${e?.message || e}${e?.status === 401 ? "" : " If you have been away a while, reload the Salesforce tab and try again."}`);
    gates(); settle(["#check", "#paste"]); return;
  }
  if (my !== checkSeq || rev !== S.rev || !existing) { return; } // a newer check, or a change, came first: that one decides
  S.fixedDone = checkFixed(S.choices.fixed, S.fieldsByName, { zone: S.choices.zone, refPrefixes: S.prefixes });
  S.checked = checkRows(S.table, { fixed: S.fixedDone, fieldsByName: S.fieldsByName, mapping: S.mapping, choices: S.choices, keyPrefix: S.describe.keyPrefix, objectLabel: S.describe.label || S.object, existing, refPrefixes: S.prefixes });
  S.summary = summarizeCheck(S.checked);
  S.leftOut = false; S.problemsShown = PROBLEMS_PAGE; S.checking = false;
  $("#checkProgress").textContent = "";
  closePreview("The rows were checked again, so the old preview was closed.");
  renderCheck(); gates();
  settle(["#checkSummary"], ["#check"]);
}

function renderCheck() {
  const box = $("#checkResult");
  box.hidden = !S.checked;
  if (!S.checked) return;
  $("#checkSummary").textContent = checkSentence(S.summary);
  const fl = S.fixedDone?.lines || [];
  $("#fixedLine").hidden = !fl.length;
  $("#fixedLine").textContent = fl.length ? `Set for every row: ${fl.map((l) => `${l.label} = ${clip(l.shown, 60)}`).join("; ")}.` : "";
  const notes = S.checked.flatMap((r) => r.notes.map((n) => `Row ${rowName(r.no)}, ${n}`));
  $("#converted").hidden = !notes.length;
  $("#convertedSummary").textContent = `${plural(notes.length, "note", "notes")} about how cells were read (values changed to what Salesforce stores, or cells that are not in the row)`;
  $("#convertedList").replaceChildren(...notes.slice(0, 20).map((n) => el("li", { text: n })), ...(notes.length > 20 ? [el("li", { text: `...and ${nf(notes.length - 20)} more.` })] : []));
  const bad = S.checked.filter((r) => r.status === "problem");
  $("#problemsBox").hidden = !bad.length;
  if (!bad.length) return;
  const shown = bad.slice(0, S.problemsShown);
  $("#problems").replaceChildren(
    el("thead", {}, el("tr", {}, el("th", { class: "num", scope: "col", text: "Row" }), el("th", { scope: "col", text: "Record Id" }), el("th", { scope: "col", text: "What is wrong" }))),
    el("tbody", {}, shown.map((r) => el("tr", {}, el("td", { class: "num", "data-label": "Row", text: rowName(r.no) }), el("td", { title: r.id, "data-label": "Record Id", text: r.id }), el("td", { class: "wrap problem-why", "data-label": "What is wrong", text: problemText(r) })))));
  $("#problemsMore").hidden = bad.length <= shown.length;
  $("#problemsShowMore").textContent = `Show ${Math.min(PROBLEMS_PAGE, bad.length - shown.length)} more (${nf(bad.length - shown.length)} not shown)`;
  $("#leaveOutText").textContent = `Leave out the ${plural(bad.length, "row with a problem", "rows with problems")} and go on with the other ${nf(S.summary.ready)}. Left-out rows are not saved; they are listed as "Left out" in the results.`;
  $("#leaveOut").checked = S.leftOut;
}

// ---------- the preview and the save ----------
const labelOf = (field, text) => { const f = S.fieldsByName.get(field); return f?.values.find((v) => v.value === text)?.label; };
function describeValue(f, side) {
  const raw = side === "old" ? f.oldText : f.newText;
  if (!raw) return undefined;
  if (f.type === "datetime") return showInZone(raw, S.choices.zone) || undefined; // the stored value stays behind it (the panel adds it)
  if (f.type === "picklist") return labelOf(f.field, raw);
  if (f.type === "multipicklist") return raw.split(";").map((p) => labelOf(f.field, p.trim()) || p.trim()).join("; ");
  return undefined;
}

async function runPreview() {
  if (!S.checked || S.previewing || S.phase !== "setup" || boxDiffers()) return;
  if (!(await readAllowChanges())) { await readSwitch(); return; }
  const my = ++prevSeq, rev = S.rev;
  S.previewing = true;
  $("#changePanel").replaceChildren();
  $("#previewStatus").textContent = "Making the preview: reading the records again...";
  gates();
  const sent = rowsToSend(S.checked);
  const dropped = () => { S.previewing = false; $("#previewStatus").textContent = "The rows, the matching or a choice changed while the preview was being made, so it was dropped. Nothing was saved. Preview again."; gates(); settle(["#preview", "#check", "#paste"]); };
  let plan;
  try { plan = await planUpdate(S.api, { object: S.object, changes: sent.map((s) => ({ id: s.id, values: s.values })) }); }
  catch (e) {
    if (my !== prevSeq || rev !== S.rev) { if (my === prevSeq) dropped(); return; }
    S.previewing = false;
    $("#previewStatus").textContent = e instanceof WriteError ? e.plain : `The preview could not be made: ${e?.message || e}. If you have been away a while, reload the Salesforce tab and try again.`;
    gates(); settle(["#preview", "#check", "#paste"]); return;
  }
  if (my !== prevSeq) return; // a newer preview, or a change, took over
  if (rev !== S.rev) { dropped(); return; }
  $("#previewStatus").textContent = "";
  const panel = await mountChangePanel($("#changePanel"), plan, { describeValue, onPress, onAbort, onDone: (result) => done(result) });
  if (my !== prevSeq || rev !== S.rev) { panel.destroy(); if (my === prevSeq) dropped(); return; }
  S.previewing = false;
  S.preview = { plan, sent, panel };
  renderPreviewRows(plan, sent);
  gates();
  settle(["#preview"]);
}

/** The panel shows names only, so two records with one name cannot be told apart there: a short list of which row in the file is which record. */
function renderPreviewRows(plan, sent) {
  const shown = sent.slice(0, PREVIEW_LIST);
  $("#previewRowsSummary").textContent = `Row in your file, record, Id (${sent.length <= PREVIEW_LIST ? nf(sent.length) : `first ${nf(PREVIEW_LIST)} of ${nf(sent.length)}`})`;
  $("#previewRowsTable").replaceChildren(
    el("thead", {}, el("tr", {}, ["Row in your file", "Record", "Id"].map((h, i) => el("th", { scope: "col", class: i === 0 ? "num" : "", text: h })))),
    el("tbody", {}, shown.map((s, i) => el("tr", {}, el("td", { class: "num", "data-label": "Row in your file", text: rowName(s.no) }), el("td", { "data-label": "Record", text: plan.rows[i]?.name ?? "" }), el("td", { "data-label": "Id", text: s.id })))));
  $("#previewRowsMore").hidden = sent.length <= PREVIEW_LIST;
  $("#previewRowsMore").textContent = `${nf(sent.length - PREVIEW_LIST)} more rows are not listed here; they are in the preview above and in the results file.`;
  $("#previewRows").hidden = false;
}

function lock(on) { $("#lockable").disabled = on; for (const b of document.querySelectorAll("#demoHintList button")) b.disabled = on; gates(); }
function onPress() { S.phase = "saving"; $("#previewStatus").textContent = ""; lock(true); }
function onAbort() { S.phase = "setup"; lock(false); if (!S.allowed) closePreview("Changes to Salesforce were turned off in Settings just as you pressed Save, so nothing was sent. The preview was closed."); }
function done(result) {
  S.phase = "saved";
  S.outcomes = rowOutcomes(S.table, S.checked, S.preview.sent, S.preview.plan, result, S.leftOut);
  S.resultFilter = "all"; S.resultsShown = RESULTS_PAGE;
  S.leftBehind = S.outcomes.some((o) => NOT_SAVED.has(o.status));
  lock(true);
  $("#previewRows").hidden = true;
  renderResults();
  $("#stepResults").hidden = false;
  settle(["#resultsHead"], ["#changePanel"]);
}

// ---------- the results ----------
const toneOf = (s) => (s === "saved" ? "res-saved" : s === "unchanged" || s === "empty" ? "" : ["salesforce", "refused", "problem"].includes(s) ? "res-bad" : "res-other");
function renderResults() {
  const box = $("#stepResults");
  if (!S.outcomes) { box.hidden = true; return; }
  const counts = outcomeCounts(S.outcomes), notSaved = S.outcomes.filter((o) => NOT_SAVED.has(o.status)).length;
  $("#resultsSummary").textContent = `${plural(S.outcomes.length, "row", "rows")} in the file: ${Object.entries(counts).map(([k, n]) => `${nf(n)} ${OUTCOME_WORDS[k][0].toLowerCase()}${OUTCOME_WORDS[k].slice(1)}`).join(", ")}.`;
  const filter = $("#resultFilter");
  const keep = S.resultFilter;
  filter.replaceChildren(el("option", { value: "all", text: `All rows (${nf(S.outcomes.length)})` }), ...(notSaved ? [el("option", { value: "notsaved", text: `Not saved (${nf(notSaved)})` })] : []),
    ...Object.entries(counts).map(([k, n]) => el("option", { value: k, text: `${OUTCOME_WORDS[k]} (${nf(n)})` })));
  filter.value = [...filter.options].some((o) => o.value === keep) ? keep : "all";
  S.resultFilter = filter.value;
  const list = S.outcomes.filter((o) => (S.resultFilter === "all" ? true : S.resultFilter === "notsaved" ? NOT_SAVED.has(o.status) : o.status === S.resultFilter));
  const shown = list.slice(0, S.resultsShown);
  $("#resultsTable").replaceChildren(
    el("thead", {}, el("tr", {}, ["Row", "Record Id", "Result", "Why", "Salesforce says"].map((h, i) => el("th", { scope: "col", class: i === 0 ? "num" : "", text: h })))),
    el("tbody", {}, shown.map((o) => el("tr", {}, el("td", { class: "num", "data-label": "Row", text: rowName(o.no) }), el("td", { title: o.id, "data-label": "Record Id", text: o.id }), el("td", { class: toneOf(o.status), "data-label": "Result", text: OUTCOME_WORDS[o.status] }), el("td", { class: "wrap", "data-label": "Why", text: o.reason }), el("td", { class: "wrap", "data-label": "Salesforce says", text: o.says })))));
  $("#resultsMore").hidden = list.length <= shown.length;
  $("#resultsShowMore").textContent = `Show ${Math.min(RESULTS_PAGE, list.length - shown.length)} more (${nf(list.length - shown.length)} not shown)`;
  $("#notSavedDownload").disabled = !notSaved;
  $("#takeBack").disabled = !notSaved;
  $("#resultsNote").textContent = `The first download holds every row with its result, then your columns as they came. The second holds only the rows that were not saved, with your columns exactly as they came, ready to correct. Rows that already had the right values are not in it. A cell that starts with = + - or @ gets a ' in front in both files, so a spreadsheet does not run it as a formula. When you load the file again, this page takes that ' away by itself and says how many it took away. Downloading first matters: "Correct the rows" below replaces this list.`;
  box.hidden = false;
}

function takeBack() {
  if (!S.outcomes) return;
  const t = tableFromNotSaved(S.table, S.outcomes);
  if (!t.rows.length) return;
  S.phase = "setup"; S.outcomes = null; S.leftBehind = false;
  lock(false);
  loadTable(t, `The ${nf(t.dataRows)} rows that were not saved, taken back from the last save (numbered again from 2; the numbers in the first file are in brackets)`, { keep: true, box: "rows" });
  $("#stepMatch").scrollIntoView?.({ block: "start" });
  settle(["#map-0", "#check"]);
}

function startOver() {
  if (S.leftBehind && !confirm("Rows that were not saved have not been downloaded or taken back. Starting over loses them. Start over anyway?")) return;
  S.phase = "setup"; S.outcomes = null;
  lock(false);
  clearRows();
  $("#stepResults").hidden = true;
  settle(["#paste", "#objectInput"]);
}

// ---------- the connection ----------
function showOrg(name, sandbox, demo, edition = "") {
  $("#org").replaceChildren(...(demo ? [el("span", { class: "badge demo", text: "DEMO" }), " "] : []), el("strong", { text: name }), " ",
    sandbox === null ? el("span", { class: "badge prod", text: "Sandbox or production: not known" }) : el("span", { class: `badge ${sandbox ? "sbx" : "prod"}`, text: sandbox ? "Sandbox" : edition === "Developer Edition" ? "Developer Edition (not a sandbox)" : "Production" }));
}

function readObjects() {
  return listGate.load(async () => {
    S.objects = await readObjectList(S.api);
    S.prefixes = new Map(S.objects.map((o) => [o.name, o.keyPrefix]));
    $("#objectList").replaceChildren(...S.objects.filter((o) => o.updateable && o.queryable && !blockedByName(o.name)).sort((a, b) => a.label.localeCompare(b.label)).map((o) => el("option", { value: o.name, label: o.label })));
  });
}

async function start() {
  const hash = new URLSearchParams(location.hash.slice(1)), key = hash.get("handover");
  if (location.hash) history.replaceState(null, "", location.pathname + location.search); // the key is read once and not kept in the address
  if (DEMO) {
    S.api = demoApi({ prod: params.has("prod"), fast: params.has("fast"), slow: Number(params.get("slow")) || 0, slowsave: Number(params.get("slowsave")) || 0 });
    $("#demoHints").hidden = false;
    $("#demoHintList").replaceChildren(...DEMO_HINTS.map(([text, kind]) => el("li", {}, el("button", { type: "button", class: "mini", text: "Use", onclick: () => useDemo(kind) }), el("span", { text }))));
  } else {
    let session;
    try {
      if (DEV) session = { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf` };
      else if (HOST && typeof chrome !== "undefined" && chrome.cookies) { $("#org").textContent = `Connecting to ${HOST}...`; session = await findSession(HOST, chrome.cookies); }
      else { $("#org").textContent = "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab."; $("#objectInput").disabled = true; $("#objectGo").disabled = true; return; }
    } catch (e) {
      $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
      objNote(e?.status === 401 || /session/i.test(e?.message || "") ? e.message : "Could not connect to the org. If you have been away a while, reload the Salesforce tab and try again.", "bad");
      $("#objectInput").disabled = true; $("#objectGo").disabled = true; return;
    }
    S.api = new SfApi(session);
  }
  const host = DEMO ? DEMO_ORG.host : DEV ? (HOST || "") : (HOST || S.api.base);
  $("#org").textContent = DEV && !DEMO ? "Local dev server" : host;
  try {
    const org = await readOrg(S.api, host);
    S.orgName = org.name || host; S.isSandbox = org.isSandbox === true;
    showOrg(S.orgName, S.isSandbox, DEMO, org.edition);
  } catch { S.isSandbox = null; showOrg(DEV ? "Local dev server" : host, null, DEMO); }
  if (!(await readObjects())) objNote(`The list of kinds of record could not be read: ${listGate.error}. Press Go to try again.`, "bad");
  if (isKey(key)) {
    objNote("Waiting for the rows from the query page...");
    const r = await receiveHandover({ key, opener: window.opener, listen: (fn) => { addEventListener("message", fn); return () => removeEventListener("message", fn); }, origin: location.origin });
    if (!r.ok) { objNote(r.why, "bad"); return; }
    if (!(await useObject(r.object))) return;
    const t = tableFromRows(r.header, r.rows);
    if (!t.ok) { showError($("#readError"), t.error); return; }
    loadTable(t.table, `Taken over from the query page (${nf(r.rows.length)} rows)`, { box: "rows", idOnly: true });
  } else if (key !== null) objNote("The address has a key for taking over rows that is not valid, so no rows were taken over. Go back to the query page and press the button again.", "bad");
}

async function useDemo(kind) {
  if (S.phase !== "setup") return; // never while a save runs, or the results wait to be downloaded
  if (!(await useObject(kind === "contacts" ? "Contact" : "Account"))) return;
  $("#paste").value = sampleText(kind);
  readPasted();
}

// ---------- wiring ----------
$("#objectGo").addEventListener("click", () => useObject($("#objectInput").value));
$("#objectInput").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); useObject($("#objectInput").value); } });
$("#readPaste").addEventListener("click", readPasted);
$("#file").addEventListener("change", () => readFile($("#file").files[0]));
for (const r of document.querySelectorAll('input[name="blanks"]')) {
  r.addEventListener("change", () => {
    S.choices.blanks = document.querySelector('input[name="blanks"]:checked').value;
    $("#blankHint").textContent = S.choices.blanks === "empty" ? "Careful: every blank cell in a column you use will EMPTY that field on its record. A checkbox or a required field cannot be emptied; those rows are listed as problems." : "A blank cell does not change the field.";
    invalidate();
  });
}
$("#paste").addEventListener("input", () => {
  renderBoxNote();
  if (boxDiffers()) closePreview("The text in the box changed after the preview, so the preview was closed. Nothing was saved.");
  if (S.table) gates();
});
$("#useAllMatched").addEventListener("click", useAllMatched);
$("#fixedAdd").addEventListener("click", addFixed);
$("#fixedEmpty").addEventListener("change", () => { $("#fixedText").disabled = $("#fixedEmpty").checked; });
$("#check").addEventListener("click", runCheck);
$("#problemsShowMore").addEventListener("click", () => { S.problemsShown += PROBLEMS_PAGE; renderCheck(); settle(["#problemsShowMore", "#problemsDownload"]); });
$("#problemsDownload").addEventListener("click", () => { if (S.checked) download(`rows-with-problems-${S.object}-${stamp()}.csv`, problemsCsv(S.table, S.checked)); });
$("#leaveOut").addEventListener("change", () => { S.leftOut = $("#leaveOut").checked; closePreview("You changed what is left out after the preview, so the preview was closed. Nothing was saved. Preview again."); gates(); });
$("#preview").addEventListener("click", runPreview);
$("#resultFilter").addEventListener("change", () => { S.resultFilter = $("#resultFilter").value; S.resultsShown = RESULTS_PAGE; renderResults(); });
$("#resultsShowMore").addEventListener("click", () => { S.resultsShown += RESULTS_PAGE; renderResults(); settle(["#resultsShowMore", "#resultFilter"]); });
$("#resultsDownload").addEventListener("click", () => { if (S.outcomes) download(`import-results-${S.object}-${stamp()}.csv`, resultsCsv(S.table, S.outcomes, S.fixedDone?.lines || [])); S.leftBehind = false; });
$("#notSavedDownload").addEventListener("click", () => { if (S.outcomes) download(`not-saved-${S.object}-${stamp()}.csv`, notSavedCsv(S.table, S.outcomes)); S.leftBehind = false; });
$("#takeBack").addEventListener("click", takeBack);
$("#startOver").addEventListener("click", startOver);
addEventListener("beforeunload", (e) => { if (S.table && (S.phase !== "saved" || S.leftBehind)) { e.preventDefault(); e.returnValue = ""; } });
watchAllowChanges(async () => {
  const was = S.allowed;
  await readSwitch();
  if (was && !S.allowed) closePreview("Changes to Salesforce were turned off in Settings, so the preview was closed. Nothing was saved.");
});

readSwitch();
start().catch((e) => { $("#org").textContent = "Something went wrong while starting."; objNote(String(e?.message || e), "bad"); });
startLiveReload();

{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS.import, version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
