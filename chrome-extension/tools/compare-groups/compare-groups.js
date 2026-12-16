// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { listKind, takeSnapshot, takeKindSnapshot, validateSnapshot } from "./compare-groups-read.js";
import { kindOf, kindWords, isGroupKind, pageTexts, decorateList } from "./compare-groups-kinds.js";
import { toCsv } from "../../shared/csv.js";
import { afterPress } from "../../shared/combo.js";
import { compareSnapshots, toRows, shownRows, showCounts, narrowOptions, narrowKind, tabCount, showLabel, areaSummary, powerfulAccess, extraOf, cellInfo, mutedIntro, reportModel, summaryInfo, statusText, groupStatus, tabDiffText, changeClearsResults, pickChanged, sameGroupOnBothSides, isHiddenPick, isTypedNotPicked, TYPED_NOT_PICKED_REASON, sideNames, connectFailureText, SECTION_TITLES, sectionHelp, areasOf, FLAG_LABELS, HIGH_RISK_DOES, NARROW_WORDS, SHOW_MODES, PART_SETS, PART_SETS_HELP, PART_MUTED } from "./compare-groups-logic.js";
import { oneGroup, oneSentence, oneAreaSummary, onePowerful, oneShownRows, oneNarrowOptions, oneFromOptions, oneFromName, oneTabCount, oneToRows, oneReportModel, oneUsers, oneSets, oneAreasOf, ONE_TITLES, ONE_HELP, TABS_GIVEN, TABS_HIDDEN } from "./compare-groups-one-logic.js";
import { sourcesState, sourcesGapLine } from "./compare-groups-sources.js";
import { buildReport, buildOneReport, reportFileText, REPORT_CSS } from "./compare-groups-report.js";
import { matchPsgs, searchWords } from "../../shared/pick.js";
import { showOrg, showDemoOrg } from "../../shared/org-line.js";
import { setDisabledReason } from "../../shared/button-reason.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const DEMO_ONE = DEMO && params.has("one"); // demo: open on one group
// ?kind=permset or ?kind=profile opens on that kind (the demo files and the first list follow it); anything else is groups.
const START_KIND = { permset: "permissionSet", permissionset: "permissionSet", profile: "profile" }[String(params.get("kind") || "").toLowerCase()] || "group";
const DEMO_FILES = { group: ["sample_a.json", "sample_b.json"], permissionSet: ["permset_a.json", "permset_b.json"], profile: ["profile_a.json", "profile_b.json"] };
const MAX_ROWS = 2000; // rows drawn per list; downloads have everything
const RISKS_SHOWN = 5; // powerful items shown per group before "Show more"
const SEARCH_DELAY = 120; // ms to wait after typing before the lists redraw
const REPORT_BIG = 3000; // a report with more differences than this warns before the print view is built
const OPEN_BELOW = 60; // a grouped list with this many rows or fewer starts expanded

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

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

const state = {
  api: null,
  org: null,
  kind: START_KIND, // what is being looked at: "group" | "permissionSet" | "profile" (both sides are always the same kind)
  lists: {}, // picker list per kind, kept for the page session (memory only)
  listRun: 0, // number of the newest list read; an older answer is dropped
  loading: false, // the picker list is being read
  psgs: [],
  sides: { a: { psgId: "", snapshot: null, fileName: null }, b: { psgId: "", snapshot: null, fileName: null } },
  run: 0, // number of the newest read; a read whose number is no longer this one was cancelled and is dropped
  running: false, // a read is in flight (the button stays off)
  result: null, // the comparison of two groups, or null
  one: null, // one group on its own (oneGroup), or null; never both
  oneSide: "a", // which box the one group came from
  tab: "overview",
  show: "diff", // which rows a list shows (kept when switching tabs); see filterRows in compare-groups-logic.js
  from: "", // one group: API name of the permission set picked in "Comes from" (kept when switching tabs, like the search)
  narrow: "", // the list's own narrowing: object, type or right (reset when switching tabs)
  powerful: false, // "Powerful only" (reset when switching tabs)
  showApi: false,
  search: "", // kept when switching tabs
  allRisks: { a: false, b: false }, // per group: all system permission lines shown?
  fieldMode: "auto", // grouped Fields list: auto (by length), all open, all closed
  toggled: new Set(), // objects the user flipped from that default
  sort: {}, // per list: { col, dir } where dir is "asc" or "desc"; no entry = the default order
};
let searchTimer = 0; // the pending redraw after typing in the search box (cancelled when the results go away)

const T = () => pageTexts(state.kind);
const W = () => kindWords(state.kind);

const nameOf = (side) => {
  const r = state.result;
  if (r) return sideNames(r.a, r.b, r.kind)[side === "a" ? 0 : 1]; // told apart when both have one name
  const s = state.sides[side].snapshot;
  return s ? s.psg.label || s.psg.developerName : side.toUpperCase();
};
const isOne = () => !!state.one;
const hasResult = () => !!(state.result || state.one);
/** Rows of one list, for the comparison or for the one group on show. */
const rowsOf = (k) => (isOne() ? state.one.sections[k] : state.result.sections[k]);

/** Show a plain message in the error box. Raw text (from Salesforce, a file, the browser) goes in a folded "Technical details". */
function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw && raw !== msg) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}

/** Show a failure: messages already in plain words (marked `plain`, or a 401 from sfconn.js) as they are, anything else under a plain sentence. */
function showFailure(e) {
  if (e?.plain) showError(e.message);
  else if (e?.status === 401) showError(e.message, e.detail);
  else showError("Something went wrong while reading from the org. Try again. If it keeps happening, check that your user can see permission sets in Setup.", e?.message);
}

// compare-groups-read.js reports these texts before each step; the page turns them into "Step n of 6".
const GROUP_STEPS = [
  ["Reading the group", "reading the group"],
  ["Reading component permission sets", "reading the permission sets inside it"],
  ["Reading permissions", "reading its permissions"],
  ["Checking what muting takes away", "checking what muting takes away"],
  ["Finding which permission set gives each thing", "finding which permission set gives each thing"],
  ["Putting it together", "comparing the two groups"],
];
/** The steps of the read for the kind on show (a group has six; a permission set or a profile has three). */
const stepsOf = () => T().steps || GROUP_STEPS;
/** What the last step is called: nothing is compared when there is one group. */
const LAST_STEP_ONE = "putting the answer together";
const stepWords = (i, one) => (i === stepsOf().length - 1 && one ? LAST_STEP_ONE : stepsOf()[i][1]);

/** Show or hide the progress area. `fraction` is 0..1 for the bar. */
function setProgress(text, fraction = 0) {
  $("#progressBox").hidden = !text;
  $("#progress").textContent = text || "";
  $("#pfill").style.width = `${Math.round(Math.max(0.04, Math.min(1, fraction)) * 100)}%`;
}

// ---------- connecting ----------

async function connect() {
  if (DEMO) {
    showDemoOrg($("#org"));
    $("#demoTry").hidden = false;
    drawDemoHints();
    await loadDemo({ auto: true });
    return;
  }
  let session = null;
  try {
    if (DEV) {
      // The dev server holds the org login; the page never sees a session id.
      session = { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf` };
    } else if (HOST && typeof chrome !== "undefined" && chrome.cookies) {
      $("#org").textContent = `Connecting to ${HOST}…`;
      session = await findSession(HOST, chrome.cookies);
    } else {
      $("#org").textContent = T().noOrg;
      $$(".org-only").forEach((n) => (n.hidden = true));
      $(".files").open = true;
      return;
    }
    state.api = new SfApi(session);
    state.org = await readOrg(state.api, DEV ? "local dev server" : session.apiHost);
    showOrg($("#org"), { org: state.org, host: DEV ? "" : session.apiHost, dev: DEV });
    const o = state.org, host = session.apiHost;
    document.title = `Compare profiles, permission sets or groups – ${o.name || host}`;
  } catch (e) {
    $("#org").textContent = "Not connected";
    showError(connectFailureText("connect", e), e.message);
    return;
  }
  await loadList({ focus: true });
}

/** The picker list for the kind on show: read once per kind, then kept for the page session. A late answer for another kind is dropped. */
async function loadList({ focus = false } = {}) {
  const kind = state.kind;
  const run = ++state.listRun;
  if (!state.api) return;
  try {
    if (!state.lists[kind]) {
      state.psgs = [];
      state.loading = true;
      state.lists[kind] = decorateList(await listKind(state.api, kind), kind);
    }
    if (run !== state.listRun) return;
    state.loading = false;
    state.psgs = state.lists[kind];
    for (const side of ["a", "b"]) if (!combos[side].list.hidden) combos[side].open(); // a list that is open shows the names now
    if (!state.psgs.length) showError(T().noneInOrg);
    if (focus) { combos.a.skipOpen = true; $("#input-a").focus(); }
  } catch (e) {
    if (run !== state.listRun) return;
    state.loading = false;
    if (e?.status === 401) $("#org").textContent = "Not connected";
    showError(connectFailureText("list", e, kind), e.message);
  }
}

async function loadDemo({ auto = false } = {}) {
  const kind = state.kind;
  const run = ++state.listRun;
  if (!state.lists[kind]) {
    const snaps = [];
    for (const file of DEMO_FILES[kind]) {
      const res = await fetch(`../../samples/${file}`);
      snaps.push(validateSnapshot(await res.json()));
    }
    // The demo list lets the search box be tried; every pick loads one of the two samples.
    state.lists[kind] = decorateList(snaps.map((s) => ({ id: s.psg.id, kind, developerName: s.psg.developerName, label: s.psg.label, status: s.psg.status, sub: s.psg.userLicense || s.psg.license || "", demo: s })), kind);
  }
  if (run !== state.listRun) return;
  state.psgs = state.lists[kind];
  if (!auto) return;
  // ?demo=1 opens on the comparison; ?demo=1&one=1 opens on the first one alone (clear the second box to get there by hand).
  for (const side of DEMO_ONE ? ["a"] : ["a", "b"]) pick(side, state.psgs[side === "a" ? 0 : 1], { quiet: true });
  state.noScroll = true; // the demo opens at the top, with the pickers in view
  try { await runCompare(); } finally { state.noScroll = false; }
}

// ---------- group search box (one input, list opens under it) ----------

const combos = {};

function setupCombo(side) {
  const root = $(`.picker[data-side="${side}"]`);
  const input = $(".psg-input", root);
  const list = $(".psg-list", root);
  const c = (combos[side] = { input, list, items: [], active: -1 });

  c.open = () => {
    const chosen = state.sides[side].psgId ? { label: state.sides[side].label } : null;
    // Text still equal to the chosen group: show the full list so another one can be picked.
    const text = chosen && input.value === chosen.label ? "" : input.value;
    const { items, total } = matchPsgs(state.psgs, text);
    c.items = items;
    c.active = items.length ? 0 : -1;
    const lis = items.map((p, i) => el("li", {
      role: "option", id: `${side}-opt-${i}`, "aria-selected": String(i === c.active),
      onmousedown: (e) => { e.preventDefault(); pick(side, p); },
      onmousemove: () => highlight(side, i),
    }, el("span", { class: "nm", text: p.label }),
       isGroupKind(state.kind) && p.status !== "Updated" ? el("span", { class: "st", text: "Not up to date" }) : null,
       el("span", { class: "dev", text: p.extra ?? p.developerName })));
    if (!items.length) lis.push(el("li", { class: "none", text: state.psgs.length ? T().noMatch : state.loading ? T().loading : T().noneLoaded }));
    if (total > items.length) lis.push(el("li", { class: "none", text: `${total - items.length} more. Keep typing to narrow the list.` }));
    list.replaceChildren(...lis);
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    if (c.active >= 0) input.setAttribute("aria-activedescendant", `${side}-opt-0`);
  };
  c.close = () => {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };

  input.addEventListener("focus", () => {
    input.select();
    if (c.skipOpen) { c.skipOpen = false; return; } // automatic focus on load: leave the list closed
    c.open();
  });
  input.addEventListener("click", () => { if (list.hidden) c.open(); });
  input.addEventListener("input", () => {
    c.open();
    // Typed text is not a pick: the button says so, and results that no longer match the boxes go (as with a changed pick).
    if (isTyped(side) && hasResult()) clearResults();
    updateCompareButton();
  });
  input.addEventListener("blur", () => afterPress(() => {
    c.close();
    queueMicrotask(updateCompareButton); // after the name is put back below
    // Emptying the box and leaving it takes the pick away (so the second group can be left out again).
    if (!input.value.trim() && state.sides[side].psgId) { clearSide(side); return; }
    // Leaving the box with other text, without picking, puts the chosen group's name back.
    const chosen = state.sides[side].psgId ? { label: state.sides[side].label } : null;
    input.value = chosen ? chosen.label : "";
  }));
  input.addEventListener("keydown", (e) => {
    if (list.hidden && (e.key === "ArrowDown" || e.key === "ArrowUp")) { c.open(); e.preventDefault(); return; }
    if (e.key === "ArrowDown") { highlight(side, Math.min(c.active + 1, c.items.length - 1)); e.preventDefault(); }
    else if (e.key === "ArrowUp") { highlight(side, Math.max(c.active - 1, 0)); e.preventDefault(); }
    else if (e.key === "Enter" && !list.hidden && c.active >= 0) { pick(side, c.items[c.active]); e.preventDefault(); }
    else if (e.key === "Escape") c.close();
  });
}

function highlight(side, i) {
  const c = combos[side];
  if (i < 0) return;
  c.active = i;
  $$("li[role=option]", c.list).forEach((li, j) => li.setAttribute("aria-selected", String(j === i)));
  const li = document.getElementById(`${side}-opt-${i}`);
  if (li) { li.scrollIntoView({ block: "nearest" }); c.input.setAttribute("aria-activedescendant", li.id); }
}

/** Any change to either side clears the shown results, so nothing stale is visible or exportable. */
function clearResults() {
  clearTimeout(searchTimer);
  state.result = null;
  state.one = null;
  setView("compare");
  state.tab = "overview";
  state.allRisks = { a: false, b: false };
  state.toggled = new Set();
  state.sort = {};
  resetFilters();
  $("#results").hidden = true;
  $("#warnAlert").hidden = true;
  $("#notesPanel").hidden = true;
  $("#notes").replaceChildren();
  $("#extraTable").replaceChildren();
  $("#riskGroups").replaceChildren();
  $("#verdict").textContent = "";
  $("#verdictNote").textContent = "";
  $("#oneHero").replaceChildren();
  $("#onePowerList").replaceChildren();
  $("#oneGivesTable").replaceChildren();
  if (DEMO) drawDemoHints(); // the hints name what is on screen: with the results gone there is no "Show more"
}

/** Run `change` on one side; clear the results if it really changed that side. */
function changeSide(side, change) {
  const before = { ...state.sides[side] };
  change();
  if (changeClearsResults(hasResult(), before, state.sides[side])) clearResults();
  if (state.running && pickChanged(before, state.sides[side])) cancelRun();
}

/** Drop the read in flight: its answer or error is ignored, the progress goes away. The caller redraws the button. */
function cancelRun() {
  state.run++;
  state.running = false;
  setProgress("");
}

function pick(side, p, { quiet = false } = {}) {
  const s = state.sides[side];
  const before = { ...s };
  s.psgId = p.id;
  s.label = p.label || "";
  s.status = p.status || ""; // the clicked row's own status, so the warning never comes from another row
  s.groupName = p.developerName || p.label || "";
  s.snapshot = p.demo || null; // a new pick means a fresh read (demo: the sample)
  s.fileName = null;
  if (changeClearsResults(hasResult(), before, s)) clearResults();
  if (state.running && pickChanged(before, s)) cancelRun();
  showError("");
  $(`.snap[data-side="${side}"]`).value = "";
  combos[side].input.value = p.label;
  combos[side].close();
  renderChosen(side);
  updateCompareButton();
  if (quiet) return;
  // One group is the short path: go to the main button. The second box is the next stop when Tab is pressed (it follows the button).
  if (!$("#compare").disabled) $("#compare").focus();
}

function renderChosen(side) {
  const s = state.sides[side];
  const box = $(`.picker[data-side="${side}"] .chosen`);
  if (s.fileName && s.snapshot) {
    const o = s.snapshot.org;
    box.replaceChildren(
      `From saved ${W().file} file: `, el("strong", { text: s.snapshot.psg.label }),
      el("div", { class: "sub", text: `${o ? o.name || o.id : "unknown org"} · saved ${s.snapshot.takenAt?.slice(0, 10) || "?"}` }),
      el("button", { class: "link", text: `Remove saved ${W().file} file`, onclick: () => clearSide(side) })
    );
  } else if (s.psgId) {
    box.replaceChildren(s.status && isGroupKind(state.kind) && s.status !== "Updated" ? el("span", { class: "warn-text", text: groupStatus(s.status) }) : "");
  } else {
    box.replaceChildren();
  }
}

function clearSide(side) {
  changeSide(side, () => Object.assign(state.sides[side], { snapshot: null, fileName: null, psgId: "", label: "", groupName: "" }));
  showError("");
  $(`.snap[data-side="${side}"]`).value = "";
  combos[side].input.value = "";
  renderChosen(side);
  updateCompareButton();
}

/** A pick whose box was emptied is gone (the same as leaving the emptied box): only what a side visibly holds counts. */
function dropHiddenPicks() {
  for (const side of ["a", "b"]) {
    const s = state.sides[side];
    if (isHiddenPick(s, combos[side].input.value)) clearSide(side);
  }
}

/** Is this box holding typed text that is not its picked group? */
function isTyped(side) {
  // Compare with the label stored at pick time for this side (two groups can share one id in the samples).
  return isTypedNotPicked(state.sides[side], combos[side].input.value, state.sides[side].label);
}
const anyTyped = () => isTyped("a") || isTyped("b");

// An emptied box (even while still focused) counts as no group chosen.
const filledSides = () => ["a", "b"].filter((k) => (state.sides[k].snapshot || state.sides[k].psgId) && !isHiddenPick(state.sides[k], combos[k].input.value));

/** The button, its hint and the heading follow what is filled in: one group shows what it gives, two groups compare. */
function updateCompareButton() {
  const n = filledSides().length;
  // typed text that is not a picked group: disabled, with the reason next to it; no group chosen: the same
  setDisabledReason($("#compare"), anyTyped() ? TYPED_NOT_PICKED_REASON : n === 0 ? T().chooseFirst : "");
  if (n > 0 && !anyTyped()) $("#compare").disabled = state.running;
  $("#stepHead").textContent = n === 2 ? T().stepTwo : T().stepOne;
  $("#pickHint").textContent = T().hintOne;
  $("#removeB").hidden = !filledSides().includes("b");
  $("#removeB").textContent = `Remove ${W().one} B`;
}

/** Scroll to the result (not for the demo's own opening compare) and refresh the demo hints, which depend on what the result shows. */
function afterRender() {
  if (DEMO) drawDemoHints();
  if (!state.noScroll) $("#results").scrollIntoView({ behavior: "smooth", block: "start" });
}

/** The demo help: every line says what this demo's data really does, in the words of the kind on show. */
function drawDemoHints() {
  const w = W();
  const shownMore = $$("button.more-risks").some((b) => !b.closest("[hidden]"));
  const heading = hasResult() && isOne() ? T().onePowerTitle : T().riskTitle;
  const hints = [
    `Click "Remove ${w.one} B" (or empty box B) to see ${w.one} A on its own.`,
    `Click a box in "${T().extraTitle}" to see the list behind it.`,
    "Switch the tabs under the results to see each kind of access, and use \"Powerful only\" to narrow a list.",
    // "Show more" is only said when such a button is really shown (a side has more than RISKS_SHOWN powerful items,
    // and the button is not inside a hidden part). The heading is the one of the view on screen.
    shownMore
      ? `Open the items under "${heading}"; "Show more" lists the rest.`
      : `Open the items under "${heading}".`,
    "Pick another kind at the top (permission sets or profiles), then choose from its sample list.",
  ];
  $("#demoHints").replaceChildren(...hints.map((h) => el("li", { text: h })));
  $("#demoTrySummary").textContent = `Things to try in this demo (${hints.length})`;
}

/** Put the kind's own words on every static label of the page (the page file holds the group wording). */
function applyKindTexts() {
  const t = T();
  $("#labelA").textContent = t.labelA;
  $("#labelB").textContent = t.labelB;
  $("#input-a").placeholder = t.placeholderA;
  $("#input-b").placeholder = t.placeholderB;
  if (DEMO) drawDemoHints();
  $("#filesSummary").textContent = t.filesSummary;
  $(".snap[data-side=\"a\"]").setAttribute("aria-label", t.fileA);
  $(".snap[data-side=\"b\"]").setAttribute("aria-label", t.fileB);
  $("#bigHint").textContent = t.big;
  $("#extraTitle").textContent = t.extraTitle;
  $("#extraHint").textContent = t.extraHint;
  $("#riskTitle").textContent = t.riskTitle;
  $("#riskHint").textContent = t.riskHint;
  $("#onePowerTitle").textContent = t.onePowerTitle;
  $("#onePowerHint").textContent = t.onePowerHint;
  $("#oneGivesTitle").textContent = t.oneGivesTitle;
  $("#compareMore").textContent = t.compareMore;
  $("#saveA").textContent = t.saveA;
  $("#saveB").textContent = t.saveB;
  $("#menuNote").textContent = "Covers all differences, whatever filters are on below.";
  for (const r of $$("input[name=kind]")) r.checked = r.value === state.kind;
}

/**
 * Look at another kind: both picks, the files and the results go (the same as a changed pick: `resetFilters` and `cancelRun`),
 * and the list of the new kind is read. Both sides are always the same kind.
 */
function setKind(kind) {
  if (kind === state.kind) return;
  state.kind = kind;
  cancelRun();
  for (const side of ["a", "b"]) {
    Object.assign(state.sides[side], { psgId: "", label: "", snapshot: null, fileName: null, groupName: "" });
    $(`.snap[data-side="${side}"]`).value = "";
    combos[side].input.value = "";
    renderChosen(side);
  }
  clearResults();
  state.psgs = [];
  state.loading = !DEMO && !!state.api && !state.lists[kind];
  showError("");
  applyKindTexts();
  updateCompareButton();
  if (DEMO) loadDemo(); else loadList();
}

for (const side of ["a", "b"]) setupCombo(side);

for (const input of $$(".snap")) {
  input.addEventListener("change", async (e) => {
    const side = input.dataset.side;
    const file = e.target.files[0];
    if (!file) return;
    try {
      const snap = validateSnapshot(JSON.parse(await file.text()));
      const fileKind = kindOf(snap);
      dropHiddenPicks();
      if (fileKind !== state.kind) {
        // A file of another kind: if the other side holds something, it is two different kinds and nothing changes; if it is empty, look at the file's kind.
        const other = side === "a" ? "b" : "a";
        if (state.sides[other].snapshot || state.sides[other].psgId) {
          showError(pageTexts(fileKind).kindClash(fileKind, state.kind));
          input.value = "";
          return;
        }
        setKind(fileKind);
      }
      changeSide(side, () => Object.assign(state.sides[side], { snapshot: snap, fileName: file.name, psgId: "", label: "", groupName: "" }));
      combos[side].input.value = "";
      showError("");
    } catch (err) {
      showError(T().notAFile(file.name), err.message);
      input.value = "";
    }
    renderChosen(side);
    updateCompareButton();
  });
}

// ---------- comparing ----------

/** The org and group API name each side points at, before anything is read. */
function sideIdentity(side) {
  const s = state.sides[side];
  if (s.fileName && s.snapshot) return { org: s.snapshot.org, developerName: s.snapshot.psg.developerName, live: false, kind: kindOf(s.snapshot), id: s.snapshot.psg.id };
  return { org: state.org, developerName: s.groupName, live: true, kind: state.kind, id: s.psgId };
}

function sameGroupPicked() {
  return sameGroupOnBothSides(sideIdentity("a"), sideIdentity("b"));
}

/** Compare two groups, or show what one group gives (whichever boxes are filled in). Both are read again every time, so the answer is the org's now. */
async function runCompare() {
  if (state.running) return; // one read at a time
  dropHiddenPicks();
  const run = ++state.run;
  const live = () => run === state.run; // false once a pick changed while this read was going
  state.running = true;
  showError("");
  $("#compare").disabled = true;
  try {
    const sides = filledSides();
    if (!sides.length) throw Object.assign(new Error(T().chooseFirst), { plain: true });
    const one = sides.length === 1;
    if (!one && sameGroupPicked()) {
      clearResults();
      setProgress("");
      showError(T().sameNote);
      return;
    }
    // Read the groups at the same time.
    const steps = stepsOf();
    const kind = state.kind;
    const reading = sides.filter((side) => !(state.sides[side].fileName || DEMO));
    const snaps = Object.fromEntries(sides.map((side) => [side, state.sides[side].snapshot]));
    const at = Object.fromEntries(reading.map((side) => [side, 0])); // step each group is on (0 = not started)
    const show = () => {
      const n = Math.min(steps.length, Math.max(1, Math.min(...Object.values(at))));
      const done = Object.values(at).reduce((x, y) => x + Math.max(0, y - 1), 0) / (reading.length * steps.length);
      setProgress(`Step ${n} of ${steps.length}: ${stepWords(n - 1, one)}…`, done);
    };
    if (reading.length) { setProgress("Starting…", 0); }
    await Promise.all(reading.map(async (side) => {
      const s = state.sides[side];
      // The answer goes in a local map: a run that was cancelled must not put its group on a side that now holds another pick.
      const options = {
        org: state.org,
        progress: (t) => {
          if (!live()) return;
          const i = steps.findIndex(([text]) => text === t);
          if (i >= 0) at[side] = i + 1;
          show();
        },
      };
      snaps[side] = await (kind === "group" ? takeSnapshot(state.api, s.psgId, options) : takeKindSnapshot(state.api, kind, s.psgId, options));
      at[side] = steps.length + 1;
    }));
    if (!live()) return;
    for (const side of reading) state.sides[side].snapshot = snaps[side];
    if (one) {
      state.result = null;
      state.one = oneGroup(snaps[sides[0]]);
      state.oneSide = sides[0];
    } else {
      state.one = null;
      state.result = compareSnapshots(snaps.a, snaps.b);
    }
    resetFilters();
    state.allRisks = { a: false, b: false };
    state.fieldMode = "auto";
    state.toggled = new Set();
    state.sort = {};
    if (reading.length) {
      // Show the last step with a full bar for a moment before the result replaces it.
      setProgress(`Step ${steps.length} of ${steps.length}: ${stepWords(steps.length - 1, one)}…`, 1);
      await new Promise((resolve) => setTimeout(resolve, 400));
      if (!live()) return;
    }
    state.running = false;
    setProgress("");
    if (one) renderOne(); else { state.tab = "overview"; renderResult(); }
  } catch (e) {
    if (!live()) return; // a late error of a cancelled read is dropped
    setProgress("");
    showFailure(e);
  } finally {
    if (live()) { state.running = false; state.run++; updateCompareButton(); } // run++: a read of the other side still going has no say any more
  }
}

$("#compare").addEventListener("click", runCompare);
$("#removeB").addEventListener("click", () => { clearSide("b"); combos.b.skipOpen = true; combos.b.input.focus(); });

// ---------- results ----------

const TAB_ORDER = ["overview", "userPermissions", "customPermissions", "objectPermissions", "fieldPermissions", "setupAccess", "tabs", "components"];
/** The tabs of the kind on show: What's inside is only for groups. */
const tabOrder = () => (isOne() ? oneAreasOf(state.kind) : isGroupKind(state.kind) ? TAB_ORDER : TAB_ORDER.filter((k) => k !== "components"));

const num = (n) => n.toLocaleString("en-US");

function who(side) {
  const s = state.result[side];
  const a = s.assignments;
  return [
    el("div", { class: "who-name", text: nameOf(side) }),
    el("div", { class: "who-sub", text: a ? `${a.active} active user${a.active === 1 ? "" : "s"} assigned` : "" }),
  ];
}

/** The filters the lists and the CSV share. */
const filters = () => ({ show: state.show, search: state.search, narrow: state.narrow, powerful: state.powerful, from: isOne() ? state.from : "" });

/** The narrowing a list starts with: the Tabs list of one group starts on the tabs people get (hidden ones are a choice away). */
const startNarrow = (k) => (isOne() && k === "tabs" ? TABS_GIVEN : "");

/** Show or hide the parts that belong to a comparison (`cmp-only`) or to one group (`one-only`). */
function setView(kind) {
  for (const n of $$(".cmp-only")) n.hidden = kind !== "compare";
  for (const n of $$(".one-only")) n.hidden = kind !== "one";
}

function resetFilters() {
  state.show = "diff";
  state.search = "";
  state.from = "";
  state.narrow = startNarrow(state.tab);
  state.powerful = false;
  $("#search").value = "";
}

function renderResult() {
  const r = state.result;
  setView("compare");
  $("#saveA").hidden = false;
  $("#saveB").hidden = false;
  $("#menuNote").textContent = "Covers all differences, whatever filters are on below.";
  $("#results").hidden = false;
  $("#whoA").replaceChildren(...who("a"));
  $("#whoB").replaceChildren(...who("b"));
  const verdict = r.highlights.find((h) => h.kind === "verdict");
  $("#verdict").textContent = verdict?.text || "";
  $("#verdict").className = `verdict ${verdict?.level || ""}`;
  $("#verdictNote").textContent = verdict?.detail || "";
  $("#saveA").textContent = r.a.psg.label ? T().saveNamed(nameOf("a")) : T().saveA;
  $("#saveB").textContent = r.b.psg.label ? T().saveNamed(nameOf("b")) : T().saveB;

  renderExtra();
  renderRisks();

  const notes = r.highlights.filter((h) => h.kind === "note");
  $("#notesPanel").hidden = !notes.length;
  $("#notesTitle").textContent = `Notes (${notes.length})`;
  $("#warnAlert").hidden = !notes.some((h) => h.level === "warn");
  $("#notes").replaceChildren(...notes.map((h) => el("li", { class: h.level, text: h.text })));

  renderTabs();
  renderTable();
  afterRender();
}

/** "What each group has extra": Area | first group | second group. Each side's box opens that list, filtered to exactly those rows. */
function renderExtra() {
  const A = nameOf("a");
  const B = nameOf("b");
  const head = el("tr", {}, el("th", { scope: "col", text: "Area" }),
    el("th", { scope: "col", class: "who-a" }, el("span", { class: "dot a" }), A),
    el("th", { scope: "col", class: "who-b" }, el("span", { class: "dot b" }), B));
  const areas = areaSummary(state.result);
  const firstInside = areas.findIndex((x) => !x.counted);
  const rows = areas.map((area, index) => {
    const open = (side) => goTo(area.key, { show: side, narrow: area.narrow });
    const areaCell = el("th", { scope: "row", class: "area" },
      el("div", { class: "area-name", text: area.title }),
      el("div", { class: "sub", title: `${A} ${num(area.totals.a)}, ${B} ${num(area.totals.b)}`, text: `${num(area.totals.a)} vs ${num(area.totals.b)}` }),
      area.same ? el("div", { class: "same", text: "✓ Same in both" }) : null,
      area.neither ? el("button", {
        class: "link neither", "aria-label": `${area.title}: ${num(area.neither)} set up differently. Show them`,
        text: `${num(area.neither)} set up differently`, onclick: () => goTo(area.key, { show: "neither", narrow: area.narrow }),
      }) : null,
      area.counted ? null : el("div", { class: "sub", text: "Not counted in the sentence above." }));
    const cell = (side) => {
      const c = area[side];
      const name = side === "a" ? A : B;
      const info = cellInfo(area, side, name);
      const who = el("span", { class: `extra-who who-${side}`, text: name });
      const removed = area.part === "muted"; // removed by muting: those people have less, so no side colour
      const tone = removed ? "lost" : side;
      if (!c.count) return el("td", { class: `extra ${tone} none` }, who, el("span", { class: "quiet", text: info.empty }));
      return el("td", { class: `extra ${tone}` }, el("button", {
        class: "extra-btn", "aria-label": info.label, onclick: () => open(side),
      }, who, el("b", { class: "extra-n", text: info.headline }),
      el("span", { class: "extra-list" }, c.items.map((i) => el("span", { class: `extra-item${i.powerful ? " power" : ""}`, text: i.text }))),
      c.more ? el("span", { class: "extra-more", text: `and ${num(c.more)} more` }) : null));
    };
    return el("tr", { class: area.counted ? "" : `inside${index === firstInside ? " first" : ""}` }, areaCell, cell("a"), cell("b"));
  });
  $("#extraTable").replaceChildren(el("table", { class: "extra-table" }, el("thead", {}, head), el("tbody", {}, rows)));
}

/** "Powerful access that only one group has": a block per group that has some, then one quiet line for the rest. */
function renderRisks() {
  const p = powerfulAccess(state.result);
  const blocks = ["a", "b"].map((side) => {
    const g = p[side];
    if (!g.items.length) return null;
    const open = state.allRisks[side];
    const shown = open ? g.items : g.items.slice(0, RISKS_SHOWN);
    const hidden = g.items.length - RISKS_SHOWN;
    const items = shown.map((i) => el("li", {},
      el("b", { text: i.name }), " ", i.does,
      i.link ? [" ", el("button", {
        class: "link", text: "Show these objects", "aria-label": `Show the ${num(i.count)} ${i.count === 1 ? "object" : "objects"} in the Objects list`,
        onclick: () => goTo("objectPermissions", i.link),
      })] : null));
    return el("section", { class: "risk-group" },
      el("h3", { class: `risk-head who-${side}`, text: `Only ${g.name} has:` }),
      el("ul", { class: "risks" }, ...items),
      hidden > 0 ? el("button", {
        class: "link more-risks", "data-side": side,
        text: open ? "Show fewer" : `Show ${num(hidden)} more`,
        onclick: () => {
          state.allRisks[side] = !open;
          renderRisks();
          $$("button.more-risks").find((b) => b.dataset.side === side)?.focus();
        },
      }) : null);
  });
  $("#riskGroups").replaceChildren(...[...blocks, p.quiet ? el("p", { class: "quiet-line", text: p.quiet }) : null].filter(Boolean));
}

/** Open a list from the panels above it: only the given rows, nothing else narrowed, and scroll to it. */
function goTo(k, { show, narrow = "" }) {
  state.tab = k;
  state.show = show || "diff";
  state.search = "";
  state.from = ""; // the boxes count everything, so the list they open is not narrowed to one permission set
  state.narrow = narrow || startNarrow(k);
  state.powerful = false;
  state.fieldMode = "auto";
  state.toggled = new Set();
  $("#search").value = "";
  renderTabs();
  renderTable();
  $("#detail").scrollIntoView({ behavior: "smooth", block: "start" });
}

/** Switch tab by hand: the search and the Show choice stay, the narrowing and "Powerful only" start again. */
function openTab(k) {
  state.tab = k;
  state.narrow = startNarrow(k);
  state.powerful = false;
  state.fieldMode = "auto";
  state.toggled = new Set();
  renderTabs();
  renderTable();
}

function renderTabs() {
  const searching = !!state.search.trim();
  const order = tabOrder();
  $("#tabs").replaceChildren(...order.map((k) => {
    const n = k === "overview" ? 0 : isOne() ? oneTabCount(state.one, k, state.search, state.from) : tabCount(state.result, k, { show: state.show, search: state.search });
    const word = searching ? `${num(n)} ${n === 1 ? "match" : "matches"}` : isOne() ? `${num(n)} ${n === 1 ? "item" : "items"}` : `${num(n)} ${n === 1 ? "difference" : "differences"}`;
    const title = isOne() ? ONE_TITLES[k] : SECTION_TITLES[k];
    return el("button", { role: "tab", "aria-selected": String(state.tab === k), "aria-label": k === "overview" ? null : `${title}, ${word}`, onclick: () => openTab(k) },
      title, k === "overview" ? null : el("span", { class: `n${n ? "" : " zero"}`, title: word, text: String(n) }));
  }));
  $("#help").textContent = (isOne() ? (state.tab === "components" ? ONE_HELP.components : ONE_HELP[state.tab]) : sectionHelp(state.tab, state.kind)) || "";
}

/** The Show choice, the narrow select and "Powerful only" for the open tab; Summary has the search only. */
function renderControls() {
  const k = state.tab;
  const plain = k === "overview";
  $("#showWrap").hidden = plain || isOne(); // one group: every row is something it gives, so there is nothing to choose
  $("#powerWrap").hidden = plain || !(k === "userPermissions" || k === "objectPermissions");
  const kind = plain ? null : isOne() && k === "tabs" ? "setting" : narrowKind(k);
  const rows = rowsOf(k);
  if (!plain && !isOne()) {
    const counts = showCounts(rows, k, { search: state.search, narrow: state.narrow, powerful: state.powerful });
    const modes = [...SHOW_MODES, ...(counts.neither || state.show === "neither" ? ["neither"] : [])];
    $("#showSel").replaceChildren(...modes.map((m) => el("option", { value: m, text: `${showLabel(m, k, nameOf("a"), nameOf("b"))} (${num(counts[m])})` })));
    $("#showSel").value = state.show;
  }
  const f = { show: state.show, search: state.search, powerful: state.powerful, narrow: state.narrow, from: isOne() ? state.from : "" };
  // One group with Comes from: pick one permission set inside it (each counted in this list, under the other filters).
  const fromOpts = isOne() ? oneFromOptions(state.one, k, f) : [];
  $("#fromWrap").hidden = !fromOpts.length;
  if (fromOpts.length) {
    $("#fromSel").replaceChildren(el("option", { value: "", text: "Any permission set" }), ...fromOpts.map((o) => el("option", { value: o.value, text: `${o.label} (${num(o.count)})` })));
    $("#fromSel").value = state.from;
  }
  const opts = !kind ? [] : isOne() ? oneNarrowOptions(state.one, k, f) : narrowOptions(rows, k, f);
  $("#narrowWrap").hidden = !kind || (!opts.length && !state.narrow);
  if (kind) {
    const words = kind === "setting" ? ["Setting", "All tabs"] : NARROW_WORDS[kind];
    $("#narrowLabel").textContent = words[0];
    const opt = (o) => el("option", { value: o.value, text: `${o.label} (${num(o.count)})` });
    // What's inside: permission sets and removed-by-muting kinds in two groups.
    const two = k === "components" && opts.some((o) => o.part === "sets") && opts.some((o) => o.part === "muted");
    $("#narrowSel").replaceChildren(el("option", { value: "", text: words[1] }), ...(two
      ? [["sets", "Permission sets"], ["muted", "Removed by muting"]].map(([part, label]) => el("optgroup", { label }, ...opts.filter((o) => o.part === part).map(opt)))
      : opts.map(opt)));
    $("#narrowSel").value = state.narrow;
  }
  $("#powerOnly").checked = state.powerful;
}


// ---------- one group on its own ----------

/** The top of the one-group result: the group, then the sentence with the totals. */
function renderOneHero() {
  const o = state.one;
  const s = o.snapshot;
  const sets = oneSets(s);
  const fact = (label, ...value) => [el("dt", { text: label }), el("dd", {}, ...value)];
  $("#oneHero").replaceChildren(...[
    el("div", { class: "who one" },
      el("div", { class: "who-name", text: o.name }),
      s.psg.description ? el("div", { class: "who-desc", text: s.psg.description }) : null,
      el("div", { class: "who-sub", text: oneUsers(s) }),
      el("dl", { class: "one-facts" },
        ...(isGroupKind(o.kind) ? [
          ...fact("Status", groupStatus(s.psg.status, { saved: true })),
          ...fact("Permission sets", sets.length ? sets.flatMap((x, i) => [i ? ", " : "", el("span", { text: x.label }), x.license ? el("span", { class: "sub", text: ` (needs ${x.license} license)` }) : null]) : "None"),
        ] : o.kind === "profile"
          ? [...fact("User license", s.psg.userLicense || "Not recorded"), ...fact("User type", s.psg.userType || "Not recorded")]
          : fact("License", s.psg.license || "None")),
        ...(o.mutingSet ? fact("Muting permission set", o.mutingSet) : []),
        ...fact("API name", el("span", { class: "api", text: s.psg.developerName || "Not recorded" })))),
    el("p", { class: "verdict", text: oneSentence(o) }),
  ].filter(Boolean));
}

/** "What this group gives": one row per area; a click opens that list with exactly the rows counted. */
function renderOneGives() {
  const head = el("tr", {}, el("th", { scope: "col", text: "Area" }), el("th", { scope: "col", text: T().oneGivesCol }));
  const areas = oneAreaSummary(state.one);
  const rows = areas.map((area, index) => {
    const label = `${area.title}: ${num(area.count)}${area.count === 1 ? " item" : " items"}. Show them`;
    const first = area.key === "components" && area.part === "sets";
    const cell = !area.count
      ? el("td", { class: "extra none" }, el("span", { class: "quiet", text: "None" }))
      : el("td", { class: "extra one" }, el("button", { class: "extra-btn", "aria-label": label, onclick: () => goTo(area.key, { narrow: area.narrow }) },
        el("b", { class: "extra-n", text: num(area.count) }),
        el("span", { class: "extra-list" }, area.items.map((i) => el("span", { class: `extra-item${i.powerful ? " power" : ""}`, text: i.text }))),
        area.more ? el("span", { class: "extra-more", text: `and ${num(area.more)} more` }) : null));
    return el("tr", { class: area.key === "components" ? `inside${first ? " first" : ""}` : "" }, el("th", { scope: "row", class: "area" }, el("div", { class: "area-name", text: area.title })), cell);
  });
  $("#oneGivesTable").replaceChildren(el("table", { class: "extra-table one" }, el("thead", {}, head), el("tbody", {}, rows)));
}

/** "Powerful access this group gives", or one quiet line. */
function renderOnePower() {
  const p = onePowerful(state.one);
  if (!p.items.length) {
    $("#onePowerList").replaceChildren(el("p", { class: "quiet-line", text: p.quiet }));
    return;
  }
  const open = state.allRisks.a;
  const shown = open ? p.items : p.items.slice(0, RISKS_SHOWN);
  const hidden = p.items.length - RISKS_SHOWN;
  const items = shown.map((i) => el("li", {},
    el("b", { text: i.name }), " ", i.does,
    i.link ? [" ", el("button", {
      class: "link", text: "Show these objects", "aria-label": `Show the ${num(i.count)} ${i.count === 1 ? "object" : "objects"} in the Objects list`,
      onclick: () => goTo("objectPermissions", i.link),
    })] : null));
  const more = hidden > 0 ? el("button", {
    class: "link more-risks", "data-side": "a", text: open ? "Show fewer" : `Show ${num(hidden)} more`,
    onclick: () => { state.allRisks.a = !open; renderOnePower(); $("button.more-risks")?.focus(); },
  }) : null;
  $("#onePowerList").replaceChildren(...[el("ul", { class: "risks" }, ...items), more].filter(Boolean));
}

/** Show one group: the top, the sentence, powerful access, what it gives, then the lists. */
function renderOne() {
  const o = state.one;
  setView("one");
  $("#results").hidden = false;
  $("#saveA").hidden = false;
  $("#saveB").hidden = true;
  $("#saveA").textContent = T().saveNamed(o.name);
  $("#menuNote").textContent = T().menuNoteOne;
  renderOneHero();
  renderOnePower();
  renderOneGives();
  // Open on the first list that has something in it.
  const counts = { userPermissions: o.counts.userPermissions, customPermissions: o.counts.customPermissions, objectPermissions: o.counts.objectPermissions, fieldPermissions: o.counts.fieldPermissions, setupAccess: o.counts.setupAccess, tabs: o.counts.tabs };
  state.tab = oneAreasOf(o.kind).find((k) => counts[k]) || (isGroupKind(o.kind) ? "components" : "userPermissions");
  state.from = ""; // another group has other permission sets
  state.narrow = startNarrow(state.tab);
  const notes = o.notes;
  $("#notesPanel").hidden = !notes.length;
  $("#notesTitle").textContent = `Notes (${notes.length})`;
  $("#warnAlert").hidden = !notes.some((n) => n.level === "warn");
  $("#notes").replaceChildren(...notes.map((n) => el("li", { class: n.level, text: n.text })));
  renderTabs();
  renderTable();
  afterRender();
}

/** "Compare with another group": focus goes to the box that is still empty (the second box), or to its saved file when there is no org. */
function compareWithAnother() {
  const side = state.oneSide === "a" ? "b" : "a";
  $(".picker[data-side=\"" + side + "\"]").scrollIntoView({ behavior: "smooth", block: "center" });
  if ($$(".org-only")[0]?.hidden) {
    $(".files").open = true;
    $(`.snap[data-side="${side}"]`).focus();
  } else {
    combos[side].input.focus();
  }
}
$("#compareMore").addEventListener("click", compareWithAnother);

// ---------- the list ----------

const YES = "✓";
const NO = "—";
const NONE = "No access";

function statusChip(r) {
  if (r.status === "same") return el("span", { class: "chip same", text: "Same" });
  const tabText = tabDiffText(r, nameOf("a"), nameOf("b"));
  if (tabText) return el("span", { class: "chip d", text: tabText });
  if (r.status === "differ" && r.more) {
    return el("span", { class: `chip d more-${r.more}`, text: `Different: ${nameOf(r.more)} has more` });
  }
  const cls = { onlyA: "a", onlyB: "b", differ: "d" }[r.status];
  return el("span", { class: `chip ${cls}`, text: statusText(r.status, nameOf("a"), nameOf("b")) });
}

function itemCell(r) {
  return el("td", { class: "item" },
    el("span", { text: r.label }),
    r.highRisk ? el("span", { class: "risk-tag", text: "Powerful" }) : null,
    r.highRisk && HIGH_RISK_DOES[r.key] ? el("div", { class: "does", text: HIGH_RISK_DOES[r.key] }) : null,
    r.description ? el("div", { class: "does", text: r.description }) : null, // a custom permission's own description from the org
    state.showApi && r.key ? el("div", { class: "api", text: r.key }) : null);
}

/** Summary tab first cell: the row name and, for a row that differs, a label (who has more, or "Different"; none on Name, API name and Description). The label is real text set apart by a space; it lines up at the right and wraps under the name when narrow. */
function summaryItemCell(r) {
  const { text, side } = summaryInfo(r, nameOf("a"), nameOf("b"));
  if (!text) return el("td", { class: "item", text: r.label });
  return el("td", { class: "item" },
    el("div", { class: "sumitem" }, el("span", { text: r.label }), " ", el("span", { class: `chip d${side ? ` more-${side}` : ""}`, text })));
}

/**
 * One value cell. `sub` is secondary text such as "needs Salesforce license". `none` is the text for "not in this group": "—" for yes/no columns,
 * "No access" where rights or settings are shown. `mark` ({ side, tint, extra, bold }) tints the cell of the group that has extra
 * (never the only sign: the Difference column says it too) and, for Objects and Fields, prints the extra rights in bold.
 */
function access(v, sub = "", none = NO, mark = null, from = null, noneSub = "") {
  const extra = sub ? el("span", { class: "sub", text: ` · ${sub}` }) : null;
  const src = fromLine(from);
  const tint = mark?.tint ? ` x-${mark.side}` : "";
  const bold = (text) => (mark?.tint && mark.bold ? el("span", { class: `xr xr-${mark.side}`, text }) : text);
  if (v === null || v === false || v === undefined || (Array.isArray(v) && !v.length) || v === "No access") {
    return el("td", { class: `no${tint}` }, none, noneSub ? el("span", { class: "sub", text: ` · ${noneSub}` }) : null);
  }
  if (v === true) return el("td", { class: `yes${tint}` }, YES, src);
  if (Array.isArray(v)) {
    const parts = v.flatMap((f, i) => {
      const word = FLAG_LABELS[f] || f;
      const isExtra = mark?.tint && (mark.extra || []).includes(f);
      return [i ? ", " : null, isExtra ? el("span", { class: `xr xr-${mark.side}`, text: word }) : word];
    });
    return el("td", { class: tint.trim() }, ...parts, src);
  }
  return el("td", { class: `${/^Removed|removed$/.test(v) ? "removed" : ""}${tint}`.trim() }, bold(String(v)), extra, src);
}

/**
 * The text of "Comes from" with the long list folded: three permission sets, then "and N more" as a small button that
 * opens the whole list in this cell only ("Show fewer" closes it). The part saying which set could not be told is
 * never folded away.
 */
function foldBox(f, cls, prefix = "") {
  const box = el("div", { class: cls });
  const tail = f.unknown ? `. ${f.unknown}` : "";
  const draw = (open, refocus) => {
    const btn = el("button", {
      type: "button", class: "link from-toggle", "aria-expanded": String(open),
      "aria-label": open ? "Show fewer permission sets" : `${num(f.more)} more permission sets: show the full list`,
      text: open ? "Show fewer" : `${num(f.more)} more`,
      onclick: () => draw(!open, true),
    });
    box.replaceChildren(...(open ? [`${prefix}${f.all}${tail} `, btn] : [`${prefix}${f.head} and `, btn, tail]).filter((x) => x !== ""));
    if (refocus) btn.focus({ preventScroll: true });
  };
  draw(false, false);
  return box;
}

/** The quiet second line of a group's cell: which permission set inside the group gives it ({ text, short, found, unknown, fold } from compare-groups-sources.js). */
function fromLine(from) {
  if (!from || !(from.text || from.short)) return null;
  const cls = `from${from.unknown ? " unknown" : ""}`;
  if (!from.fold || !from.found) return el("div", { class: cls, title: from.text, text: from.found ? `From ${from.short}` : from.short });
  return foldBox(from.fold, cls, "From ");
}

/** The `mark` for one side of a row: tinted when `extraOf` says that group has extra. */
function markOf(r, side, bold = false) {
  // Removed by muting: those people have less, so the row is not tinted as "has extra".
  return { side, tint: r.part !== "muted" && extraOf(state.tab, r)[side], extra: side === "a" ? r.aExtra : r.bExtra, bold };
}

function diffCell(r) {
  const parts = [];
  const words = (list) => list.map((f) => FLAG_LABELS[f] || f).join(", ");
  if (r.aExtra?.length) parts.push(el("div", { class: "extra-a", text: `Only ${nameOf("a")}: ${words(r.aExtra)}` }));
  if (r.bExtra?.length) parts.push(el("div", { class: "extra-b", text: `Only ${nameOf("b")}: ${words(r.bExtra)}` }));
  return el("td", { class: "diff" }, parts.length ? parts : statusChip(r));
}

const diffTd = (r) => el("td", { class: "diff" }, statusChip(r));
const blank = (v) => (v === "" || v === null || v === undefined ? "—" : String(v));

/** Column heads ({ id, node }; no id = not sortable) and a row builder for the list on screen. `part` is "sets" or "muted" for What's inside. */
function columns(part) {
  const A = nameOf("a");
  const B = nameOf("b");
  const h = (id, node) => ({ id, node });
  const dotA = () => el("span", {}, el("span", { class: "dot a" }), A);
  const dotB = () => el("span", {}, el("span", { class: "dot b" }), B);
  const headA = h("a", dotA());
  const headB = h("b", dotB());
  const diff = h("diff", "Difference");
  const legacy = state.result.mutedLegacy;
  switch (state.tab) {
    case "overview":
      return { head: [h(null, ""), h(null, dotA()), h(null, dotB())], row: (r) => [summaryItemCell(r), el("td", { text: blank(r.a) }), el("td", { text: blank(r.b) })] };
    case "objectPermissions":
      return { head: [h("item", "Object"), headA, headB, diff], row: (r) => [itemCell(r), access(r.a, "", NONE, markOf(r, "a"), r.aFrom), access(r.b, "", NONE, markOf(r, "b"), r.bFrom), diffCell(r)] };
    case "fieldPermissions": // grouped under object headers, so no Object column
      return { head: [h("item", "Field"), headA, headB, diff], row: (r) => [itemCell(r), access(r.a, "", NONE, markOf(r, "a", true), r.aFrom), access(r.b, "", NONE, markOf(r, "b", true), r.bFrom), diffTd(r)] };
    case "setupAccess":
      return { head: [h("type", "Type"), h("item", "Name"), headA, headB, diff], row: (r) => [el("td", { class: "grp", text: r.group }), itemCell(r), access(r.a, "", NO, markOf(r, "a"), r.aFrom, r.aSub), access(r.b, "", NO, markOf(r, "b"), r.bFrom, r.bSub), diffTd(r)] };
    case "components":
      if (part === "muted") {
        const may = (side) => (legacy[side] ? "not confirmed, older saved file" : "");
        return { part, head: [h("type", "Type"), h("item", "Name"), headA, headB, diff], row: (r) => [el("td", { class: "grp", text: r.kind }), itemCell(r), access(r.a, may("a"), NO, markOf(r, "a"), r.aFrom), access(r.b, may("b"), NO, markOf(r, "b"), r.bFrom), diffTd(r)] };
      }
      return { part, head: [h("type", "Type"), h("item", "Permission set"), headA, headB, diff], row: (r) => [el("td", { class: "grp", text: r.group }), itemCell(r), access(r.a, r.aSub, NO, markOf(r, "a")), access(r.b, r.bSub, NO, markOf(r, "b")), diffTd(r)] };
    default:
      return state.tab === "tabs"
        ? { head: [h("item", "Tab"), headA, headB, diff], row: (r) => [itemCell(r), access(r.a, "", NONE, markOf(r, "a"), r.aFrom), access(r.b, "", NONE, markOf(r, "b"), r.bFrom), diffTd(r)] }
        : { head: [h("item", state.tab === "customPermissions" ? "Custom permission" : "Permission"), headA, headB, diff], row: (r) => [itemCell(r), access(r.a, "", NO, markOf(r, "a"), r.aFrom, r.aSub), access(r.b, "", NO, markOf(r, "b"), r.bFrom, r.bSub), diffTd(r)] };
  }
}


/** Columns and row builder of the open list for one group: item, what it allows, Comes from. */
function oneColumns(part) {
  const h = (id, node) => ({ id, node });
  const showFrom = state.one.sourcesState === "ok";
  const from = showFrom ? [h("from", "Comes from")] : [];
  // The "Comes from" label is only shown on a narrow screen, where the cell sits under "what it allows" (see the CSS).
  const fromTd = (r) => el("td", { class: `from-cell${r.fromUnknown ? " unknown" : ""}` },
    el("span", { class: "from-label", text: "Comes from: " }),
    r.fromFold && r.fromText ? foldBox({ ...r.fromFold, unknown: r.fromFold.unknown || "" }, "from-text") : el("span", { class: "from-text", text: r.fromText || "—" }),
    // Objects and fields with a permission set picked: the rights that set gives (the group may have more from others).
    state.from && (state.tab === "objectPermissions" || state.tab === "fieldPermissions") && r.fromRights?.[state.from]?.length
      ? el("div", { class: "from-picked", text: `${oneFromName(state.one, state.from)} gives: ${r.fromRights[state.from].join(", ")}` }) : null);
  const tail = (r) => (showFrom ? [fromTd(r)] : []);
  const tick = (r) => access(r.a, "", NO);
  switch (state.tab) {
    case "objectPermissions":
      return { head: [h("item", "Object"), h("a", "What it allows"), ...from], row: (r) => [itemCell(r), access(r.a, "", NONE), ...tail(r)] };
    case "fieldPermissions": // grouped under object headers, so no Object column
      return { head: [h("item", "Field"), h("a", "What it allows"), ...from], row: (r) => [itemCell(r), access(r.a, "", NONE), ...tail(r)] };
    case "setupAccess":
      return { head: [h("type", "Type"), h("item", "Name"), h("a", "Given"), ...from], row: (r) => [el("td", { class: "grp", text: r.group }), itemCell(r), tick(r), ...tail(r)] };
    case "tabs":
      return { head: [h("item", "Tab"), h("a", "Setting"), ...from], row: (r) => [itemCell(r), access(r.a, "", NONE), ...tail(r)] };
    case "components":
      if (part === "muted") {
        const old = (r) => (r.legacy ? "not confirmed, older saved file" : "");
        return { part, head: [h("type", "Type"), h("item", "Name"), h("a", "What muting takes away"), ...from], row: (r) => [el("td", { class: "grp", text: r.kind }), itemCell(r), access(r.a, old(r), NO), ...tail(r)] };
      }
      return { part, head: [h("item", "Permission set"), h("lic", "License")], row: (r) => [itemCell(r), el("td", { class: "sub", text: r.sub || "—" })] };
    default:
      return { head: [h("item", state.tab === "customPermissions" ? "Custom permission" : "Permission"), h("a", "Given"), ...from], row: (r) => [itemCell(r), tick(r), ...tail(r)] };
  }
}

/** Header row. Sortable heads are buttons: click for A to Z, click again for Z to A. */
function headRow(spec) {
  const cur = state.sort[state.tab];
  return el("tr", {}, spec.head.map((c) => {
    if (!c.id) return el("th", {}, c.node);
    const on = cur && cur.col === c.id;
    const key = `${spec.part || ""}:${c.id}`;
    return el("th", { "aria-sort": on ? (cur.dir === "desc" ? "descending" : "ascending") : "none" },
      el("button", {
        class: "sorthead", "data-key": key,
        title: on && cur.dir === "asc" ? "Sorted A to Z. Click to sort Z to A" : "Click to sort A to Z",
        onclick: () => {
          state.sort[state.tab] = { col: c.id, dir: on && cur.dir === "asc" ? "desc" : "asc" };
          renderTable();
          $$("button.sorthead").find((b) => b.dataset.key === key)?.focus();
        },
      }, c.node, on
        ? el("span", { class: "sortarrow", "aria-hidden": "true", text: cur.dir === "desc" ? "▼" : "▲" })
        // Not sorted yet: always show small up and down triangles so the heading looks sortable.
        : el("span", { class: "sortarrow neutral", "aria-hidden": "true" },
          el("span", { text: "▲" }), el("span", { text: "▼" }))));
  }));
}

/** Rows of the open list as shown: the filters and the sort applied (the same rows the "This list" CSV holds). */
function visibleRows() {
  if (isOne()) return oneShownRows(state.one, state.tab, filters(), state.sort[state.tab]);
  return shownRows(state.result.sections[state.tab], state.tab, filters(), state.sort[state.tab], nameOf("a"), nameOf("b"));
}

/** Is any filter on that changes what the list shows, other than the default "All differences"? */
function filtersOn() {
  if (isOne()) return !!(state.search.trim() || state.powerful || state.from || (state.narrow && state.narrow !== startNarrow(state.tab)));
  return !!(state.search.trim() || state.narrow || state.powerful || (state.tab !== "overview" && state.show !== "diff" && state.show !== "all"));
}

function clearFilters() {
  resetFilters();
  renderTabs();
  renderTable();
}

/** Which filters are on, in words, for an empty list. */
function filterWords() {
  const bits = [];
  if (state.tab !== "overview" && !isOne()) bits.push(`Show: ${showLabel(state.show, state.tab, nameOf("a"), nameOf("b"))}`);
  if (state.search.trim()) bits.push(`search “${state.search.trim()}”`);
  const kind = isOne() && state.tab === "tabs" ? "setting" : narrowKind(state.tab);
  if (state.narrow && kind) {
    const o = (isOne() ? oneNarrowOptions(state.one, state.tab, filters()) : narrowOptions(state.result.sections[state.tab], state.tab, filters())).find((x) => x.value === state.narrow);
    bits.push(`${kind === "setting" ? "Setting" : NARROW_WORDS[kind][0]}: ${o ? o.label : state.narrow}`);
  }
  if (isOne() && state.from) bits.push(`Comes from: ${oneFromName(state.one, state.from)}`);
  if (state.powerful) bits.push("Powerful only");
  return bits;
}

/** What to say when a list is empty: which filters are on, and a way to clear them. */
function emptyNode(total) {
  if (isOne()) {
    if (!total) return el("div", { class: "empty", text: T().emptyOne });
    return el("div", { class: "empty" }, `Nothing to show with these filters (${filterWords().join("; ")}). `, el("button", { class: "link", text: "Clear filters", onclick: clearFilters }));
  }
  const only = state.tab !== "overview" && state.show === "diff" && !state.search.trim() && !state.narrow && !state.powerful;
  if (only && total) return el("div", { class: "empty" }, T().emptyCmp(num(total)));
  if (!total) return el("div", { class: "empty", text: "Nothing here." });
  return el("div", { class: "empty" }, `Nothing to show with these filters (${filterWords().join("; ")}). `, el("button", { class: "link", text: "Clear filters", onclick: clearFilters }));
}

/**
 * The one-group list with a Comes from column is drawn as stacked blocks on a narrow screen (CSS). A table drawn as
 * blocks can lose its table meaning for a screen reader, so the table says what each part is.
 */
function oneFromTable(table, spec) {
  if (!isOne() || !spec.head.some((c) => c.id === "from")) return table;
  table.classList.add("one-from");
  table.setAttribute("role", "table");
  for (const [sel, role] of [["thead, tbody", "rowgroup"], ["tr", "row"], ["th", "columnheader"], ["td", "cell"]]) {
    for (const n of table.querySelectorAll(sel)) n.setAttribute("role", role);
  }
  return table;
}

function plainTable(spec, rows) {
  const body = rows.slice(0, MAX_ROWS).map((r) => el("tr", { class: r.part === "muted" ? `${r.status} muted` : r.status }, spec.row(r)));
  const parts = [oneFromTable(el("table", {}, el("thead", {}, headRow(spec)), el("tbody", {}, body)), spec)];
  if (rows.length > MAX_ROWS) {
    parts.push(el("div", { class: "more", text: `Showing the first ${MAX_ROWS.toLocaleString("en-US")} of ${rows.length.toLocaleString("en-US")}. Search to narrow the list, or download it to see everything.` }));
  }
  return parts;
}

/** Fields: one collapsible block per object, with a count of differences in its header. */
function groupedTable(spec, rows) {
  const groups = [];
  for (const r of rows) {
    const name = r.group || "Other";
    if (!groups.length || groups.at(-1).name !== name) groups.push({ name, rows: [] });
    groups.at(-1).rows.push(r);
  }
  // Searching opens every object so matches are visible; otherwise the default depends on length.
  const base = state.search.trim() ? true : state.fieldMode === "all" ? true : state.fieldMode === "none" ? false : rows.length <= OPEN_BELOW;
  let budget = MAX_ROWS;
  let cut = false;
  const num = (n) => n.toLocaleString("en-US");
  const bodies = groups.map((g) => {
    const open = base !== state.toggled.has(g.name);
    const diffs = g.rows.filter((x) => x.status !== "same").length;
    const d = `${num(diffs)} ${diffs === 1 ? "difference" : "differences"}`;
    const text = isOne() ? `${g.name} — ${num(g.rows.length)} ${g.rows.length === 1 ? "field" : "fields"}`
      : !diffs ? `${g.name} — ${num(g.rows.length)} ${g.rows.length === 1 ? "field" : "fields"}, all the same`
      : state.show === "diff" ? `${g.name} — ${d}` : `${g.name} — ${d} (of ${num(g.rows.length)} ${g.rows.length === 1 ? "field" : "fields"})`;
    const head = el("tr", { class: "objhead" }, el("td", { colspan: spec.head.length },
      el("button", {
        class: "grouphead", "aria-expanded": String(open), title: open ? "Collapse" : "Expand",
        onclick: () => { const y = window.scrollY; state.toggled.has(g.name) ? state.toggled.delete(g.name) : state.toggled.add(g.name); renderTable(); window.scrollTo(0, y); },
      }, el("span", { class: "arrow", text: open ? "▾" : "▸" }), text)));
    const shown = open ? g.rows.slice(0, Math.max(0, budget)) : [];
    budget -= shown.length;
    if (open && shown.length < g.rows.length) cut = true;
    return el("tbody", {}, head, shown.map((r) => el("tr", { class: r.status }, spec.row(r))));
  });
  const parts = [oneFromTable(el("table", { class: "grouped" }, el("thead", {}, headRow(spec)), bodies), spec)];
  if (cut) parts.push(el("div", { class: "more", text: `Showing the first ${num(MAX_ROWS)} rows. Collapse some objects, search, or download the list to see everything.` }));
  return parts;
}

function renderTable() {
  const wrap = $("#table");
  const all = rowsOf(state.tab);
  const cols = (part) => (isOne() ? oneColumns(part) : columns(part));
  $("#listTools").hidden = true;
  renderControls();
  const shown = visibleRows();
  $("#showing").textContent = `Showing ${num(shown.length)} of ${num(all.length)}${isOne() && state.from ? ` · Comes from: ${oneFromName(state.one, state.from)}` : ""}`;
  $("#clearFilters").hidden = !filtersOn();
  $("#filterLine").hidden = state.tab === "overview" && !state.search.trim();
  // A group saved before "Comes from" existed has none: say so once, so the missing column is not read as "nothing comes from anywhere".
  // In a comparison the same is said for the group(s) that lack it, on the lists where Comes from would be (not Summary, not What's inside).
  const gap = isOne() ? null : state.tab === "overview" || state.tab === "components" ? null : sourcesGapLine([[state.result.a, nameOf("a")], [state.result.b, nameOf("b")]]);
  $("#fromNote").hidden = isOne() ? !(state.one.sourcesState !== "ok") || !state.one.notes.some((n) => /Comes from/.test(n.text)) : !gap;
  if (!$("#fromNote").hidden) $("#fromNote").textContent = isOne() ? state.one.notes.find((n) => /Comes from/.test(n.text)).text : gap;
  if (state.tab === "components") {
    const sets = all.filter((r) => r.part === "sets");
    const muted = all.filter((r) => r.part === "muted");
    const part = (title, intro, list, which) => {
      const rows = shown.filter((r) => r.part === which);
      return [
        el("h3", { class: "parttitle", text: title }),
        intro ? el("p", { class: "hint", text: intro }) : null,
        ...(rows.length ? plainTable(cols(which), rows) : [el("div", { class: "empty small" }, list.length ? "Nothing here with the filters on." : "Nothing here.")]),
      ].filter(Boolean);
    };
    const intro = isOne()
      ? `People in this group do not have these, even though a permission set in the group allows them.${state.one.mutingSet ? ` The muting permission set is ${state.one.mutingSet}.` : ""}`
      : mutedIntro(state.result, nameOf("a"), nameOf("b"));
    const setsHelp = isOne() ? "Anyone in the group has everything these allow, minus what the muting permission set removes." : PART_SETS_HELP;
    wrap.replaceChildren(...part(isOne() ? "Permission sets in the group" : PART_SETS, setsHelp, sets, "sets"), ...(muted.length ? part(PART_MUTED, intro, muted, "muted") : []));
    return;
  }
  const rows = shown;
  if (!rows.length) {
    wrap.replaceChildren(emptyNode(all.length));
    return;
  }
  if (state.tab === "fieldPermissions") {
    $("#listTools").hidden = false;
    wrap.replaceChildren(...groupedTable(cols(), rows));
  } else {
    wrap.replaceChildren(...plainTable(cols(), rows));
  }
}

$("#expandAll").addEventListener("click", () => { state.fieldMode = "all"; state.toggled = new Set(); renderTable(); });
$("#collapseAll").addEventListener("click", () => { state.fieldMode = "none"; state.toggled = new Set(); renderTable(); });
$("#search").addEventListener("input", (e) => {
  state.search = e.target.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { if (hasResult()) { renderTabs(); renderTable(); } }, SEARCH_DELAY); // wait for a pause in typing
});
$("#showApi").addEventListener("change", (e) => { state.showApi = e.target.checked; renderTable(); });
$("#showSel").addEventListener("change", (e) => { state.show = e.target.value; renderTabs(); renderTable(); });
$("#narrowSel").addEventListener("change", (e) => { state.narrow = e.target.value; renderTable(); });
$("#fromSel").addEventListener("change", (e) => { state.from = e.target.value; renderTabs(); renderTable(); });
$("#powerOnly").addEventListener("change", (e) => { state.powerful = e.target.checked; renderTable(); });
$("#clearFilters").addEventListener("click", clearFilters);

// ---------- menus ----------

// Two menus (Export report, Download) are <details> elements. Opening one closes the other, a click outside closes both,
// and Escape closes the open one and puts focus back on its button.
const menus = () => $$("details.menu");

function closeMenus({ except = null, focus = false } = {}) {
  for (const m of menus()) {
    if (m === except || !m.open) continue;
    m.open = false;
    if (focus) $("summary", m).focus();
  }
}

for (const m of menus()) m.addEventListener("toggle", () => { if (m.open) closeMenus({ except: m }); });
document.addEventListener("click", (e) => { if (!e.target.closest("details.menu")) closeMenus(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && menus().some((m) => m.open)) { closeMenus({ focus: true }); e.preventDefault(); } });

// ---------- downloads ----------

function download(name, text, type) {
  // Close the menu and give focus back to its button first: the temporary link's own click would reach the document
  // handler above, which closes the menus without focus, and a menu that is already closed is skipped.
  closeMenus({ focus: true });
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const safe = (s) => String(s || "").replace(/[^\w.-]+/g, "_").slice(0, 60);
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");

function baseName() {
  if (isOne()) return `${kindWords(state.kind).file.replace(/ /g, "-")}_${safe(state.one.snapshot.psg.developerName)}_${stamp()}`;
  const { a, b } = state.result;
  const [na, nb] = sideNames(a, b, state.result.kind);
  const same = (a.psg.label || a.psg.developerName) === (b.psg.label || b.psg.developerName); // one name on both sides: the told-apart names make the file name
  return `compare_${safe(same ? na : a.psg.developerName)}_vs_${safe(same ? nb : b.psg.developerName)}_${stamp()}`;
}

// "This list" is exactly what is on screen (the Show choice, search, narrowing and sort applied; collapsed objects included).
$("#csvTab").addEventListener("click", () => download(`${baseName()}_${safe(isOne() ? ONE_TITLES[state.tab] : SECTION_TITLES[state.tab])}.csv`,
  toCsv(isOne() ? oneToRows(state.one, state.tab, { ...filters(), sort: state.sort[state.tab] }) : toRows(state.result, state.tab, { ...filters(), sort: state.sort[state.tab] })), "text/csv"));
$("#csvDiff").addEventListener("click", () => download(`${baseName()}_differences.csv`, toCsv(toRows(state.result, null, { show: "diff", summary: false })), "text/csv"));
$("#csvAll").addEventListener("click", () => download(`${baseName()}_everything.csv`, toCsv(isOne() ? oneToRows(state.one) : toRows(state.result)), "text/csv"));
for (const side of ["a", "b"]) {
  $(`#save${side.toUpperCase()}`).addEventListener("click", () => {
    const s = isOne() ? state.one.snapshot : state.result[side];
    const r = state.result;
    const tell = r && (r.a.psg.label || r.a.psg.developerName) === (r.b.psg.label || r.b.psg.developerName); // one name on both sides: file names say which
    download(`${kindWords(state.kind).filePrefix}_${safe(tell ? nameOf(side) : s.psg.developerName)}_${safe(s.org?.name)}_${stamp()}.json`, JSON.stringify(s, null, 2), "application/json");
  });
}

// ---------- the report ----------

/** What the report says: the whole comparison (never the page's filters), with dates in this browser's time zone. */
function currentReportModel() {
  let timeZone = "UTC";
  try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { /* keep UTC */ }
  if (isOne()) return oneReportModel(state.one, { now: new Date(), timeZone, fromFile: !!state.sides[state.oneSide].fileName });
  return reportModel(state.result, { now: new Date(), timeZone, fromFile: { a: !!state.sides.a.fileName, b: !!state.sides.b.fileName } });
}

/** Print or save as PDF: the report is built into a box on this page, only that box prints, and it is taken away afterwards. */
async function printReport() {
  closeMenus({ focus: true });
  const host = $("#reportHost");
  const note = $("#reportNote");
  const title = document.title;
  const model = currentReportModel();
  const big = model.kind === "one" ? model.total : model.differences;
  if (big > REPORT_BIG) {
    // A made-up pair with 4,200 differences took about 5 seconds to turn into a PDF, so say so before starting.
    note.textContent = model.kind === "one"
      ? `This report has ${num(big)} items, so the print view can take several seconds to appear.`
      : `This report has ${num(big)} differences, so the print view can take several seconds to appear.`;
    note.hidden = false;
    await new Promise((resolve) => setTimeout(resolve, 60)); // let the line show first
  }
  let style = $("#reportStyle");
  if (!style) { style = el("style", { id: "reportStyle" }); style.textContent = REPORT_CSS; document.head.append(style); }
  host.replaceChildren(model.kind === "one" ? buildOneReport(document, model) : buildReport(document, model));
  const done = () => {
    window.removeEventListener("afterprint", done);
    host.replaceChildren();
    note.hidden = true;
    document.body.classList.remove("print-report");
    document.title = title;
    if (document.activeElement === document.body || !document.activeElement) $("summary", $(".report-menu")).focus(); // back on the button, as after Escape
  };
  window.addEventListener("afterprint", done);
  document.title = baseName(); // the name the print dialog suggests for the PDF
  document.body.classList.add("print-report");
  window.print();
}

/** The report as one web page file to send or keep. */
function saveReportFile() {
  const doc = document.implementation.createHTMLDocument("");
  download(`${baseName()}.html`, reportFileText(doc, currentReportModel()), "text/html");
}

$("#reportPrint").addEventListener("click", printReport);
$("#reportHtml").addEventListener("click", saveReportFile);

setView("compare");
applyKindTexts();
updateCompareButton();
for (const r of $$("input[name=kind]")) r.addEventListener("change", (e) => { if (e.target.checked) setKind(e.target.value); });
connect();
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  let manifestVersion = "";
  try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", {
    href: issueUrl({ kind, tool: FEEDBACK_TOOLS.psg, version }), target: "_blank", rel: "noopener noreferrer", text,
  });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
