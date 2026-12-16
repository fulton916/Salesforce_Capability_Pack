// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, isSalesforceHost } from "../../shared/sfconn.js";
import { showOrg, showDemoOrg } from "../../shared/org-line.js";
import { readOrg } from "../../shared/sfread.js";
import { toCsv } from "../../shared/csv.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import { readRecord } from "./record-fields-read.js";
import { DEMO_HINTS, IDS, makeDemoFetch } from "./record-fields-demo.js";
import { createEditor } from "./record-fields-edit.js";
import { parseInput } from "../../shared/field-edit-logic.js";
import { buildRows, filterRows, countText, topFacts, copyText, csvRows, guardedCount, guardNote, createRunTracker, runLookup, recordHeading, errorWords, linkProblemText, notReturnedText, versionNoteText, EMPTY_WORD, HIDDEN_NOTE } from "./record-fields-logic.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const LOCALE = typeof navigator !== "undefined" ? navigator.language : undefined;
const FORMAT = { locale: LOCALE }; // no time zone given: the viewer's own clock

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

// Kept in memory for this page only.
const state = { api: null, orgName: "", facts: null, rows: [], items: new Map(), shown: [], id: "" };
const tracker = createRunTracker();
// Changing values (only with "Allow changes to Salesforce" on): everything about it is in record-fields-edit.js. With the switch off it draws nothing.
const editor = createEditor({
  el, $, getState: () => state, locale: LOCALE,
  rerender: async () => { const f = state.facts; if (f) { await editor.prepare(f); if (state.facts === f) render(); } }, // not when another record came meanwhile
  // After a save: read the record again, keeping what is on screen (the save result) when that fails. Resolves to true when it was read.
  reload: (id) => load(id, { keepSearch: true, keepResults: true }),
});

function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}
const setProgress = (t) => { $("#progress").textContent = t || ""; };

// ---------- copying ----------

function selectText(node) {
  const r = document.createRange();
  r.selectNodeContents(node);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}
let flashTimer;
function flash(msg, target = "#copied") {
  $("#copied").textContent = "";
  $("#copiedId").textContent = "";
  $(target).textContent = msg;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { $(target).textContent = ""; }, 2500);
}
/** Copy `text`. When the browser refuses, say so and select `node` (the visible text) so the person can copy it. */
async function copy(text, label, node, target) {
  try {
    await navigator.clipboard.writeText(text);
    flash(`Copied: ${label}`, target);
  } catch {
    flash("Your browser did not allow copying. The text is selected: press Ctrl+C.", target);
    if (node) selectText(node);
  }
}

// ---------- the rows ----------

function rowItem(r) {
  const val = el("div", { class: `vtext${r.state === "empty" ? " empty" : ""}${r.state === "notReturned" ? " unread" : ""}${r.long ? " long" : ""}`, text: r.state === "empty" ? EMPTY_WORD : r.shown });
  const valueBox = el("div", { class: "fval" }, val);
  if (r.long) {
    const more = el("button", { class: "link", type: "button", "aria-expanded": "false", text: "Show all" });
    more.addEventListener("click", () => {
      const open = val.classList.toggle("open");
      more.setAttribute("aria-expanded", String(open));
      more.textContent = open ? "Show less" : "Show all";
    });
    valueBox.append(more);
  }
  if (r.stored) {
    const code = el("code", { text: r.stored });
    valueBox.append(el("div", { class: "fstored" }, "Stored value: ", code,
      el("button", { class: "mini", type: "button", "aria-label": `Copy the stored value of ${r.label}`, text: "Copy", onclick: () => copy(r.stored, `stored value of ${r.label}`, code) })));
  }
  if (r.note) valueBox.append(el("div", { class: "fnote", text: r.note }));
  const canCopy = r.state === "value" && !r.file; // a file field holds no value to copy
  const li = el("li", { class: "frow" },
    el("div", { class: "fname" }, el("span", { class: "flabel", text: r.label }), el("code", { class: "fapi", text: r.name }), el("span", { class: "ftype", text: r.typeText })),
    valueBox,
    el("div", { class: "fcopy" }, canCopy ? el("button", { class: "mini", type: "button", "aria-label": `Copy the value of ${r.label}`, text: "Copy", onclick: () => copy(r.shown, r.label, val) }) : null));
  editor.decorate(r, li, valueBox);
  return li;
}

function applyFilter() {
  if (!state.facts) return;
  const shown = filterRows(state.rows, $("#search").value, $("#hideEmpty").checked);
  const set = new Set(shown);
  for (const [row, li] of state.items) li.hidden = !set.has(row);
  state.shown = shown;
  $("#count").textContent = countText(shown.length, state.rows.length);
  $("#noMatch").hidden = shown.length > 0;
  $("#copyAll").disabled = $("#csv").disabled = !shown.length;
  $("#guardNote").textContent = guardNote(guardedCount(shown));
  const all = shown.length === state.rows.length; // the buttons say which fields they take: the shown ones, which may be all
  $("#copyAll").textContent = all ? "Copy all fields" : (shown.length === 1 ? "Copy the shown field" : `Copy the ${shown.length} shown fields`);
  $("#csv").textContent = all ? "Download CSV" : (shown.length === 1 ? "Download CSV of the shown field" : `Download CSV of the ${shown.length} shown fields`);
}

function render() {
  const f = state.facts;
  state.rows = buildRows(f, FORMAT);
  state.items = new Map(state.rows.map((r) => [r, rowItem(r)]));
  $("#rows").replaceChildren(...state.items.values());
  $("#facts").replaceChildren(...topFacts(f, FORMAT).flatMap((x) => [el("dt", { text: x.label }),
    el("dd", {}, el("span", { class: x.copy ? "id" : "", text: x.text }), x.copy ? el("button", { class: "mini", type: "button", "aria-label": "Copy the record Id", text: "Copy", onclick: () => copy(x.copy, "record Id", null, "#copiedId") }) : null)]));
  $("#aboutHead").textContent = `About this record: ${recordHeading(f)}`;
  $("#fieldsHead").textContent = `Fields of ${recordHeading(f)}`;
  $("#hiddenNote").textContent = HIDDEN_NOTE;
  const lp = [linkProblemText(f.links), notReturnedText(f.notReturned), versionNoteText(f)].filter(Boolean).join(" ");
  $("#linkProblem").hidden = !lp;
  $("#linkProblem").textContent = lp;
  $("#readAt").textContent = `Read at ${f.readAt.toLocaleTimeString(LOCALE)}.`;
  const raws = f.problems.map((p) => `${p.what}: ${p.raw}`);
  $("#notesPanel").hidden = !raws.length;
  $("#tech").textContent = raws.join("\n");
  $("#copyFallback").hidden = true;
  $("#results").hidden = false;
  applyFilter();
  editor.afterRender();
}

// ---------- reading ----------

/** Start a lookup. The newest lookup wins: an older one that is still reading is dropped, whenever it answers. */
/** `from`: the button the person pressed (Refresh or Show). While reading it may be disabled or hidden, and the focus then falls to the page;
 *  when the read ends and nothing usable has the focus, it goes back to that button, or to the error when reading failed. */
const usable = (n) => !!n && n.isConnected && !n.disabled && !n.inert && !n.closest("[inert]") && n.checkVisibility?.() !== false;
const focusLost = () => { const a = document.activeElement; return !a || a === document.body || !usable(a); };
function giveFocusBack(target) { if (focusLost() && usable(target)) target.focus(); }
function load(text, { keepSearch = false, keepResults = false, from = null } = {}) {
  const p = parseInput(text);
  showError("");
  if (p.error) {
    editor.readFailed();
    // Nothing is being looked up, so nothing of an earlier record may stay on screen next to this sentence.
    tracker.cancel();
    state.facts = null;
    state.id = "";
    $("#results").hidden = true;
    setProgress("");
    $("#refresh").disabled = false;
    showError(p.error);
    giveFocusBack(from && $("#error"));
    return Promise.resolve(false);
  }
  $("#recordInput").value = p.id;
  let read = false, failed = false; // read: true once this record was read and drawn
  return runLookup(tracker, p.id, (progress) => readRecord(state.api, p.id, { progress }), {
    onStart() {
      $("#refresh").disabled = true;
      if (!keepSearch) { $("#search").value = ""; $("#hideEmpty").checked = false; }
      if (!keepResults) { state.facts = null; $("#results").hidden = true; } // nothing from an earlier record stays on screen while this one is read (a read after a save keeps the result of the save)
      setProgress("");
      showError("");
    },
    onProgress: setProgress,
    async onResult(facts) {
      state.facts = facts; state.id = facts.id;
      await editor.prepare(facts); // may this object be changed, and are the pending changes for this record?
      if (state.facts === facts) { render(); read = true; } // not when another record was asked for meanwhile
    },
    onError(e) { failed = true; editor.readFailed(); const w = errorWords(e); showError(w.message, w.raw); },
    onDone() { setProgress(""); $("#refresh").disabled = false; if (from) giveFocusBack(failed ? $("#error") : from); },
  }).then(() => read);
}

// Asking for another record, or Refresh, first asks about changes that are not saved (editor.guard).
$("#show").addEventListener("click", () => editor.guard(() => load($("#recordInput").value, { from: $("#show") })));
$("#recordInput").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); editor.guard(() => load($("#recordInput").value, { from: $("#show") })); } });
$("#refresh").addEventListener("click", () => { if (state.id) editor.guard(() => load(state.id, { keepSearch: true, from: $("#refresh") })); });
let timer;
$("#search").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(applyFilter, 120); });
$("#hideEmpty").addEventListener("change", applyFilter);

$("#copyAll").addEventListener("click", async () => {
  clearTimeout(timer);
  applyFilter(); // a search typed a moment ago counts
  if (!state.facts || !state.shown.length) return;
  const text = copyText(state.facts, state.shown, state.rows.length, FORMAT);
  try {
    await navigator.clipboard.writeText(text);
    $("#copyFallback").hidden = true;
    flash(`Copied ${state.shown.length} field${state.shown.length === 1 ? "" : "s"}. Paste them where you need them.`);
  } catch {
    $("#copyFallback").hidden = false;
    const ta = $("#copyText");
    ta.value = text;
    ta.focus();
    ta.select();
  }
});

$("#csv").addEventListener("click", () => {
  clearTimeout(timer);
  applyFilter();
  if (!state.facts || !state.shown.length) return;
  const url = URL.createObjectURL(new Blob([toCsv(csvRows(state.shown))], { type: "text/csv" }));
  const a = el("a", { href: url, download: `fields_${state.facts.object.name}_${state.facts.id}.csv` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

// ---------- connecting ----------

async function connect() {
  if (DEMO) {
    // base: the dev server's own address, the only address outside the extension that a change may be sent to (the made-up org answers it in memory)
    state.api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", base: `${location.origin}/sf`, fetchImpl: makeDemoFetch() });
    showDemoOrg($("#org"));
    $("#demoHints").hidden = false;
    $("#demoTrySummary").textContent = `Things to try in this demo (${DEMO_HINTS.length})`;
    $("#demoHintList").replaceChildren(...DEMO_HINTS.map(([id, text]) => el("li", {}, el("button", { class: "mini", type: "button", text: "Show", onclick: () => editor.guard(() => load(id)) }), el("code", { text: id }), el("span", { text }))));
    return true;
  }
  try {
    let session;
    if (DEV) {
      session = { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf` };
    } else if (HOST && typeof chrome !== "undefined" && chrome.cookies) {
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
    state.orgName = org.name || (DEV ? "" : session.apiHost) || "";
    document.title = `All fields of this record – ${showOrg($("#org"), { org, host: DEV ? "" : session.apiHost, dev: DEV }).name}`;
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
  await editor.init(); // reads the switch before the first record is drawn
  if (!(await connect())) return;
  const given = params.get("record") || (DEMO ? IDS.account : "");
  if (given) load(given); else $("#recordInput").focus();
  if (!DEMO) { // the demo always fills the box, so it says neither line
    $("#boxHint").textContent = given ? HINT_FILLED : HINT_EMPTY;
    $("#boxHint").hidden = false;
  }
}
start().catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS.fields, version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
