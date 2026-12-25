// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, isSalesforceHost } from "../../shared/sfconn.js";
import { showOrg, showDemoOrg } from "../../shared/org-line.js";
import { readOrg } from "../../shared/sfread.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import { setDisabledReason } from "../../shared/button-reason.js";
import { parseInput } from "../../shared/field-edit-logic.js";
import { canChangeObject, blockedByName } from "../../shared/org-write.js";
import { readParent, readLists, readListInfo, readDescribes, readRows, readCount, readNames, PlainError } from "./related-edit-read.js";
import { DEMO_HINTS, IDS, makeDemoFetch } from "./related-edit-demo.js";
import { createEditor } from "./related-edit-edit.js";
import { createCopier } from "./related-edit-copy.js";
import { classifyLists, buildColumns, addableColumns, capRows, referenceIds, errorWords, UNSUPPORTED_WHY, NO_FIELD_WHY, safeName, sharedLabels, showsNameColumn } from "./related-edit-logic.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const LOCALE = typeof navigator !== "undefined" ? navigator.language : undefined;
const NO_ORG = "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab.";
const HINT_FILLED = "Filled in from the page you came from. Paste another to look at a different record.";
const HINT_EMPTY = "No record yet. Open one in Salesforce and use the menu again, or paste a link or Id below.";

const $ = (sel, root = document) => root.querySelector(sel);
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

let manifestVersion = "";
try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }

// Kept in memory for this page only. `token` changes with every read of a list, so the editor can tell a newer read from the one it started with.
const state = { api: null, parent: null, lists: { editable: [], blocked: [] }, entry: null, info: null, describe: null, columns: [], extra: [], rows: [], byId: new Map(), names: new Map(), token: {}, object: "", parentField: "", readAt: null, query: "", capped: null };
let seq = 0; // the newest read wins: an older one that is still reading is dropped, whenever it answers
const editor = createEditor({
  el, $, getState: () => state, locale: LOCALE,
  rerender: async () => { if (state.describe) { await editor.prepare(listKey(), state.describe); if (state.describe) render(); } },
  reload: () => openList(state.entry, { keepExtra: true, keepResults: true }), // after a save: read the list again, keeping what is on screen when that fails
  onPending: () => copier.refresh(), // the copy box counts waiting changes, so it is drawn again with them
});
const copier = createCopier({ el, $, getState: () => state, editor, redraw: () => render(), locale: LOCALE });
const listKey = () => `${state.parent?.id}|${state.entry?.id}`;

function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}
const setProgress = (t) => { $("#progress").textContent = t || ""; };
const problem = (e) => (e instanceof PlainError ? { message: e.plain, raw: e.raw } : errorWords(e));

// ---------- the record and its lists ----------
function drawLists() {
  const { editable, blocked } = state.lists, pick = $("#listPick");
  $("#panelLists").hidden = !state.parent;
  $("#listsHead").textContent = `Which list of ${state.parent?.name ? `"${state.parent.name}"` : "this record"}?`;
  pick.replaceChildren(...editable.map((l) => el("option", { value: l.id, text: l.entityLabel && l.entityLabel !== l.label ? `${l.label} (${l.entityLabel})` : l.label })));
  pick.disabled = !editable.length;
  setDisabledReason($("#openList"), editable.length ? "" : "None of the lists of this record can be edited here.");
  $("#blockedBox").hidden = !blocked.length;
  $("#blockedSummary").textContent = `${blocked.length} list${blocked.length === 1 ? "" : "s"} that cannot be edited here`;
  $("#blockedList").replaceChildren(...blocked.map((l) => el("li", {}, el("strong", { text: l.label }), el("span", { class: "why", text: ` — ${l.why}` }))));
}

/** Read the record and its lists. `wantList`: a list Id to open at once (a demo hint, or &list= in the address). */
async function loadParent(text, wantList = "") {
  const p = parseInput(text);
  showError("");
  // seq++ drops a read still running, so that read will not free the button: do it here
  if (p.error) { seq++; $("#show").disabled = false; state.parent = null; state.describe = null; $("#panelLists").hidden = true; $("#results").hidden = true; setProgress(""); showError(p.error); return false; }
  $("#recordInput").value = p.id;
  const my = ++seq;
  setProgress("Reading the record and its lists…");
  $("#show").disabled = true;
  try {
    const parent = await readParent(state.api, p.id);
    if (my !== seq) return false;
    const raw = await readLists(state.api, parent.object.name, parent.recordTypeId);
    if (my !== seq) return false;
    const describes = await readDescribes(state.api, raw.map((l) => l.objectApiName).filter((n) => typeof n === "string" && safeName(n) && blockedByName(n) === null));
    if (my !== seq) return false;
    state.parent = parent;
    state.lists = classifyLists(raw, (o) => canChangeObject(o, describes.get(o)));
    state.entry = null; state.describe = null; state.rows = []; state.token = {};
    copier.reset(); // another record: its rows start unticked
    $("#results").hidden = true;
    drawLists();
    const want = state.lists.editable.find((l) => l.id === wantList) || state.lists.blocked.find((l) => l.id === wantList);
    if (want?.ok) { $("#listPick").value = want.id; return openList(want); }
    if (want) showError(`"${want.label}" cannot be edited here: ${want.why}`);
    return true;
  } catch (e) {
    if (my !== seq) return false;
    state.parent = null; $("#panelLists").hidden = true; $("#results").hidden = true;
    const w = problem(e); showError(w.message, w.raw);
    return false;
  } finally { if (my === seq) { setProgress(""); $("#show").disabled = false; } }
}

// ---------- one list ----------
/** Read one list and draw it. Resolves to true when it was read and drawn. `keepResults`: after a save, what is on screen stays when this fails. */
async function openList(entry, { keepExtra = false, keepResults = false, extra = null } = {}) {
  if (!entry || !state.parent) return false;
  const my = ++seq;
  $("#show").disabled = false; // a loadParent this takes over (also the one that opens a list straight away) will not free the button itself
  showError("");
  const extraNames = extra || (keepExtra && state.entry?.id === entry.id ? state.extra : []);
  if (!keepResults) { $("#results").hidden = true; state.describe = null; }
  setProgress("Reading the list…");
  $("#refresh").disabled = true; $("#openList").disabled = true;
  try {
    const { api, parent } = state;
    const got = await readListInfo(api, parent.object.name, entry.id, parent.recordTypeId);
    if (my !== seq) return false;
    if (got.unsupported) {
      state.lists = { editable: state.lists.editable.filter((l) => l !== entry), blocked: [...state.lists.blocked, { ...entry, ok: false, why: UNSUPPORTED_WHY }] };
      drawLists(); showError(`"${entry.label}" cannot be edited here: ${UNSUPPORTED_WHY}`);
      return false;
    }
    const describe = await api.describe(entry.object);
    if (my !== seq) return false;
    const parentField = safeName(got.info.fieldApiName) ? got.info.fieldApiName : entry.parentField;
    if (!describe.fields.some((f) => f.name === parentField)) { showError(`"${entry.label}" cannot be edited here: ${NO_FIELD_WHY}`); return false; }
    const columns = buildColumns(got.info, describe.fields, { extra: extraNames, parentField });
    const hasRecordType = describe.fields.some((f) => f.name === "RecordTypeId");
    const args = { object: entry.object, columns, parentField, parentId: parent.id, orderedBy: got.info.orderedByInfo, hasRecordType };
    const { records, query } = await readRows(api, args);
    if (my !== seq) return false;
    const total = records.length > 200 ? await readCount(api, args) : null;
    const cap = capRows(records, total);
    const names = await readNames(api, referenceIds(cap.rows, columns));
    if (my !== seq) return false;
    Object.assign(state, { entry, info: got.info, describe, columns, extra: extraNames, rows: cap.rows, byId: new Map(cap.rows.map((r) => [r.Id, r])), names, token: {}, object: entry.object, parentField, readAt: new Date(), query, capped: cap });
    await editor.prepare(listKey(), describe);
    if (my !== seq) return false;
    render();
    return true;
  } catch (e) {
    if (my !== seq) return false;
    const w = problem(e); showError(w.message, w.raw);
    return false;
  } finally { if (my === seq) { setProgress(""); $("#refresh").disabled = false; $("#openList").disabled = false; } }
}

function render() {
  const { entry, columns, rows, capped } = state;
  $("#listHead").textContent = `${entry.label} of ${state.parent.name}`;
  $("#countText").textContent = capped.text;
  $("#capNote").hidden = !capped.more;
  $("#capNote").textContent = capped.more;
  $("#readAt").textContent = `Read at ${state.readAt.toLocaleTimeString(LOCALE)}.`;
  $("#gridCaption").textContent = `${entry.label} of ${state.parent.name}: ${capped.text}`;
  // With the name column shown there is no visible "Record" column: the name column is the first one, and a hidden row header keeps a label for screen readers.
  const nameFirst = showsNameColumn(columns, state.describe.fields), dup = sharedLabels(columns);
  $("#grid").classList.toggle("name-first", nameFirst);
  const tickAll = copier.tickHead(); // only while changes can be made
  $("#grid").classList.toggle("ticks", !!tickAll);
  const recHead = el("th", { scope: "col", class: nameFirst ? "sr" : "rec", text: "Record" });
  const colHeads = columns.map((c, i) => el("th", { scope: "col", class: i ? "" : "c0", title: c.key }, c.label,
    dup.has(c.label) ? el("span", { class: "sub", text: c.key }) : null, // the API name is under the label only when two columns share a label; otherwise it is the hover text
    c.added ? el("button", { type: "button", class: "mini rm", text: "Remove", "aria-label": `Remove column ${c.label}`, onclick: () => removeColumn(c) }) : null));
  $("#gridHead").replaceChildren(...(tickAll ? [tickAll] : []), recHead, ...colHeads);
  stickyHeads = [tickAll, nameFirst ? colHeads[0] : recHead].filter(Boolean); // the header cells that stay at the left: the tick column and the name column
  editor.resetCells();
  const body = rows.map((r) => {
    const tr = el("tr", {}), th = el("th", { scope: "row" });
    if (tickAll) tr.append(copier.tickCell(r));
    tr.append(th);
    editor.rowHead(th, r);
    columns.forEach((c, i) => { const td = el("td", { class: i ? "" : "c0", "data-col": c.key }); tr.append(td); editor.cell(td, r, c); });
    return tr;
  });
  $("#gridBody").replaceChildren(...body);
  $("#noRows").hidden = rows.length > 0;
  const add = addableColumns(state.describe.fields, columns);
  $("#addCol").replaceChildren(el("option", { value: "", text: "Choose a column…" }), ...add.map((f) => el("option", { value: f.name, text: `${f.label} (${f.name})` })));
  setDisabledReason($("#addColBtn"), "Choose a column first.");
  $("#tech").textContent = `List: ${entry.id}\nRows read with: ${state.query}`;
  $("#notesPanel").hidden = false;
  $("#results").hidden = false;
  editor.afterRender();
  copier.draw();
  measureSticky();
  watchSticky();
}

// The tick column and the name column stay at the left, and the header row at the top, while the table scrolls. A cell reached with Tab
// must not stop under them, so the table keeps their sizes as the space its scrolling leaves free (scroll-padding in the CSS).
// The padding alone is not enough: on focus Chrome does not scroll a control that is already partly visible, so Tab also scrolls it into view (below).
// They are measured, not fixed: the name column is 160 to 260px, and the tick column is there only while changes can be made.
let stickyHeads = [];
function measureSticky() {
  const wrap = $("#tableWrap");
  if (!wrap?.style) return;
  wrap.style.setProperty("--stick-w", `${stickyHeads.reduce((sum, th) => sum + (th.offsetWidth || 0), 0)}px`);
  wrap.style.setProperty("--thead-h", `${$("#gridHead")?.offsetHeight || 0}px`);
}
// The sizes change with the window and with what is in the cells: measure again when the table or one of those cells changes size.
const stickyWatch = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measureSticky) : null;
function watchSticky() {
  if (!stickyWatch) return;
  stickyWatch.disconnect();
  for (const n of [$("#grid"), ...stickyHeads]) if (n) stickyWatch.observe(n);
}

// Only for Tab: scrolling on a mouse press would move the cell between mousedown and mouseup, and the click would be lost.
let byTab = false;
document.addEventListener?.("keydown", (e) => { byTab = e.key === "Tab"; }, true);
document.addEventListener?.("pointerdown", () => { byTab = false; }, true);
$("#tableWrap")?.addEventListener("focusin", (e) => {
  if (byTab && e.target !== e.currentTarget) e.target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
});

/** Takes an added column out of the table (no new read). A column with waiting changes is not removed: the person is told to undo or save them first. */
function removeColumn(c) {
  if (!state.entry || !state.columns.includes(c)) return;
  if (editor.pendingInColumn(c.key)) { editor.tell(`The column ${c.label} has changes waiting, so it was not removed. Undo them or save them first, then remove the column.`); return; }
  editor.closeEditor();
  state.columns = state.columns.filter((x) => x !== c);
  state.extra = state.extra.filter((n) => n !== c.key);
  render();
  $("#addCol").focus();
}

// ---------- events ----------
const askThen = (go) => editor.guard(go);
$("#show").addEventListener("click", () => askThen(() => loadParent($("#recordInput").value)));
$("#recordInput").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); askThen(() => loadParent($("#recordInput").value)); } });
$("#openList").addEventListener("click", () => { const l = state.lists.editable.find((x) => x.id === $("#listPick").value); if (l) askThen(() => openList(l)); });
$("#refresh").addEventListener("click", () => { if (state.entry) askThen(() => openList(state.entry, { keepExtra: true })); });
$("#addCol").addEventListener("change", () => setDisabledReason($("#addColBtn"), $("#addCol").value ? "" : "Choose a column first."));
$("#addColBtn").addEventListener("click", () => { const n = $("#addCol").value; if (n && state.entry) askThen(() => openList(state.entry, { extra: [...state.extra, n] })); });

// ---------- connecting ----------
async function connect() {
  if (DEMO) {
    // base: the dev server's own address, the only address outside the extension that a change may be sent to (the made-up org answers it in memory)
    state.api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", base: `${location.origin}/sf`, fetchImpl: makeDemoFetch() });
    showDemoOrg($("#org"));
    $("#demoHints").hidden = false;
    $("#demoTrySummary").textContent = `Things to try in this demo (${DEMO_HINTS.length})`;
    $("#demoHintList").replaceChildren(...DEMO_HINTS.map(([id, list, text]) => el("li", {}, el("button", { class: "mini", type: "button", text: "Show", onclick: () => askThen(() => loadParent(id, list)) }), el("span", { text }))));
    return true;
  }
  try {
    let session;
    if (DEV) session = { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf` };
    else if (HOST && typeof chrome !== "undefined" && chrome.cookies) {
      $("#org").textContent = `Connecting to ${HOST}…`;
      if (!isSalesforceHost(HOST)) throw new Error("This is not a Salesforce address.");
      session = await findSession(HOST, chrome.cookies);
    } else {
      $("#org").textContent = NO_ORG;
      document.querySelectorAll(".org-only").forEach((n) => (n.hidden = true));
      showError(NO_ORG);
      return false;
    }
    state.api = new SfApi(session);
    const org = await readOrg(state.api, DEV ? "local dev server" : session.apiHost);
    document.title = `Edit a related list – ${showOrg($("#org"), { org, host: DEV ? "" : session.apiHost, dev: DEV }).name}`;
    return true;
  } catch (e) {
    state.api = null;
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    document.querySelectorAll(".org-only").forEach((n) => (n.hidden = true));
    const w = e?.status || /failed to fetch/i.test(e?.message || "") ? errorWords(e) : { message: e?.message || "Could not connect.", raw: "" };
    showError(w.message, w.raw);
    return false;
  }
}

async function start() {
  await editor.init(); // reads the switch before the first list is drawn
  if (!(await connect())) return;
  const given = params.get("record") || (DEMO ? IDS.account : "");
  if (given) loadParent(given, params.get("list") || ""); else $("#recordInput").focus();
  if (!DEMO) { $("#boxHint").textContent = given ? HINT_FILLED : HINT_EMPTY; $("#boxHint").hidden = false; }
}
start().catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// The sticky header takes more lines in a narrow window: the CSS needs its height to scroll things below it.
const header = $("header.top");
if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => document.documentElement.style.setProperty("--head-h", `${header.offsetHeight}px`)).observe(header);

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS.relatededit, version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
