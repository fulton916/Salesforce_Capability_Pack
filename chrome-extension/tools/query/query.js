// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, isSalesforceHost } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { showOrg, showDemoOrg, orgKind } from "../../shared/org-line.js";
import { toCsv } from "../../shared/csv.js";
import { afterPress } from "../../shared/combo.js";
import { contextFromParams } from "../../shared/urlcontext.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import {
  PAUSE_AT, MAX_ROWS, starterQuery, checkQuery, newResult, addRecords, addCountAnswer, columnsOf, cellText, recordLink, sortIndices, nextSort,
  filterIndices, columnWidths, progressText, statusLine, suggestionContext, filterSuggestions, fieldSuggestions, applySuggestion, nearMatches,
  explainError, didYouMean, fixName, exportRows, toTsv, rememberQuery, historyLabel, shortRead, suggestionIsTyped,
  rowsText, isIncomplete, csvFileName, incompleteNote, historyRowsText, versionNote, handoverFacts, handoverRows,
} from "./query-logic.js";
import { handoverCheck, makePayload, startHandover } from "../../shared/records-handover.js";
import { createReader, readObjects, readObjectFields, followPath, resolveChain } from "./query-read.js";
import { demoApi, DEMO_ORG, DEMO_HINTS } from "./query-demo.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const ROW_H = 32; // every row is this tall, so only the rows on screen need drawing
const OVERSCAN = 8;
const REFRESH_MS = 400; // while rows arrive, redraw at most this often
const SUGGEST_MS = 60;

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

const nf = (n) => Number(n).toLocaleString("en-US");

// Kept in memory for this page only.
const state = {
  api: null, orgName: "", linkHost: "",
  res: null, reader: null, control: null, run: 0, running: false, status: "complete", sql: "", text: "", tooling: false,
  sort: null, filter: "", version: "", versionFailed: false, short: null, filterCache: new Map(), view: [], cols: [], widths: [], dirty: false, drawTimer: 0,
  history: [], sug: { items: [], active: -1, ctx: null, cursor: 0, seq: 0, timer: 0 },
};

// ---------- messages ----------

function showError(parts) {
  const box = $("#error");
  box.hidden = !parts;
  box.replaceChildren();
  if (parts) box.append(...parts);
}

function rawDetails(raw) {
  return raw ? el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })) : null;
}

function showRefusal(chk, text) {
  const kids = [el("div", { text: chk.reason })];
  if (chk.row && chk.col) {
    const lines = text.split("\n");
    const line = (lines[chk.row - 1] || "").replace(/\r$/, "").replace(/\t/g, " ");
    kids.push(el("pre", { class: "mark", text: `Row ${chk.row}, column ${chk.col}\n${line}\n${" ".repeat(chk.col - 1)}^` }));
  }
  kids.push(el("div", { class: "hint", text: "Nothing was sent to Salesforce." }));
  showError(kids);
}

async function showQueryError(err) {
  const p = explainError(err, state.sql);
  const kids = [el("div", { text: p.message })];
  if (p.mark) kids.push(el("pre", { class: "mark", text: `Row ${p.mark.row}, column ${p.mark.col}\n${p.mark.line}\n${p.mark.caret}` }));
  const mean = el("div", { class: "mean", hidden: true });
  kids.push(mean, rawDetails(p.raw));
  showError(kids);
  if (!p.near) return;
  try {
    let names = [];
    if (p.near.kind === "field") {
      const d = await readObjectFields(state.api, p.near.entity, state.tooling);
      names = d.fields.flatMap((f) => [f.name, f.relationshipName].filter(Boolean));
    } else {
      names = (await readObjects(state.api, state.tooling)).map((o) => o.name);
    }
    const near = nearMatches(p.near.name, names);
    if (!near.length) return;
    mean.hidden = false;
    mean.append(didYouMean(near));
    const fixed = fixName($("#q").value, p.pos, p.near.name, near[0]);
    if (fixed) {
      mean.append(el("button", { type: "button", text: `Use ${near[0]}`, onclick: () => { const q = $("#q"); q.value = fixed.text; q.focus(); q.setSelectionRange(fixed.cursor, fixed.cursor); showError(null); } }));
    }
  } catch { /* no close names to offer: the message above still stands */ }
}

// ---------- running a query ----------

const modeNow = () => $('input[name="mode"]:checked').value === "tooling";

function setBusy(on) {
  state.running = on;
  $("#stop").hidden = !on;
  $("#stop").disabled = false;
  $("#run").disabled = on;
  $("#readMore").disabled = on;
}

function resetView() {
  state.sort = null;
  state.filterCache = new Map();
  state.view = [];
  state.cols = [];
  state.dirty = true;
  closeChild();
  $("#scroller").scrollTop = 0;
  $("#scroller").scrollLeft = 0;
}

/** Forget the "Downloaded..." / "Copied..." message and the copy-it-yourself box (they belong to rows that may be gone). */
function clearExportMessages() {
  $("#copied").textContent = "";
  $("#copyFallback").hidden = true;
  $("#copyText").value = "";
}

/** The filter box and the filter in use go back to empty. */
function clearFilter() {
  clearTimeout(filterTimer);
  $("#filter").value = "";
  state.filter = "";
}

async function run() {
  if (!state.api) return;
  const text = $("#q").value;
  closeSuggestions();
  const chk = checkQuery(text);
  if (!chk.ok) { showRefusal(chk, text); return; } // nothing is sent
  showError(null);
  clearExportMessages();
  clearFilter();
  if (state.control) state.control.cancel = true; // an older read still running is dropped: its pages never mix in
  const control = { stop: false, cancel: false };
  state.control = control;
  const token = ++state.run;
  state.tooling = modeNow();
  state.sql = chk.soql;
  state.text = text;
  state.res = newResult(chk.soql);
  state.reader = createReader(state.api, chk.soql, { tooling: state.tooling });
  state.status = "complete";
  state.short = null;
  state.version = "";
  $("#progress").textContent = "";
  $("#childTitle").textContent = "";
  $("#childNote").textContent = "";
  resetView();
  $("#results").hidden = false;
  $("#moreRow").hidden = true;
  renderStatus();
  await readStep(token, control);
}

async function readStep(token, control) {
  const res = state.res;
  setBusy(true);
  clearExportMessages();
  renderStatus();
  $("#progress").textContent = "Sending the query...";
  const out = await state.reader.readMore({
    control, max: PAUSE_AT,
    onPage(records, read, total) {
      if (token !== state.run) return;
      noteVersion();
      addRecords(res, records);
      res.total = total;
      $("#progress").textContent = progressText(read, total);
      scheduleDraw();
    },
  });
  if (token !== state.run || out.status === "cancelled") return;
  setBusy(false);
  $("#progress").textContent = "";
  noteVersion();
  res.total = out.total;
  state.status = out.status;
  if (out.status === "complete" && !res.rows.length && res.items.length === 1 && res.items[0].kind === "count" && Number.isFinite(out.total)) addCountAnswer(res, out.total);
  if (out.status === "failed") {
    if (!res.rows.length) $("#results").hidden = true;
    clearExportMessages();
    if (res.rows.length) remember(); // what was read before the failure is still a partial answer
    await showQueryError(out.error);
  } else {
    showError(null);
    remember();
  }
  state.dirty = true;
  draw(true);
  renderStatus();
}

function noteVersion() {
  state.version = state.api.apiVersion;
  state.versionFailed = state.api.versionListFailed === true;
}

/** The shortfall of the result now in memory (or null). */
function shortNow() {
  const res = state.res;
  return res && !res.countOnly ? shortRead({ read: res.rows.length, total: res.total, status: state.status, soql: state.sql, items: res.items }) : null;
}

const incompleteNow = () => !!state.res && isIncomplete(state.status, shortNow());

function remember() {
  state.history = rememberQuery(state.history, { soql: state.text, tooling: state.tooling, rows: state.res.rows.length, incomplete: incompleteNow() });
  renderHistory();
}

function renderStatus() {
  const res = state.res;
  const more = state.reader && state.reader.hasMore;
  const filtered = !!state.filter.trim();
  const note = $("#countNote");
  const short = res && !state.running ? shortNow() : null;
  state.short = short;
  if (res && res.countOnly) {
    $("#statusLine").textContent = `Salesforce counted ${nf(res.total ?? res.rows[0]["COUNT()"])} rows.`;
  } else if (state.running) {
    $("#statusLine").textContent = `Reading... ${nf(res.rows.length)}${Number.isFinite(res.total) ? ` of ${nf(res.total)}` : ""} rows so far.`;
  } else if (res && state.status === "failed" && !res.rows.length) {
    $("#statusLine").textContent = ""; // nothing was read: the error above says it all
  } else if (res) {
    const line = statusLine({ read: res.rows.length, total: res.total, status: state.status, shownRows: state.view.length, filtered });
    $("#statusLine").textContent = short ? line.replace(/^[^.]*\.\s?/, `${short.line} `).trim() : line;
  }
  const warn = $("#shortWarn");
  warn.hidden = !short;
  warn.textContent = short ? `Warning: ${short.warning}` : "";
  note.hidden = true;
  const vn = $("#versionNote");
  vn.hidden = !state.version;
  if (state.version) { const v = versionNote(state.version, state.versionFailed); vn.textContent = v.text; vn.classList.toggle("warn-text", v.warn); }
  const btn = $("#readMore");
  const canMore = !state.running && more && (state.status === "paused" || state.status === "stopped");
  $("#moreRow").hidden = !canMore;
  if (canMore) {
    const left = Number.isFinite(res.total) ? res.total - res.rows.length : null;
    btn.textContent = `Read more${left > 0 ? ` (next ${nf(Math.min(PAUSE_AT, left))} of ${nf(left)} left)` : ""}`;
  }
  if (state.status === "ceiling" && !state.running) { note.hidden = false; note.textContent = `This page holds at most ${nf(MAX_ROWS)} rows. To see more, narrow the query with WHERE, or split it with LIMIT and OFFSET.`; }
  const n = state.view.length;
  $("#csv").textContent = `Download CSV (${rowsText(n)}${res && !state.running && isIncomplete(state.status, short) ? ", not all" : ""})`;
  const nothingToExport = !res || !res.rows.length || n === 0; // never a header-only file, never the rows of an older query
  $("#csv").disabled = nothingToExport;
  $("#copyExcel").disabled = nothingToExport;
  renderHandover();
  $("#exportNote").textContent = `Download and Copy use the rows shown now (after the filter and sort) and every column. ${res && res.rows.some((r) => Object.values(r).some((v) => v && v.child)) || (res && columnsOf(res).some((c) => c.kind === "child")) ? "A child list becomes one cell: one line per child record, written Field=value; Field=value, and a last line when the list was cut off. " : ""}Ids stay as text; a text value that starts with = + - or @ gets a ' in front so Excel does not run it.`;
}

// ---------- the table (only the rows on screen are drawn) ----------

function scheduleDraw() {
  state.dirty = true;
  if (state.drawTimer) return;
  state.drawTimer = setTimeout(() => { state.drawTimer = 0; draw(true); renderStatus(); }, REFRESH_MS);
}

function recompute() {
  const res = state.res;
  state.cols = columnsOf(res);
  state.widths = columnWidths(res, state.cols);
  let view = filterIndices(res, state.cols, state.filter, state.filterCache);
  if (state.sort) view = sortIndices(res, view, state.sort.key, state.sort.dir);
  state.view = view;
}

function renderHead() {
  const cols = state.cols;
  $("#cols").replaceChildren(el("col", { style: "width:64px" }), ...cols.map((c, i) => el("col", { style: `width:${Math.round(state.widths[i] * 8 + 28)}px` })));
  $("#headRow").replaceChildren(
    el("th", { class: "num", scope: "col", text: "#" }),
    ...cols.map((c) => {
      const dir = state.sort && state.sort.key === c.key ? state.sort.dir : "";
      return el("th", { scope: "col", "aria-sort": dir === "asc" ? "ascending" : dir === "desc" ? "descending" : "none", title: c.title ? `${c.label}: ${c.title}` : c.label },
        el("button", { type: "button", text: `${c.label}${dir === "asc" ? " ▲" : dir === "desc" ? " ▼" : ""}`, onclick: () => { state.sort = nextSort(state.sort, c.key); clearExportMessages(); state.dirty = true; draw(true); renderStatus(); const at = state.cols.indexOf(c); $("#headRow").children[at + 1]?.querySelector("button")?.focus(); } }));
    }),
  );
  $("#table").style.width = `${64 + state.widths.reduce((a, w) => a + Math.round(w * 8 + 28), 0)}px`;
}

function cellNode(row, col, rowNo) {
  const v = row[col.key];
  if (v && typeof v === "object" && v.child) {
    return el("td", { title: cellText(v) }, el("button", { type: "button", class: "childbtn", text: `${cellText(v)} ▸`, onclick: () => openChild(rowNo, col, v) }));
  }
  const text = cellText(v);
  const link = !state.tooling && typeof v === "string" ? recordLink(state.linkHost, col.key, v) : "";
  if (link) return el("td", { title: text }, el("a", { href: link, target: "_blank", rel: "noopener noreferrer", text }));
  return el("td", { title: text, text });
}

let rendered = { first: -1, last: -1, version: -1 };
let headVersion = -1;
let version = 0;

function draw(force = false) {
  const res = state.res;
  if (!res) return;
  if (state.dirty) { recompute(); state.dirty = false; version++; }
  const cols = state.cols;
  const table = $("#table");
  const empty = $("#empty");
  const sc = $("#scroller");
  const nothing = !cols.length || !res.rows.length;
  table.hidden = nothing;
  sc.hidden = nothing;
  empty.hidden = !nothing && state.view.length > 0;
  if (!nothing && !state.view.length) { empty.hidden = false; empty.textContent = "No row matches the filter."; }
  else if (nothing) { empty.hidden = false; empty.textContent = state.running ? "Waiting for the first rows..." : state.status === "failed" ? "" : "The query ran and returned no rows."; }
  if (nothing) { rendered = { first: -1, last: -1, version: -1 }; headVersion = -1; return; }
  if (headVersion !== version) { renderHead(); headVersion = version; rendered.version = -1; }
  const total = state.view.length;
  const head = $("#headRow").offsetHeight || 34;
  const first = Math.max(0, Math.floor((sc.scrollTop - head) / ROW_H) - OVERSCAN);
  const last = Math.min(total, Math.ceil((sc.scrollTop + sc.clientHeight) / ROW_H) + OVERSCAN);
  if (!force && rendered.version === version && first === rendered.first && last === rendered.last) return;
  rendered = { first, last, version };
  const span = cols.length + 1;
  const body = [];
  if (first > 0) body.push(el("tr", { class: "spacer", "aria-hidden": "true" }, el("td", { colspan: span, style: `height:${first * ROW_H}px` })));
  for (let k = first; k < last; k++) {
    const i = state.view[k];
    const row = res.rows[i];
    body.push(el("tr", {}, el("td", { class: "num", text: String(i + 1) }), ...cols.map((c) => cellNode(row, c, i + 1))));
  }
  if (last < total) body.push(el("tr", { class: "spacer", "aria-hidden": "true" }, el("td", { colspan: span, style: `height:${(total - last) * ROW_H}px` })));
  $("#rows").replaceChildren(...body);
}

let scrollQueued = false;
$("#scroller").addEventListener("scroll", () => {
  if (scrollQueued) return;
  scrollQueued = true;
  requestAnimationFrame(() => { scrollQueued = false; draw(); });
});

// ---------- child lists ----------

function openChild(rowNo, col, v) {
  const keys = [];
  for (const r of v.rows) for (const k of Object.keys(r)) if (!keys.includes(k)) keys.push(k);
  $("#childTitle").textContent = `${col.label} of row ${rowNo}: ${cellText(v)}`;
  $("#childNote").textContent = v.done ? "" : "Salesforce sent only the first part of this child list. The rest was not read.";
  $("#childHead").replaceChildren(el("tr", {}, ...keys.map((k) => el("th", { text: k }))));
  $("#childBody").replaceChildren(...v.rows.slice(0, 200).map((r) => el("tr", {}, ...keys.map((k) => el("td", { text: cellText(r[k]) })))));
  if (v.rows.length > 200) $("#childNote").textContent += ` Only the first 200 of ${nf(v.rows.length)} records are shown here; the CSV has all of them.`;
  $("#childPanel").hidden = false;
}
function closeChild() { $("#childPanel").hidden = true; }

// ---------- export ----------

function currentRows() {
  return exportRows(state.res, state.cols, state.view);
}

function flash(text) {
  $("#copied").textContent = text;
  setTimeout(() => { if ($("#copied").textContent === text) $("#copied").textContent = ""; }, 3000);
}

const exportNote = () => incompleteNote({ status: state.status, read: state.res.rows.length, total: state.res.total, short: shortNow() });

function download() {
  if (!state.res || !state.view.length) return;
  const blob = new Blob([toCsv(currentRows())], { type: "text/csv;charset=utf-8" });
  const a = el("a", { href: URL.createObjectURL(blob), download: csvFileName(new Date(), incompleteNow()) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  flash(`Downloaded ${rowsText(state.view.length)}.${exportNote()}`);
}

async function copyForExcel() {
  if (!state.res || !state.view.length) return;
  const text = toTsv(currentRows());
  try {
    await navigator.clipboard.writeText(text);
    $("#copyFallback").hidden = true;
    $("#copyText").value = "";
    flash(`Copied ${rowsText(state.view.length)}. Paste into Excel.${exportNote()}`);
  } catch {
    $("#copied").textContent = "";
    $("#copyText").value = text;
    $("#copyFallback").hidden = false;
    $("#copyText").select();
  }
}

// ---------- suggestions ----------

function closeSuggestions() {
  const s = state.sug;
  clearTimeout(s.timer);
  s.seq++; // a read still in flight is dropped
  s.items = [];
  s.active = -1;
  $("#sugList").hidden = true;
  $("#q").setAttribute("aria-expanded", "false");
  $("#q").removeAttribute("aria-activedescendant");
}

function markSuggestion(i) {
  const s = state.sug;
  s.active = i;
  [...$("#sugList").children].forEach((li, k) => li.setAttribute("aria-selected", String(k === i)));
  const li = $("#sugList").children[i];
  if (li) { li.scrollIntoView({ block: "nearest" }); $("#q").setAttribute("aria-activedescendant", li.id); }
}

function showSuggestions(items) {
  const s = state.sug;
  s.items = items;
  s.active = items.length ? 0 : -1;
  const list = $("#sugList");
  list.replaceChildren(...items.map((it, i) => el("li", { role: "option", id: `sug${i}`, "aria-selected": String(i === 0), onmousedown: (e) => { e.preventDefault(); accept(i); }, onmousemove: () => { if (state.sug.active !== i) markSuggestion(i); } },
    el("span", { class: "nm", text: it.name }), el("span", { class: "meta", text: [it.label, it.type && it.type !== "object" ? it.type : ""].filter(Boolean).join(" · ") }))));
  list.hidden = !items.length;
  $("#q").setAttribute("aria-expanded", String(!!items.length));
  if (items.length) $("#q").setAttribute("aria-activedescendant", "sug0");
}

function accept(i) {
  const s = state.sug;
  const item = s.items[i];
  if (!item || !s.ctx) return;
  const q = $("#q");
  const out = applySuggestion(q.value, s.ctx, s.cursor, item);
  q.value = out.text;
  q.setSelectionRange(out.cursor, out.cursor);
  q.focus();
  const more = (item.insert || item.name).endsWith(".");
  closeSuggestions();
  if (more) scheduleSuggestions(true);
}

function scheduleSuggestions(forced = false) {
  const s = state.sug;
  clearTimeout(s.timer);
  s.timer = setTimeout(() => updateSuggestions(forced), SUGGEST_MS);
}

async function itemsFor(ctx) {
  const tooling = modeNow();
  if (ctx.kind === "object") {
    if (ctx.via === "child") {
      const parent = await resolveChain(state.api, ctx.chain, tooling, ctx.chain.length - 1);
      if (!parent) return { items: [], note: "Write the object after the outer FROM to get the child list names." };
      const d = await readObjectFields(state.api, parent, tooling);
      return { items: d.children.map((c) => ({ name: c.name, insert: c.name, label: c.object, type: "child list" })) };
    }
    const objs = await readObjects(state.api, tooling);
    return { items: objs.map((o) => ({ name: o.name, insert: o.name, label: o.label, type: "object" })) };
  }
  const object = await resolveChain(state.api, ctx.chain, tooling);
  if (!object) return { items: [], note: "Write FROM and an object first to get field names." };
  const target = ctx.path.length ? await followPath(state.api, object, ctx.path, tooling) : object;
  if (!target) return { items: [], note: `"${ctx.path.join(".")}" is not a related record of ${object}.` };
  const d = await readObjectFields(state.api, target, tooling);
  return { items: fieldSuggestions(d.fields, { withFieldsFunction: !ctx.path.length && !tooling }), note: "" };
}

async function updateSuggestions(forced = false) {
  const q = $("#q");
  const s = state.sug;
  const seq = ++s.seq;
  if (!state.api || q.selectionStart !== q.selectionEnd) { closeSuggestions(); return; }
  const cursor = q.selectionStart;
  const ctx = suggestionContext(q.value, cursor);
  if (ctx.kind === "none" || (!forced && ctx.partial === "" && !ctx.path.length)) { $("#sugList").hidden = true; q.setAttribute("aria-expanded", "false"); s.items = []; $("#sugNote").textContent = DEFAULT_NOTE; return; }
  try {
    const got = await itemsFor(ctx);
    if (seq !== s.seq) return;
    s.ctx = ctx;
    s.cursor = cursor;
    const items = filterSuggestions(got.items, ctx.partial);
    showSuggestions(items);
    $("#sugNote").textContent = got.note || (items.length ? DEFAULT_NOTE : DEFAULT_NOTE);
  } catch {
    if (seq !== s.seq) return;
    $("#sugList").hidden = true;
    s.items = [];
    $("#sugNote").textContent = "The field and object names could not be read, so there are no suggestions. The box still works: type the query yourself.";
  }
}

const DEFAULT_NOTE = $("#sugNote").textContent;

const qBox = $("#q");
qBox.addEventListener("input", () => scheduleSuggestions());
qBox.addEventListener("click", () => closeSuggestions());
qBox.addEventListener("blur", () => afterPress(closeSuggestions));
qBox.addEventListener("keydown", (e) => {
  const s = state.sug;
  const open = !$("#sugList").hidden && s.items.length > 0;
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(); return; }
  if (e.key === " " && e.ctrlKey) { e.preventDefault(); updateSuggestions(true); return; }
  if (!open) return;
  if (e.key === "ArrowDown") { e.preventDefault(); markSuggestion(Math.min(s.active + 1, s.items.length - 1)); }
  else if (e.key === "ArrowUp") { e.preventDefault(); markSuggestion(Math.max(s.active - 1, 0)); }
  else if (e.key === "Enter" && suggestionIsTyped(s.items[s.active], suggestionContext(qBox.value, qBox.selectionStart).partial)) closeSuggestions(); // already typed in full: Enter is a new line
  else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); accept(s.active); }
  else if (e.key === "Escape") { e.preventDefault(); closeSuggestions(); }
});

// ---------- the list of queries run in this session ----------

function renderHistory() {
  $("#historyPanel").hidden = state.history.length === 0;
  $("#history").replaceChildren(...state.history.map((e) => el("li", {},
    el("code", { text: historyLabel(e), title: e.soql }),
    el("span", { class: "tagged", text: [e.tooling ? "Setup data" : "", historyRowsText(e)].filter(Boolean).join(" · ") }),
    el("button", { type: "button", text: "Put in the box", onclick: () => { loadQuery(e); $("#q").focus(); } }),
    el("button", { type: "button", text: "Run again", onclick: () => { loadQuery(e); run(); } }))));
}

function loadQuery(e) {
  $("#q").value = e.soql;
  document.querySelector(`input[name="mode"][value="${e.tooling ? "tooling" : "data"}"]`).checked = true;
  closeSuggestions();
}

// ---------- wiring ----------

$("#run").addEventListener("click", run);
$("#stop").addEventListener("click", () => { if (state.control) state.control.stop = true; $("#stop").disabled = true; $("#progress").textContent = "Stopping after the page now being read..."; });
$("#readMore").addEventListener("click", async () => {
  if (!state.reader || state.running) return;
  const control = { stop: false, cancel: false };
  state.control = control;
  showError(null);
  await readStep(state.run, control);
});
$("#csv").addEventListener("click", download);
$("#copyExcel").addEventListener("click", copyForExcel);
$("#changeRecords").addEventListener("click", changeRecords);
$("#childClose").addEventListener("click", closeChild);
let filterTimer = 0;
$("#filter").addEventListener("input", () => {
  clearTimeout(filterTimer);
  filterTimer = setTimeout(() => { state.filter = $("#filter").value; clearExportMessages(); state.dirty = true; $("#scroller").scrollTop = 0; draw(true); renderStatus(); }, 150);
});
for (const r of document.querySelectorAll('input[name="mode"]')) r.addEventListener("change", () => { closeSuggestions(); $("#sugNote").textContent = DEFAULT_NOTE; });

// ---------- taking the rows to "Import or update records" ----------

/** The button "Change these records": shown for a result of one plain object that has an Id column (see handoverCheck in shared/records-handover.js). */
function renderHandover() {
  const res = state.res, btn = $("#changeRecords");
  const ok = !!res && !state.running && handoverCheck(handoverFacts({ soql: state.sql, tooling: state.tooling, res, cols: state.cols, shownRows: state.view.length })).ok;
  btn.hidden = !ok;
  if (!ok) $("#handoverNote").textContent = "";
}

function changeRecords() {
  const res = state.res;
  if (!res || state.running) return;
  const facts = handoverFacts({ soql: state.sql, tooling: state.tooling, res, cols: state.cols, shownRows: state.view.length });
  const can = handoverCheck(facts);
  if (!can.ok) { $("#handoverNote").textContent = can.why; return; }
  const { header, rows } = handoverRows(res, state.cols, state.view);
  const payload = makePayload({ object: facts.object, header, rows }); // a copy made now: what is handed over is what is shown now
  const keep = new URLSearchParams();
  for (const k of ["demo", "dev", "host", "changes", "prod", "fast"]) if (params.has(k)) keep.set(k, params.get(k));
  const url = new URL("../import-records/import-records.html", location.href);
  url.search = keep.toString();
  $("#changeRecords").disabled = true;
  startHandover({
    url: url.href, build: () => payload, open: (u) => window.open(u, "_blank"), origin: location.origin,
    listen: (fn) => { addEventListener("message", fn); return () => removeEventListener("message", fn); },
    onState: (text) => { $("#handoverNote").textContent = text; if (!/^Opening/.test(text)) $("#changeRecords").disabled = false; },
  });
}

// ---------- connecting ----------

async function start() {
  const ctx = contextFromParams(params);
  const starter = starterQuery(ctx);
  $("#q").value = starter.soql;
  $("#starterNote").textContent = starter.object
    ? `Starter query for ${starter.object}, taken from the Salesforce page you came from. Change it as you like.`
    : "This is a simple example. Replace it with your own query.";
  if (DEMO) {
    state.api = demoApi({ delayMs: 120 }); // a short wait per request, so Stop can be tried
    state.orgName = DEMO_ORG.name;
    state.linkHost = DEMO_ORG.host;
    showDemoOrg($("#org"));
    $("#orgNear").textContent = `Runs against: ${DEMO_ORG.name}`;
    $("#demoHints").hidden = false;
    $("#demoTrySummary").textContent = `Things to try in this demo (${DEMO_HINTS.length})`;
    $("#demoHintList").replaceChildren(...DEMO_HINTS.map((h) => el("li", { text: h })));
    return;
  }
  let session;
  try {
    if (DEV) {
      session = { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf` };
    } else if (HOST && typeof chrome !== "undefined" && chrome.cookies) {
      $("#org").textContent = `Connecting to ${HOST}...`;
      session = await findSession(HOST, chrome.cookies);
    } else {
      $("#org").textContent = "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab.";
      $("#run").disabled = true;
      return;
    }
  } catch (e) {
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    $("#run").disabled = true;
    showError([el("div", { text: e?.status === 401 || /session/i.test(e?.message || "") ? e.message : "Could not connect to the org. If you have been away a while, reload the Salesforce tab and try again." }), rawDetails(e?.message)]);
    return;
  }
  state.api = new SfApi(session);
  state.linkHost = HOST && isSalesforceHost(HOST) ? HOST : "";
  const host = DEV ? (HOST || "") : (HOST || session.apiHost);
  $("#org").textContent = DEV ? "Local dev server" : host;
  $("#orgNear").textContent = `Runs against: ${host || "the dev server's org"}`;
  try {
    const org = await readOrg(state.api, host);
    state.orgName = org.name || host;
    showOrg($("#org"), { org, host: DEV ? "" : host, dev: DEV });
    const kind = orgKind(org);
    $("#orgNear").textContent = `Runs against: ${org.name || host} (${kind.label.toLowerCase()})`;
  } catch { /* the header keeps the host */ }
}

start().catch((e) => showError([el("div", { text: "Something went wrong while starting." }), rawDetails(e?.message || String(e))]));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS.query, version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
