// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Import or update records: the page. It updates records that exist, or creates new ones, from pasted rows or a CSV file (the choice in step 1). The rules are in
// import-records-logic.js, the org reads in import-records-read.js. Nothing is sent from this file except through planUpdate / planCreate and the shared panel
// (shared/org-write.js, shared/change-panel.js): the save is exactly what the preview showed, and any change to the rows, the matching or a choice closes the preview.
// Org and file text goes onto the page with textContent only. Nothing is stored: everything lives in this page until it is closed.
import { SfApi, findSession, isSalesforceHost } from "../../shared/sfconn.js";
import { currentUserId } from "../../shared/current-user.js";
import { readOrg } from "../../shared/sfread.js";
import { readAllowChanges, watchAllowChanges } from "../../shared/menu-settings.js";
import { blockedByName, canChangeObject, planUpdate, planCreate, WriteError } from "../../shared/org-write.js";
import { mountChangePanel, OFF_TEXT } from "../../shared/change-panel.js";
import { receiveHandover, isKey } from "../../shared/records-handover.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import {
  MAX_BYTES, DELIMITER_NAMES, decodeBytes, readTable, tableFromRows, listFields, idLabel, matchColumns, mappingProblems, questionsFor, needsZone, browserZone, zoneList, zoneLabel,
  checkRows, summarizeCheck, checkSentence, rowsToSend, mayPreview, rowOutcomes, outcomeCounts, OUTCOME_WORDS, NOT_SAVED, resultsCsv, notSavedCsv, problemsCsv,
  tableFromNotSaved, showInZone, ownCells, shortRowsText, resolveObject, previewRows, problemText, checkFixed, tableToText, idOnlyMapping, RICH_NOTE, createListGate,
  createNotices, existingNoticeText, repeatNoticeText, referencedIds, takeBackSet, inheritWas, unknownCreateText, endSentence, unusedColumnsLine, UNKNOWN_ROW_SHORT, ID_COLUMN_CREATE_NOTE, key15,
  resultsFileInfo, markResultsColumns, resultsFileText, uncheckedLookups, uncheckedLookupsText,
} from "./import-records-logic.js";
import { readObjectList, readDescribe, readExisting, readReferenced } from "./import-records-read.js";
import { demoApi, DEMO_ORG, DEMO_HINTS, sampleText, demoMode, demoObject } from "./import-records-demo.js";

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
  api: null, orgName: "", isSandbox: null, allowed: false, mode: "update", userName: "", linkHost: "",
  acks: { existing: false, repeats: false, results: false }, notices: null, existingFound: null, resultsDownloaded: false, // creating: the person's yes to rows that look like existing records, to equal rows, and to a results file
  unchecked: [], fileInfo: null, // lookups that could not be checked (a kind of record that could not be read); what the loaded file is, when it is a results file of this page
  earlier: [], idsDownloaded: true, runNo: 0, // creating: the records made by runs before this one in this visit ({ label, newId, object }), whether the results file with every new Id was downloaded, and the number of runs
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

// ---------- the new Ids of the records this page created ----------
// Without the new Ids a mistake cannot be undone by hand, and they are only in the results file. While that file was not downloaded, everything that would throw the results away asks first.
const createdNow = () => (S.outcomes || []).filter((o) => o.status === "created" && o.newId);
const idCount = () => createdNow().length + S.earlier.length;
const idsAtRisk = () => idCount() > 0 && !S.idsDownloaded;
/** Asks before something throws the new Ids away (`what` says what the person is about to do). True when it may go on (the file was downloaded, nothing was created, or the person said yes). */
function confirmKeepIds(what) {
  if (!idsAtRisk()) return true;
  const n = idCount(), button = S.outcomes && S.phase === "saved" ? "\"Download all rows with their result (.csv)\" in step 6" : "\"Download the new Ids so far (.csv)\" at the top of the page";
  return confirm(`${what} would lose the new Ids of ${plural(n, "record", "records")} this page created. They are only in the results file, and it has not been downloaded. Without them a mistake cannot be undone. Press Cancel, then press the button ${button}, and come back. Go on without the file?`);
}
function forgetIds() { S.earlier = []; S.idsDownloaded = true; renderIdsBox(); }
/** The new Ids of the runs before this one, to download while the rows are corrected (the results file of the next run holds them too). */
function renderIdsBox() {
  const show = S.earlier.length > 0 && S.phase === "setup";
  $("#idsBox").hidden = !show;
  if (show) $("#idsText").textContent = `${plural(S.earlier.length, "record was", "records were")} created by an earlier run on this page. Their new Ids are only kept here until you close or leave this page${S.idsDownloaded ? " (you have downloaded them)" : ""}. The results file of the next run holds them too.`;
}

// ---------- the way of working: update records that exist, or create new ones ----------
const creating = () => S.mode === "create";
const MODE_NAMES = { update: "Update records that exist", create: "Create new records" };
/** Why records of this kind cannot be used in the chosen way (describe.updateable / describe.createable), or "". */
function modeProblem(describe) {
  const label = describe.label || describe.name;
  if (creating()) return describe.createable === true ? "" : `${label} records cannot be created through the API.`;
  return describe.updateable === true ? "" : `${label} records cannot be updated through the API.`;
}
const readyNote = () => (creating()
  ? `Records of ${S.describe.label || S.object} can be created here (${nf(S.fields.filter((f) => f.changeable).length)} of its fields can be given a value).`
  : `Records of ${S.describe.label || S.object} can be changed here (${nf(S.fields.filter((f) => f.changeable).length)} of its fields can be set).`);
const nameFieldOf = () => S.describe?.fields?.find((f) => f.nameField === true)?.name || "";
const setRadio = (m) => { for (const r of document.querySelectorAll('input[name="mode"]')) r.checked = r.value === m; };
/** The texts of the page that depend on the way of working. */
function modeTexts() {
  const c = creating();
  $("#modeHint").textContent = c ? "Each row becomes a new record. Nothing is sent before you have checked the rows, looked at the preview and typed the number to confirm. Rows that hold Ids of records that exist, and rows that are completely equal, need your yes first." : "Every row must hold the Id of a record that exists; its values are written to that record.";
  $("#objectHint").textContent = `Only ordinary business records (accounts, contacts, cases, opportunities and your own objects) can be ${c ? "created" : "changed"} here; users, profiles, permissions, groups and sharing cannot.`;
  $("#rowsHintMode").textContent = c ? "to be created as a new record" : "to be updated";
  $("#paste").placeholder = c ? "Account Name\tPhone\nNew Co\t+1 555 0100" : "Id\tPhone\n001...\t+1 555 0100";
  $("#matchHint").textContent = c
    ? "No Id column is needed: a new record gets its Id from Salesforce. A column that holds record Ids is not used. Every column can go to one field you may set on a new record, or be left out with \"Do not use\". Matching by API name or label is done for you; check it. Spaces and line breaks at the start and end of a cell are removed, as Salesforce does."
    : "One column must be the record Id. Every other column can go to one field, or be left out with \"Do not use\". Matching by API name or label is done for you; check it. Spaces and line breaks at the start and end of a cell are removed, as Salesforce does.";
  $("#fixedHint").textContent = `Optional. Give a field the same value on every ${c ? "new record" : "record"}, without a column for it. The value is checked like a cell (dates as YYYY-MM-DD, numbers as digits with a dot) and appears in the check, the preview and the results file. A field that has a column above cannot be set here too.`;
  $("#fixedEmptyLabel").hidden = c; $("#fixedEmpty").checked = false; $("#fixedText").disabled = false;
  $("#blankChoice").hidden = c; $("#createNote").hidden = !c;
  $("#picklistHint").textContent = c ? "A record type is chosen by its Id, in a column of its own (it works when you may set that field). Names of record types and of other related records are not looked up. A picklist value is checked against all the active values of its field, not against the record type or a controlling field; Salesforce checks the rest when it saves." : "Record types and dependent picklists are not considered here: a picklist value is checked against all the active values of its field, and Salesforce checks the rest when it saves.";
  $("#checkHint").textContent = c ? "The check reads from your org (it does not change anything). It looks at every row: every value, the required fields, and that the records a column points to exist." : "The check reads from your org (it does not change anything). It looks at every row: the Id, whether the record is there, and every value.";
  $("#saveHint").textContent = c ? "The preview shows each new record with its fields and values. Nothing is created until you confirm in the preview." : "The preview reads the records again and shows, for each one, the old and the new value. Nothing is saved until you confirm in the preview.";
  $("#preview").textContent = c ? "Preview the new records" : "Preview the changes";
  $("#notSavedDownload").textContent = c ? "Download the rows that were not created (.csv)" : "Download the rows that were not saved (.csv)";
  if (S.table) renderCreateNote();
}
function renderCreateNote() {
  const need = S.fields.filter((f) => f.required);
  $("#requiredLine").textContent = need.length ? `Required for a new ${S.describe?.label || "record"}: ${need.map((f) => f.label).join(", ")}. Each needs a column or one value for every row, and a cell in it that is not empty.` : `No field is required for a new ${S.describe?.label || "record"}, but a row needs at least one value.`;
}
function renderObjectList() {
  $("#objectList").replaceChildren(...S.objects.filter((o) => (creating() ? o.createable : o.updateable) && o.queryable && !blockedByName(o.name)).sort((a, b) => a.label.localeCompare(b.label)).map((o) => el("option", { value: o.name, label: o.label })));
}
/** The radio was pressed: with rows loaded and nothing saved the person is asked first (what is loaded is cleared), like for a change of the kind of record. */
function onModeChange(value) {
  if (value === S.mode) return;
  if (!confirmKeepIds(`Switching to "${MODE_NAMES[value]}"`)) { setRadio(S.mode); return; }
  if (S.table && S.phase === "setup" && !confirm(`You have ${plural(S.table.dataRows, "row", "rows")} loaded and nothing is saved. Switching to "${MODE_NAMES[value]}" clears them. Switch anyway?`)) { setRadio(S.mode); return; }
  forgetIds();
  switchMode(value);
}
function switchMode(m) {
  S.mode = m; setRadio(m);
  renderObjectList(); modeTexts();
  if (S.describe) {
    const why = modeProblem(S.describe);
    if (why) { clearObject(); objNote(why, "bad"); return; }
    clearRows();
    S.fields = listFields(S.describe, S.mode); S.fieldsByName = new Map(S.fields.map((f) => [f.name, f]));
    objNote(readyNote(), "good");
  } else clearRows();
}
/** Who will own the new records, and what the assignment rules do. */
function renderOwner() {
  const n = $("#ownerNote");
  n.hidden = !creating() || !S.describe;
  if (n.hidden) return;
  const owner = S.fieldsByName.get("OwnerId"), who = S.userName ? `${S.userName} (the person signed in here)` : "the person signed in here";
  const col = S.mapping && owner?.changeable ? S.mapping.fieldOf.findIndex((x, i) => x === "OwnerId" && i !== S.mapping.idCol) : -1;
  let first;
  if (!owner?.changeable) first = "Owner: this kind of record has no owner you can set; Salesforce decides who owns it (often it follows the record it belongs to).";
  else if (col >= 0) first = `Owner: each new record is owned by the user or queue whose Id is in the column "${S.table.header[col] || col + 1}". A row with an empty owner cell is owned by ${who}.`;
  else if (S.choices.fixed.some((x) => x.field === "OwnerId")) first = "Owner: every new record is owned by the one you set for every row.";
  else first = `Owner: the new records will be owned by ${who}. To give them another owner, match a column that holds the Id of a user (named OwnerId).`;
  n.textContent = `${first} Salesforce's assignment rules do not run for these records, so a new lead or case is not passed on to anyone by them; your org's own automation can still change the owner when the record is saved.`;
}
/** The address that opens a record in Salesforce, or "" (only a Salesforce host from ?host=, and only an Id that looks like one). */
const recordHref = (id) => (S.linkHost && /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/.test(String(id)) ? `https://${S.linkHost}/${id}` : "");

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
  S.fileInfo = null; $("#fileKindNote").hidden = true; renderIdsBox();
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
  if (r.object === S.object && S.describe) { objNote(readyNote(), "good"); return true; }
  if (S.object && !confirmKeepIds("Changing the kind of record")) { $("#objectInput").value = S.object; return false; }
  if (S.table && S.phase === "setup" && S.object && !confirm(`You have ${plural(S.table.dataRows, "row", "rows")} loaded and nothing is saved. Changing the kind of record clears them. Change anyway?`)) { $("#objectInput").value = S.object; return false; }
  forgetIds();
  const early = blockedByName(r.object);
  if (early) { clearObject(); objNote(`Records of ${r.object} cannot be changed with this tool: ${early}.`, "bad"); return false; }
  objNote(`Reading the fields of ${r.object}...`);
  let describe;
  try { describe = await readDescribe(S.api, r.object); } catch (e) { if (my === objSeq) { clearObject(); objNote(`The fields of ${r.object} could not be read: ${e?.message || e}`, "bad"); } return false; }
  if (my !== objSeq) return false; // a newer choice was made while this one was read
  const can = canChangeObject(r.object, describe);
  if (!can.ok) { clearObject(); objNote(can.why, "bad"); return false; }
  const wrongWay = modeProblem(describe);
  if (wrongWay) { clearObject(); objNote(wrongWay, "bad"); return false; }
  clearRows();
  S.object = r.object; S.describe = describe; S.fields = listFields(describe, S.mode); S.fieldsByName = new Map(S.fields.map((f) => [f.name, f])); S.idFieldLabel = idLabel(describe);
  $("#objectInput").value = r.object;
  objNote(readyNote(), "good");
  $("#stepRows").hidden = false;
  return true;
}
function clearObject() { clearRows(); S.object = ""; S.describe = null; S.fields = []; S.fieldsByName = new Map(); $("#stepRows").hidden = true; }

// ---------- the rows ----------
/** `box`: where the rows came from. "box" = the paste box (what it holds is the rows), "rows" = rows nobody can edit on the page (a query, a take-back): they are put into the
 *  box too, so they can be changed there, "file" = a file (the box is emptied). `idOnly`: match only the Id column (rows read from the org earlier). */
function loadTable(table, source, { keep = false, box = "box", idOnly = false } = {}) {
  const sameHeader = keep && S.table && S.table.header.length === table.header.length && S.table.header.every((h, i) => h === table.header[i]);
  let mapping = sameHeader && S.mapping ? S.mapping : matchColumns(table.header, S.fields, S.idFieldLabel, S.mode);
  if (!(sameHeader && S.mapping)) {
    if (idOnly) { const r = idOnlyMapping(mapping); mapping = r.mapping; S.held = r.held; } else S.held = null;
  }
  S.fileInfo = resultsFileInfo(table);
  if (S.fileInfo && !(sameHeader && S.mapping)) markResultsColumns(mapping, S.fileInfo, S.mode); // a results file of this page: its own columns are never matched to fields
  if (!sameHeader) S.choices = { ...S.choices, dates: {}, numbers: {} };
  if (box === "rows") $("#paste").value = tableToText(table.header, table.rows.map((r) => ownCells(r, table.header.length)));
  else if (box === "file") $("#paste").value = "";
  S.boxText = box === "file" ? null : $("#paste").value; S.boxFromRows = box === "rows";
  S.table = table; S.source = source; S.mapping = mapping; S.outcomes = null; S.phase = "setup";
  invalidate("");
  renderRows(); renderMatch(); renderResults(); renderBoxNote(); renderCreateNote();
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
  $("#readNote").textContent = bits.filter(Boolean).map((b) => b.replace(/[.!?]+$/, "")).join(". ") + "."; // one full stop between the parts, never two
  $("#fileKindNote").hidden = !S.fileInfo;
  $("#fileKindNote").textContent = S.fileInfo ? resultsFileText(S.fileInfo, S.mode) : "";
  const head = el("tr", {}, el("th", { class: "num", scope: "col", text: "Row" }), t.header.map((h, i) => el("th", { scope: "col", title: h, text: h || `(column ${i + 1}, no name)` })));
  const body = previewRows(t).map((r) => el("tr", {}, el("td", { class: "num", text: rowName(r.no) }), r.cells.slice(0, t.header.length).map((c) => el("td", { title: c, text: c }))));
  $("#firstRows").replaceChildren(el("thead", {}, head), el("tbody", {}, body));
  $("#firstRowsBox").hidden = false;
}

/** Loading rows while the results of a run are shown replaces them: the new Ids of that run are asked about first (the page normally keeps the rows locked then). */
function leaveResults(what) {
  if (!S.outcomes || S.phase !== "saved") return true;
  if (!confirmKeepIds(what)) return false;
  forgetIds();
  return true;
}
const readFailed = (text) => showError($("#readError"), S.table ? `${text} The rows read before are still the ones in use below.` : text);
function readPasted() {
  const my = ++readSeq;
  showError($("#readError"), "");
  const text = $("#paste").value;
  if (!text.trim()) { showError($("#readError"), "There is nothing in the box. Paste the rows you copied in Excel (with their first row of column names)."); return; }
  const r = readTable(text, undefined, creating() ? "created" : "changed");
  if (my !== readSeq) return;
  if (!r.ok) { readFailed(r.error); return; }
  if (!leaveResults("Reading other rows")) return;
  if (S.table) inheritWas(S.table, r.table); // rows taken back earlier keep their number from the first file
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
  const r = readTable(d.text, undefined, creating() ? "created" : "changed");
  if (!r.ok) { readFailed(r.error); return; }
  if (!leaveResults("Loading another file")) { $("#file").value = ""; return; }
  loadTable(r.table, `Read from ${file.name} (${DELIMITER_NAMES[r.table.delimiter] || "comma"} separated, ${d.encoding})${d.note ? ". " + d.note : ""}`, { box: "file" });
}

// ---------- matching ----------
const optionTexts = () => S.fields.map((f) => ({ value: f.name, disabled: !f.changeable, text: f.changeable ? `${f.label} (${f.name})${f.required && creating() ? " - required" : ""}` : `${f.label} (${f.name}) - cannot be ${creating() ? "set" : "changed"}: ${f.why}` }));

function renderMatch() {
  const t = S.table, opts = optionTexts();
  const first = (i) => t.rows.find((r) => !r.empty && String(r.cells[i] ?? "").trim() !== "")?.cells[i] ?? "";
  $("#mapList").replaceChildren(...t.header.map((h, i) => {
    const sel = el("select", { id: `map-${i}` },
      el("option", { value: "", text: "Do not use" }), el("option", { value: "__id__", text: creating() ? "Holds record Ids (not used)" : "The record Id" }),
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
    if (i === m.idCol) text = creating() ? ID_COLUMN_CREATE_NOTE : "This column holds the record Id.";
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

function matchProblemsNow() { return [...mappingProblems(S.mapping, S.table.header, S.fieldsByName, S.choices.fixed, S.mode), ...checkFixed(S.choices.fixed, S.fieldsByName, { zone: S.choices.zone, refPrefixes: S.prefixes, mode: S.mode }).problems]; }

function useAllMatched() {
  const m = S.mapping, from = matchColumns(S.table.header, S.fields, S.idFieldLabel, S.mode);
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
  const c = checkFixed([x], S.fieldsByName, { zone: S.choices.zone, refPrefixes: S.prefixes, mode: S.mode });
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
  const may = S.summary ? mayPreview(S.summary, S.leftOut, creating() ? S.notices : null, S.acks) : { ok: false, why: "Check the rows first (step 4)." };
  const boxDiff = boxDiffers();
  const canPreview = !saving && !S.checking && may.ok && !S.previewing && !!S.checked && S.allowed && !boxDiff;
  $("#preview").disabled = !canPreview;
  renderOwner();
  $("#previewWhy").textContent = saving || S.previewing ? "" : !S.allowed ? "Changes are turned off in Settings (see the note at the top of the page)." : boxDiff ? "The text in the box in step 2 is not the rows used here. Press \"Read the pasted rows\" first." : may.ok ? "" : may.why;
}

/** Something the preview depends on changed (the rows, the matching, a choice). The check and the preview no longer fit: both are dropped. */
function invalidate(note) {
  S.rev++;
  S.checked = null; S.fixedDone = null; S.summary = null; S.leftOut = false; checkSeq++; S.checking = false;
  S.acks = { existing: false, repeats: false, results: false }; S.notices = null; S.existingFound = null; S.unchecked = []; // a new check asks again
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
  const stale = () => my !== checkSeq || rev !== S.rev;
  const rowCtx = (extra) => ({ mode: S.mode, fixed: S.fixedDone, fieldsByName: S.fieldsByName, mapping: S.mapping, choices: S.choices, keyPrefix: S.describe.keyPrefix, objectLabel: S.describe.label || S.object, existing: null, refPrefixes: S.prefixes, ...extra });
  let existing = null, refFound = null, idsFound = null;
  S.fixedDone = checkFixed(S.choices.fixed, S.fieldsByName, { zone: S.choices.zone, refPrefixes: S.prefixes, mode: S.mode });
  try {
    if (!creating()) {
      $("#checkProgress").textContent = `Looking for the records in your org: 0 of ${nf(rows.length)}`;
      existing = await readExisting(S.api, S.object, rows.map((r) => String(r.cells[S.mapping.idCol] ?? "").trim()), {
        progress: (done, total) => { if (my === checkSeq) $("#checkProgress").textContent = `Looking for the records in your org: ${nf(done)} of ${nf(total)}`; },
        isStale: stale,
      });
      if (!existing) return; // a newer check, or a change, came first: that one decides
    } else {
      // creating: first which of the Ids in any column that is not used (an Id column, this page's own results file, whatever it is called) are records that exist, then which of the records the rows point to exist. Reads only.
      const first = checkRows(S.table, rowCtx({}));
      const cells = [...new Set(first.flatMap((r) => (r.existingIds || []).map((x) => x.id)))];
      if (cells.length) {
        $("#checkProgress").textContent = `Looking for the records whose Ids are in your file: 0 of ${nf(cells.length)}`;
        idsFound = await readExisting(S.api, S.object, cells, { progress: (done, total) => { if (my === checkSeq) $("#checkProgress").textContent = `Looking for the records whose Ids are in your file: ${nf(done)} of ${nf(total)}`; }, isStale: stale });
        if (!idsFound) return;
      }
      const wanted = referencedIds(first, S.fieldsByName, S.prefixes);
      if (wanted.size) {
        $("#checkProgress").textContent = "Looking for the records the rows point to: 0";
        refFound = await readReferenced(S.api, wanted, { progress: (done, total) => { if (my === checkSeq) $("#checkProgress").textContent = `Looking for the records the rows point to: ${nf(done)} of ${nf(total)}`; }, isStale: stale });
        if (!refFound) return;
      }
    }
  } catch (e) {
    if (stale()) return;
    S.checking = false; $("#checkProgress").textContent = "";
    showError($("#checkError"), `The records could not be looked up, so nothing was checked: ${endSentence(e?.message || e)}${e?.status === 401 ? "" : " If you have been away a while, reload the Salesforce tab and try again."}`);
    gates(); settle(["#check", "#paste"]); return;
  }
  if (stale()) { return; } // a newer check, or a change, came first: that one decides
  S.checked = checkRows(S.table, rowCtx({ existing, refFound, refUnchecked: refFound?.unchecked }));
  S.summary = summarizeCheck(S.checked);
  S.notices = creating() ? createNotices(S.checked, S.table) : null;
  S.existingFound = creating() && idsFound ? S.notices.existing.filter((x) => x.ids.some((id) => idsFound.has(key15(id)))).length : null;
  S.unchecked = creating() ? uncheckedLookups(S.checked, S.fieldsByName, S.prefixes, refFound?.unchecked) : [];
  S.acks = { existing: false, repeats: false, results: false };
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
  { const unused = unusedColumnsLine(S.table?.header, S.mapping); $("#checkSummary").textContent = checkSentence(S.summary) + (unused ? " " + unused : ""); }
  const fl = S.fixedDone?.lines || [];
  $("#fixedLine").hidden = !fl.length;
  $("#fixedLine").textContent = fl.length ? `Set for every row: ${fl.map((l) => `${l.label} = ${clip(l.shown, 60)}`).join("; ")}.` : "";
  const notes = S.checked.flatMap((r) => r.notes.map((n) => `Row ${rowName(r.no)}, ${n}`));
  $("#converted").hidden = !notes.length;
  $("#convertedSummary").textContent = `${plural(notes.length, "note", "notes")} about how cells were read (values changed to what Salesforce stores, or cells that are not in the row)`;
  $("#convertedList").replaceChildren(...notes.slice(0, 20).map((n) => el("li", { text: n })), ...(notes.length > 20 ? [el("li", { text: `...and ${nf(notes.length - 20)} more.` })] : []));
  const nt = S.notices;
  $("#existingBox").hidden = !nt?.existing.length;
  if (nt?.existing.length) { $("#existingText").textContent = existingNoticeText(nt, S.describe.label || S.object, S.existingFound, rowName); $("#ackExisting").checked = S.acks.existing; }
  $("#repeatBox").hidden = !nt?.repeats.length;
  if (nt?.repeats.length) { $("#repeatText").textContent = repeatNoticeText(nt, rowName); $("#ackRepeats").checked = S.acks.repeats; }
  $("#resultsFileBox").hidden = !nt?.results;
  if (nt?.results) { $("#resultsFileText").textContent = resultsFileText(nt.results, "create"); $("#ackResultsFile").checked = S.acks.results; }
  $("#uncheckedBox").hidden = !S.unchecked.length;
  $("#uncheckedText").textContent = S.unchecked.length ? uncheckedLookupsText(S.unchecked) : "";
  const bad = S.checked.filter((r) => r.status === "problem");
  $("#problemsBox").hidden = !bad.length;
  if (!bad.length) return;
  const shown = bad.slice(0, S.problemsShown);
  $("#problems").replaceChildren(
    el("thead", {}, el("tr", {}, el("th", { class: "num", scope: "col", text: "Row" }), ...(creating() ? [] : [el("th", { scope: "col", text: "Record Id" })]), el("th", { scope: "col", text: "What is wrong" }))),
    el("tbody", {}, shown.map((r) => el("tr", {}, el("td", { class: "num", "data-label": "Row", text: rowName(r.no) }), ...(creating() ? [] : [el("td", { title: r.id, "data-label": "Record Id", text: r.id })]), el("td", { class: "wrap problem-why", "data-label": "What is wrong", text: problemText(r) })))));
  $("#problemsMore").hidden = bad.length <= shown.length;
  $("#problemsShowMore").textContent = `Show ${Math.min(PROBLEMS_PAGE, bad.length - shown.length)} more (${nf(bad.length - shown.length)} not shown)`;
  $("#leaveOutText").textContent = `Leave out the ${plural(bad.length, "row with a problem", "rows with problems")} and go on with the other ${nf(S.summary.ready)}. Left-out rows are not ${creating() ? "created" : "saved"}; they are listed as "Left out" in the results.`;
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
  $("#previewStatus").textContent = creating() ? "Making the preview..." : "Making the preview: reading the records again...";
  gates();
  const sent = rowsToSend(S.checked, S.mode);
  const dropped = () => { S.previewing = false; $("#previewStatus").textContent = "The rows, the matching or a choice changed while the preview was being made, so it was dropped. Nothing was saved. Preview again."; gates(); settle(["#preview", "#check", "#paste"]); };
  let plan;
  try { plan = creating() ? await planCreate(S.api, { object: S.object, records: sent.map((s) => s.values) }) : await planUpdate(S.api, { object: S.object, changes: sent.map((s) => ({ id: s.id, values: s.values })) }); }
  catch (e) {
    if (my !== prevSeq || rev !== S.rev) { if (my === prevSeq) dropped(); return; }
    S.previewing = false;
    $("#previewStatus").textContent = e instanceof WriteError ? e.plain : `The preview could not be made: ${endSentence(e?.message || e)} If you have been away a while, reload the Salesforce tab and try again.`;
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
  const count = sent.length <= PREVIEW_LIST ? nf(sent.length) : `first ${nf(PREVIEW_LIST)} of ${nf(sent.length)}`;
  $("#previewRowsSummary").textContent = creating() ? `Row in your file, new record, fields given a value (${count})` : `Row in your file, record, Id (${count})`;
  $("#previewRowsTable").replaceChildren(
    el("thead", {}, el("tr", {}, ["Row in your file", creating() ? "New record" : "Record", creating() ? "Fields given a value" : "Id"].map((h, i) => el("th", { scope: "col", class: i === 0 ? "num" : "", text: h })))),
    el("tbody", {}, shown.map((s, i) => el("tr", {}, el("td", { class: "num", "data-label": "Row in your file", text: rowName(s.no) }), el("td", { "data-label": creating() ? "New record" : "Record", text: plan.rows[i]?.name ?? "" }),
      creating() ? el("td", { "data-label": "Fields given a value", text: String(plan.rows[i]?.fields.length ?? 0) }) : el("td", { "data-label": "Id", text: s.id })))));
  $("#previewRowsMore").hidden = sent.length <= PREVIEW_LIST;
  $("#previewRowsMore").textContent = `${nf(sent.length - PREVIEW_LIST)} more rows are not listed here; they are in the preview above and in the results file.`;
  $("#previewRows").hidden = false;
}

function lock(on) { $("#lockable").disabled = on; for (const b of document.querySelectorAll("#demoHintList button")) b.disabled = on; gates(); }
function onPress() { S.phase = "saving"; $("#previewStatus").textContent = ""; lock(true); }
function onAbort() { S.phase = "setup"; lock(false); if (!S.allowed) closePreview("Changes to Salesforce were turned off in Settings just as you pressed Save, so nothing was sent. The preview was closed."); }
function done(result) {
  S.phase = "saved";
  S.outcomes = rowOutcomes(S.table, S.checked, S.preview.sent, S.preview.plan, result, S.leftOut, { mode: S.mode, object: S.object, nameField: nameFieldOf() });
  S.resultFilter = "all"; S.resultsShown = RESULTS_PAGE; S.resultsDownloaded = false;
  S.runNo++;
  if (creating() && createdNow().length) S.idsDownloaded = false; // new Ids that no file holds yet (the file of this run holds the earlier ones too)
  $("#takeUnknown").checked = false;
  S.leftBehind = S.outcomes.some((o) => NOT_SAVED.has(o.status));
  lock(true);
  $("#previewRows").hidden = true;
  renderResults();
  $("#stepResults").hidden = false;
  settle(["#resultsHead"], ["#changePanel"]);
}

// ---------- the results ----------
const toneOf = (s) => (s === "saved" || s === "created" ? "res-saved" : s === "unchanged" || s === "empty" ? "" : ["salesforce", "refused", "problem"].includes(s) ? "res-bad" : "res-other");
function renderResults() {
  const box = $("#stepResults");
  if (!S.outcomes) { box.hidden = true; return; }
  const counts = outcomeCounts(S.outcomes), set = takeBackSet(S.mode, $("#takeUnknown").checked), notSaved = S.outcomes.filter((o) => set.has(o.status)).length;
  const unknown = creating() ? counts.unknown || 0 : 0;
  $("#resultsSummary").textContent = `${plural(S.outcomes.length, "row", "rows")} in the file: ${Object.entries(counts).map(([k, n]) => `${nf(n)} ${OUTCOME_WORDS[k][0].toLowerCase()}${OUTCOME_WORDS[k].slice(1)}`).join(", ")}.`;
  const filter = $("#resultFilter");
  const keep = S.resultFilter;
  filter.replaceChildren(el("option", { value: "all", text: `All rows (${nf(S.outcomes.length)})` }), ...(S.outcomes.some((o) => NOT_SAVED.has(o.status)) ? [el("option", { value: "notsaved", text: `${creating() ? "Not created" : "Not saved"} (${nf(S.outcomes.filter((o) => NOT_SAVED.has(o.status)).length)})` })] : []),
    ...Object.entries(counts).map(([k, n]) => el("option", { value: k, text: `${OUTCOME_WORDS[k]} (${nf(n)})` })));
  filter.value = [...filter.options].some((o) => o.value === keep) ? keep : "all";
  S.resultFilter = filter.value;
  const list = S.outcomes.filter((o) => (S.resultFilter === "all" ? true : S.resultFilter === "notsaved" ? NOT_SAVED.has(o.status) : o.status === S.resultFilter));
  const shown = list.slice(0, S.resultsShown);
  $("#resultsTable").replaceChildren(
    el("thead", {}, el("tr", {}, ["Row", creating() ? "New record" : "Record Id", "Result", "Why", "Salesforce says"].map((h, i) => el("th", { scope: "col", class: i === 0 ? "num" : "", text: h })))),
    el("tbody", {}, shown.map((o) => el("tr", {}, el("td", { class: "num", "data-label": "Row", text: rowName(o.no) }), creating() ? newIdCell(o) : el("td", { title: o.id, "data-label": "Record Id", text: o.id }), el("td", { class: toneOf(o.status), "data-label": "Result", text: OUTCOME_WORDS[o.status] }), el("td", { class: "wrap", "data-label": "Why", text: creating() && o.status === "unknown" ? UNKNOWN_ROW_SHORT : o.reason }), el("td", { class: "wrap", "data-label": "Salesforce says", text: o.says })))));
  $("#resultsMore").hidden = list.length <= shown.length;
  $("#resultsShowMore").textContent = `Show ${Math.min(RESULTS_PAGE, list.length - shown.length)} more (${nf(list.length - shown.length)} not shown)`;
  $("#notSavedDownload").disabled = !notSaved;
  $("#takeBack").disabled = !notSaved;
  $("#unknownHelp").hidden = !unknown;
  $("#takeUnknownLabel").hidden = !unknown;
  if (unknown) {
    $("#unknownHelp").textContent = `${plural(unknown, "row has", "rows have")} the result "Unknown": the answer from Salesforce did not arrive, so ${unknown === 1 ? "that record" : "those records"} may or may not have been created. ${unknownCreateText(S.object, nameFieldOf())}`;
    $("#takeUnknownText").textContent = `Also take back the ${plural(unknown, "row", "rows")} with the result "Unknown". Careful: ${unknown === 1 ? "it may" : "they may"} exist already, and creating ${unknown === 1 ? "it" : "them"} again may create ${unknown === 1 ? "it" : "them"} twice. Without this, they are not in the download and not taken back.`;
  }
  $("#resultsNote").textContent = `The first download holds every row with its result${creating() ? ", the new Id of every record that was created (so a mistake can be undone by hand)," : ""} then your columns. The second holds only the rows that were not ${creating() ? "created" : "saved"}, with your columns exactly as they came, ready to correct${creating() ? " and read again here in \"Create new records\" (rows with the result Unknown are only in it if you tick the box above)" : ""}. Rows that already had the right values are not in it. A cell that starts with = + - or @ gets a ' in front in both files, so a spreadsheet does not run it as a formula; when you load the file again, this page takes that ' away by itself and says how many it took away.${creating() && (counts.created || 0) ? " Do not create from this results file again, also not from a copy with its first columns or the Ids taken out, because the page could then not know that the records exist already; the file for another try is the second download." : ""} Downloading first matters: "Correct the rows" below replaces this list${creating() ? ", and starting over, leaving this page, or changing the way of working or the kind of record loses the new Ids of the records created (this page warns you first). While you correct the rows the page keeps those Ids, and the next results file holds them too" : ""}.`;
  box.hidden = false;
}

/** A cell of the results for a created record: its new Id, as a link that opens it when this page knows the org's address. */
function newIdCell(o) {
  const href = o.newId ? recordHref(o.newId) : "";
  return el("td", { title: o.newId, "data-label": "New record" }, href ? el("a", { href, target: "_blank", rel: "noopener noreferrer", text: o.newId, "aria-label": `Open the new record ${o.newId} in Salesforce (opens a new tab)` }) : o.newId);
}
/** Creating: rows whose answer was lost are left out of the take-back and the download unless the box says otherwise. */
const unknownLeftOut = () => creating() && !!S.outcomes?.some((o) => o.status === "unknown") && !$("#takeUnknown").checked;

function takeBack() {
  if (!S.outcomes) return;
  const t = tableFromNotSaved(S.table, S.outcomes, takeBackSet(S.mode, $("#takeUnknown").checked));
  if (!t.rows.length) return;
  const unknownBehind = unknownLeftOut() && !S.resultsDownloaded;
  // the records this run created are kept (their new Ids), so the results file of the next run, and the button at the top, still hold them: correcting the rows loses nothing
  S.earlier = [...S.earlier, ...createdNow().map((o) => ({ label: `Run ${S.runNo}, row ${rowName(o.no)}`, newId: o.newId, object: S.object }))];
  S.phase = "setup"; S.outcomes = null; S.leftBehind = false;
  lock(false);
  renderIdsBox();
  loadTable(t, `The ${nf(t.dataRows)} rows that were not ${creating() ? "created" : "saved"}, taken back from the last ${creating() ? "run" : "save"} (numbered again from 2; the numbers in the first file are in brackets)`, { keep: true, box: "rows" });
  if (unknownBehind) S.leftBehind = true; // the rows with an unknown result are only in the results file
  $("#stepMatch").scrollIntoView?.({ block: "start" });
  settle(["#map-0", "#check"]);
}

function startOver() {
  if (!confirmKeepIds("Starting over")) return;
  if (S.leftBehind && !confirm("Rows that were not saved have not been downloaded or taken back. Starting over loses them. Start over anyway?")) return;
  forgetIds();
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
    renderObjectList();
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
  S.linkHost = DEMO ? DEMO_ORG.host : HOST && isSalesforceHost(HOST) ? HOST : "";
  currentUserId(S.api).then((u) => { S.userName = typeof u.chatter?.name === "string" ? u.chatter.name : ""; renderOwner(); }).catch(() => { /* the note then says "the person signed in here" */ });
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
    if (creating()) switchMode("update"); // rows from the query page are for updating only
    if (!(await useObject(r.object))) return;
    const t = tableFromRows(r.header, r.rows);
    if (!t.ok) { showError($("#readError"), t.error); return; }
    loadTable(t.table, `Taken over from the query page (${nf(r.rows.length)} rows)`, { box: "rows", idOnly: true });
  } else if (key !== null) objNote("The address has a key for taking over rows that is not valid, so no rows were taken over. Go back to the query page and press the button again.", "bad");
}

async function useDemo(kind) {
  if (S.phase !== "setup") return; // never while a save runs, or the results wait to be downloaded
  onModeChange(demoMode(kind)); // asks first when rows are loaded
  if (S.mode !== demoMode(kind)) return;
  if (!(await useObject(demoObject(kind)))) return;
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
$("#resultsDownload").addEventListener("click", () => { if (S.outcomes) download(`import-results-${S.object}-${stamp()}.csv`, resultsCsv(S.table, S.outcomes, S.fixedDone?.lines || [], { mode: S.mode, earlier: S.earlier })); S.leftBehind = false; S.resultsDownloaded = true; S.idsDownloaded = true; });
$("#idsDownload").addEventListener("click", () => { download(`new-record-ids-${S.object}-${stamp()}.csv`, resultsCsv(null, [], [], { mode: "create", earlier: S.earlier })); S.idsDownloaded = true; renderIdsBox(); });
$("#notSavedDownload").addEventListener("click", () => { if (S.outcomes) download(`${creating() ? "not-created" : "not-saved"}-${S.object}-${stamp()}.csv`, notSavedCsv(S.table, S.outcomes, takeBackSet(S.mode, $("#takeUnknown").checked))); S.leftBehind = false; if (unknownLeftOut() && !S.resultsDownloaded) S.leftBehind = true; });
$("#takeUnknown").addEventListener("change", () => { renderResults(); });
for (const r of document.querySelectorAll('input[name="mode"]')) r.addEventListener("change", () => onModeChange(document.querySelector('input[name="mode"]:checked').value));
$("#ackExisting").addEventListener("change", () => { S.acks.existing = $("#ackExisting").checked; closePreview("You changed your answer about the rows that look like records that exist after the preview, so the preview was closed. Nothing was created. Preview again."); gates(); });
$("#ackRepeats").addEventListener("change", () => { S.acks.repeats = $("#ackRepeats").checked; closePreview("You changed your answer about the equal rows after the preview, so the preview was closed. Nothing was created. Preview again."); gates(); });
$("#ackResultsFile").addEventListener("change", () => { S.acks.results = $("#ackResultsFile").checked; closePreview("You changed your answer about the results file after the preview, so the preview was closed. Nothing was created. Preview again."); gates(); });
$("#takeBack").addEventListener("click", takeBack);
$("#startOver").addEventListener("click", startOver);
addEventListener("beforeunload", (e) => { if ((S.table && (S.phase !== "saved" || S.leftBehind)) || idsAtRisk()) { e.preventDefault(); e.returnValue = ""; } });
watchAllowChanges(async () => {
  const was = S.allowed;
  await readSwitch();
  if (was && !S.allowed) closePreview("Changes to Salesforce were turned off in Settings, so the preview was closed. Nothing was saved.");
});

readSwitch();
modeTexts();
start().catch((e) => { $("#org").textContent = "Something went wrong while starting."; objNote(String(e?.message || e), "bad"); });
startLiveReload();

{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS.import, version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
