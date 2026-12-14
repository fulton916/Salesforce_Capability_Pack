// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { searchUsers } from "../../shared/users-read.js";
import { matchUsers, pastedUserId } from "../../shared/users-logic.js";
import { toCsv } from "../../shared/csv.js";
import { readAuditTrail, plainProblem, plainUserSearchProblem } from "./audit-trail-read.js";
import { createPipeline } from "./audit-trail-pipeline.js";
import {
  PERIODS, DEFAULT_PERIOD, CHANGE_TYPES, DEFAULT_TYPE, typeOf, FLOWS_TIP, PAGE_ROWS, FACETS, FACET_TITLES, SEARCH_HINT, NO_SECTION, NO_USER, CHOICES, CHOICE_LABELS,
  PERSON_FACET_HINT, SEARCH_LIMIT_NOTE, STALE_TEXT, ANOTHER_USER_TAG, MAX_HELD, STOPPING_TEXT, buildCoverage, coverageWords, continuationStart, widerSearches, choiceName, earlierChoiceText,
  coverageFits, readFor, personWords, whoLabel, id15, periodBounds, timeZoneName, formatLocal, formatUtc, highlightParts, emptyFilters, facetOptions, facetCountText,
  toggleChoice, hasFilters, filterChips, removeChip, clearFilters, sortEntries, topEntries, sortRanked, topRanked, rankNote, APART_LABEL, timeSpan, partialNote, statusLine, emptyText, progressText, personEmptied, focusAfterSearch,
  BY_HINT, KEEP_DAYS, clearLabel, readLineText, ticketText, shownText, csvRows, matchCounts, readingStatusLine, matchBreakdown, chooseFocus, copyWithFallback, demoRecords, demoManyRecords, demoApi,
} from "./audit-trail-logic.js";
import {
  FLOW_NAMES_TYPE, NOT_RECORDED, FLOW_TIP, FLOW_COLUMNS, compareFlowNames, flowRows, flowRowsOutside, outsideCount, flowOutsideNote, emptyCarriesOutside, peopleNoteApplies, PEOPLE_NOTE, unrecordedCount, flowPersonNote, flowStatusLine, flowReadingLine, flowProgressText, flowPartialNote,
  flowEmptyText, whenWords, whenUtcWords, isBetween, flowTicketText, flowShownText, flowCsvRows, flowWho, flowEvidenceLine, FLOW_PERSON_HINT,
} from "./audit-trail-flownames.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const TZ = timeZoneName();
const DEBOUNCE_MS = 150;
const REFRESH_MS = 250; // while changes arrive, redraw at most this often
const SLICE_MS = 20; // one slice of filtering takes about this long, so the page can answer typing in between
const CLIP_OVER = 200; // a "What changed" text longer than this is clipped, with "Show all"
const FACET_ROWS = 100;
// Demo only: ?demo=1&many=650000 makes that many made-up changes, so a very long list can be tried; ?demo=1&fail=1 loses the connection part way.
const MANY = DEMO ? Math.min(Number.parseInt(params.get("many"), 10) || 0, 2000000) : 0;
const COLUMNS = [["when", "When"], ["who", "Who"], ["section", "Area of Setup"], ["what", "What changed"], ["kind", "Kind of change"]];
/** The page shows flow name changes (the search that is on screen was for that type), not the changes of the audit trail. */
const flowView = () => state.asked?.type === FLOW_NAMES_TYPE;
const columns = () => (flowView() ? FLOW_COLUMNS : COLUMNS);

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
const state = {
  api: null, demo: null, orgName: "",
  keptChoice: null, // the "Which changes" choice made before Flow name changes was chosen (it is brought back with another type)
  choice: "by", // which changes to find for the picked person (the person itself is `filters.who.person`)
  entries: [], total: null, cov: null, ctx: null, cover: null, // what was found, and what it was asked for
  control: null, run: 0, reading: false, readQuery: null, readSig: "", was: "", asked: null, bounds: null, startedAt: 0, // readQuery, readSig, was: what the changes held were asked for

  flow: { key: "", rows: [], outside: [] }, // flow name changes: the changes found inside the period, made again from the changes held when they change
  groups: null, // {together, apart} when the words box has two or more words: the words together, in order, are listed first
  pipe: createPipeline(),
  filters: emptyFilters(), shown: [], base: [], rows: [], people: new Map(), counts: null, parsed: { include: [], exclude: [] },
  sort: { key: "when", dir: "desc" }, drawn: PAGE_ROWS, openSeq: null,
  facetFind: { section: "", kind: "", person: "" }, facetShow: { section: FACET_ROWS, kind: FACET_ROWS, person: FACET_ROWS },
};

function showError(msg, raw, boxSel = "#error") {
  const box = $(boxSel);
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}

const nf = (n) => Number(n).toLocaleString("en-US");
const hl = (text) => highlightParts(text, state.parsed).map((p) => (p.hit ? el("mark", { text: p.text }) : document.createTextNode(p.text)));
const focusKeys = (container) => [...container.querySelectorAll("[data-fk]")];

/**
 * Rebuild a part of the page and keep the keyboard on the same control (found by its data-fk), or on a sensible neighbour
 * (see chooseFocus), else on `fallback`. Does nothing special when the focus was not inside `container`.
 */
function keepFocus(container, rebuild, { prefer = null, fallback = null } = {}) {
  const a = document.activeElement;
  const had = a && a !== container && container.contains(a) && a.hasAttribute("data-fk");
  const before = had ? focusKeys(container).map((n) => n.getAttribute("data-fk")) : [];
  const key = had ? a.getAttribute("data-fk") : null;
  rebuild();
  if (!had) return;
  const nodes = focusKeys(container);
  const want = chooseFocus(before, nodes.map((n) => n.getAttribute("data-fk")), key, prefer);
  const target = (want !== null && nodes.find((n) => n.getAttribute("data-fk") === want)) || fallback;
  if (target && !target.hidden) target.focus({ preventScroll: true });
}

/** "Which changes" does not apply to flow name changes (only changes made by the person are listed), so its box is hidden for them. */
const flowLocked = () => $("#type").value === FLOW_NAMES_TYPE; // the Person box follows the type chosen in the box now
/** The progress line while it searches (flow name changes count name changes). */
const progress = (o) => (flowView() ? flowProgressText(o) : progressText(o));
/** True when the period chosen is wholly older than the 180 days Salesforce keeps. */
const periodOldAll = () => { const to = state.bounds?.to; return !!to && to.getTime() <= state.startedAt - KEEP_DAYS * 86400000; };

/** The list the filtering goes through: the changes held, or for flow name changes the name changes found in them (made again when the held changes or the search change). */
function sourceList() {
  if (!flowView()) return state.entries;
  const complete = !state.reading && state.cov?.status === "complete";
  const key = `${state.run}|${state.entries.length}|${complete}`;
  if (state.flow.key !== key) {
    const b = state.bounds;
    const period = { fromMs: b?.from ? b.from.getTime() : null, toMs: b?.to ? b.to.getTime() : null, tz: TZ };
    const changes = compareFlowNames(state.entries, { complete });
    state.flow = { key, rows: flowRows(changes, period), outside: flowRowsOutside(changes, period) };
  }
  return state.flow.rows;
}
const feed = () => state.pipe.setSource(sourceList());

const searchedInMemory = () => !!state.filters.who && state.filters.who.choice !== "by";
/** What When and Type of change are set to now: a search is for exactly this. */
const choiceSig = () => `${$("#period").value}|${$("#period").value === "dates" ? `${$("#dateFrom").value}|${$("#dateTo").value}` : ""}|${$("#type").value}`;
const sameChoice = () => choiceSig() === state.readSig;
const searchedBefore = () => !!state.ctx && (state.reading || !!state.cov);
/** True when pressing Enter in the words box must start a new search: nothing was searched yet, or When, Type or Person need one. */
const needsNewSearch = () => !searchedBefore() || !sameChoice() || !coverageFits(state.cover, state.filters.who);

// ---------- the search ----------

function periodNow() {
  return periodBounds($("#period").value, new Date(), { from: $("#dateFrom").value, to: $("#dateTo").value });
}
const periodWords = (b) => ($("#period").value === "dates" ? b.detail : b.label);

function setBusy(on) {
  state.reading = on;
  $("#stop").hidden = !on;
  $("#stop").disabled = false;
}

const oldestHeld = () => {
  const last = state.entries[state.entries.length - 1];
  return last && Number.isFinite(last.ms) ? last.ms : timeSpan(state.entries).min;
};

/**
 * One search. `keep` (the "Keep searching" button): go on from the oldest second held, with the same period, type and person
 * the held changes were asked for; the held changes of that second are dropped by Id, so none is lost or doubled.
 */
async function runSearch(keep) {
  if (!state.api) return;
  let query;
  let continuation = null;
  if (keep) {
    if (state.reading || !state.cov || !state.cov.canMore || !state.readQuery) return;
    if (!sameChoice() || !coverageFits(state.cover, state.filters.who)) { render(); return; } // never go on with a search that is not the one on screen
    const start = continuationStart(state.entries);
    if (!start) return;
    query = { ...state.readQuery, olderOrEqualMs: start.oldestMs };
    continuation = { held: state.entries.length, skipIds: start.skipIds, seqStart: state.entries.length };
  } else {
    const bounds = periodNow();
    if (!bounds.ok) { showError(bounds.error); return; }
    const typeId = $("#type").value;
    const flow = typeId === FLOW_NAMES_TYPE;
    if (flow) forgetHiddenFilters(); // the lists and ticks are not shown for this type, so none left from an earlier search may hide a row
    const asked = readFor(state.filters.who, typeId);
    // Flow name changes need every flow change Salesforce keeps (earlier names), so the period is not in the query; the page lists only the changes inside it.
    query = { from: flow ? null : bounds.from, to: flow ? null : bounds.to, type: typeId, userId: asked.userId, delegateUser: asked.delegateUser };
    state.bounds = bounds;
    state.asked = { period: $("#period").value, type: typeId };
    state.flow = { key: "", rows: [], outside: [] };
    if (!columns().some(([k]) => k === state.sort.key)) state.sort = { key: "when", dir: "desc" };
    drawHead();
    syncWho(false);
    state.readQuery = query;
    state.cover = asked.cover;
    state.readSig = choiceSig();
    state.was = choiceName(periodWords(bounds), typeOf(typeId).label);
    state.startedAt = Date.now();
    state.entries = [];
    state.total = null;
    state.cov = null;
    state.openSeq = null;
    state.drawn = PAGE_ROWS;
    state.ctx = { periodDetail: bounds.detail, typeLabel: typeOf(typeId).label, tz: TZ };
    state.readDetail = bounds.detail;
    drawReadLine();
  }
  const hadFocus = document.activeElement === $("#keepGoing");
  if (state.control) state.control.cancel = true; // a search still running is dropped: its pages never mix in
  const token = ++state.run;
  const control = { stop: false, cancel: false };
  state.control = control;
  showError("");
  showError("", "", "#personError");
  $("#results").hidden = false;
  if (keep) state.cov = { ...state.cov, canMore: false };
  setBusy(true);
  state.stopPressed = false;
  if (hadFocus) $("#stop").focus({ preventScroll: true }); // the button is hidden while it searches
  $("#progress").textContent = progress({ checked: state.entries.length, total: state.total, keep, ...(flowView() ? { found: 0 } : {}) });
  refilter();
  let result;
  try {
    result = await readAuditTrail(state.api, query, {
      control, continuation,
      onTotal: (t) => { if (token === state.run) state.total = t; },
      onPage: (batch) => {
        if (token !== state.run) return;
        for (let i = 0; i < batch.length; i++) state.entries.push(batch[i]);
        pump();
      },
    });
  } catch (e) {
    if (token !== state.run) return;
    result = { status: "failed", total: state.total, problem: plainProblem(e) };
  }
  if (token !== state.run || result.status === "cancelled") return;
  const act = document.activeElement;
  const active = act === $("#stop") ? "stop" : (!act || act === document.body || act === document.documentElement) ? "body" : "other";
  const stopPressed = state.stopPressed;
  state.stopPressed = false;
  setBusy(false);
  $("#progress").textContent = "";
  if (Number.isFinite(result.total)) state.total = result.total;
  const b = state.bounds;
  state.cov = buildCoverage({
    status: result.status, checked: state.entries.length, total: state.total, oldestMs: oldestHeld(),
    fromMs: !flowView() && b?.from ? b.from.getTime() : null, toMs: !flowView() && b?.to ? b.to.getTime() : state.startedAt, toExclusive: !flowView() && !!b?.to, nowMs: state.startedAt,
  }, { maxHeld: MAX_HELD });
  if (result.problem) showError(result.problem.message, result.problem.raw);
  if (result.status === "failed" && state.entries.length === 0) { // nothing was found: only the error shows, and no older list stays on screen
    state.cov = null;
    state.cover = null;
    $("#results").hidden = true;
    if (focusAfterSearch({ stopPressed, active, keepShown: false })) $("#read").focus({ preventScroll: true }); // nothing else is left to land on
    return;
  }
  render();
  const go = focusAfterSearch({ stopPressed, active, keepShown: !$("#keepGoing").hidden && !$("#keepGoing").closest("[hidden]") });
  if (go) focusAfterStop();
}

/** Stop went away with the keyboard on it: go to the button that keeps searching, else to the status line. */
function focusAfterStop() {
  const keepBtn = $("#keepGoing");
  (!keepBtn.hidden && !keepBtn.closest("[hidden]") ? keepBtn : $("#status")).focus({ preventScroll: true });
}

// ---------- filtering in slices ----------
// The filtering goes through the held changes a slice at a time (audit-trail-pipeline.js), so typing is never blocked for long.

let pumpTimer = null;
let renderTimer = null;
let lastRender = 0;

function pump() {
  if (pumpTimer) return;
  pumpTimer = setTimeout(() => {
    pumpTimer = null;
    feed();
    const idle = state.pipe.step(SLICE_MS);
    if (!idle) pump();
    scheduleRender(idle);
  }, 0);
}

function scheduleRender(idle) {
  if (renderTimer && !(idle && !state.reading)) return;
  clearTimeout(renderTimer);
  const wait = idle && !state.reading ? 0 : Math.max(0, REFRESH_MS - (performance.now() - lastRender));
  renderTimer = setTimeout(() => { renderTimer = null; render(); }, wait);
}

/** The person as the search on screen uses them: flow name changes only list changes made by the person, whatever the box says now. */
const whoOf = () => { const w = state.filters.who; return w && flowView() && w.choice !== "by" ? { person: w.person, choice: "by" } : w; };

/** Start the filtering again after the person, the words or a filter changed (the unfinished pass is dropped), and draw what is there. */
function refilter() {
  const fits = coverageFits(state.cover, whoOf());
  $("#stale").hidden = fits;
  $("#stale").textContent = fits ? "" : STALE_TEXT;
  $("#resultBody").hidden = !fits;
  if (!fits) { drawChips(); return; } // never show the old list under a label it does not match
  feed();
  state.pipe.configure(whoOf(), state.filters, { rank: !flowView() });
  pump();
  scheduleRender(false);
}

/** Draw everything from what the filtering has so far. Counts and lists are drawn only when the pass has caught up with the changes held. */
function render() {
  clearTimeout(renderTimer);
  renderTimer = null;
  lastRender = performance.now();
  const fits = coverageFits(state.cover, whoOf());
  $("#stale").hidden = fits;
  $("#resultBody").hidden = !fits;
  drawEarlier();
  if (!fits) { drawChips(); return; }
  feed();
  const p = state.pipe;
  const idle = p.idle;
  state.shown = p.shown;
  state.groups = p.groups;
  state.base = p.base;
  state.people = p.people;
  state.counts = p.counts;
  state.parsed = p.parsed;
  const whenDesc = state.sort.key === "when" && state.sort.dir === "desc";
  state.rows = whenDesc ? state.shown.slice(0, state.drawn) : state.groups ? topRanked(state.groups, state.sort.key, state.sort.dir, state.drawn) : topEntries(state.shown, state.sort.key, state.sort.dir, state.drawn);
  drawReadLine();
  drawFlowParts();
  drawPartial();
  drawChips();
  if (idle && !flowView()) drawFacets();
  drawStatus(idle);
  if (tableIsCurrent()) drawMoreButton(); else drawTable();
  if (state.reading) $("#progress").textContent = $("#stop").disabled ? STOPPING_TEXT : progress({ checked: state.entries.length, total: state.total, found: flowView() || hasFilters(state.filters) ? state.shown.length : null, keep: state.entries.length > 0 && !!state.readQuery?.olderOrEqualMs });
}

/** What only flow name changes have: the note that everything is read, the person note, and no lists or ticks (they make no sense for this type). */
function drawFlowParts() {
  const flow = flowView();
  $("#facets").hidden = flow;
  $(".ticks").hidden = flow;
  $("#table").classList.toggle("flowtable", flow);
  // Name changes the period leaves out: said only when the search is over, and the nothing-found text says it itself when nothing is inside the period.
  const settled = flow && state.pipe.idle && !state.reading && !!state.cov;
  const more = settled && !emptyCarriesOutside({ cov: state.cov, total: state.flow.rows.length, oldAll: periodOldAll() }) ? flowOutsideNote(outsideNow()) : "";
  $("#flowNote").hidden = !more;
  $("#flowNote").textContent = more;
  const note = flow ? flowPersonNote(unrecordedCount(state.flow.rows), whoOf()) : "";
  $("#flowPerson").hidden = !note;
  $("#flowPerson").textContent = note;
}

/** How many name changes the period leaves out that the person filter would list. */
const outsideNow = () => outsideCount(state.flow.outside, whoOf());

/** Before a flow name search: the lists and ticks that are not shown are emptied, and the person (if any) is "made by them". */
function forgetHiddenFilters() {
  const f = state.filters;
  const fresh = emptyFilters();
  f.section = fresh.section; f.kind = fresh.kind; f.person = fresh.person;
  f.delegateOnly = false;
  f.packageOnly = false;
  state.choice = "by";
  if (f.who && f.who.choice !== "by") f.who = { person: f.who.person, choice: "by" };
  $("#delegateOnly").checked = false;
  $("#packageOnly").checked = false;
  syncWho(true);
}

/** When When or Type of change is not what the changes on screen were searched for, say so (the results stay). */
function drawEarlier() {
  const box = $("#earlier");
  const on = searchedBefore() && !sameChoice();
  box.hidden = !on;
  box.textContent = on ? earlierChoiceText(state.was) : "";
}

/** The line under the results heading: the search, and which changes the person is picked for (it follows the Which changes box). */
function drawReadLine() {
  if (!state.ctx) return;
  $("#readLine").textContent = readLineText({ detail: state.readDetail, typeLabel: state.ctx.typeLabel, who: whoOf(), tz: TZ });
}

/** The coverage as it is now: a search still running is "running" (never complete). */
function coverageNow() {
  if (state.reading) return { status: "running", checked: state.entries.length, total: state.total, oldestMs: oldestHeld(), canMore: false, maxHeld: MAX_HELD };
  return state.cov;
}

function drawPartial() {
  const cov = coverageNow();
  const can = !state.reading && !!state.cov && state.cov.canMore && sameChoice();
  const note = cov ? (flowView() ? flowPartialNote(cov, TZ, { onPage: true, keepOk: can }) : partialNote({ ...cov, searched: searchedInMemory() }, TZ, { onPage: true, keepOk: can })) : null; // never name a button that is hidden
  $("#partialBox").hidden = !note;
  $("#partial").textContent = note || "";
  $("#keepGoing").hidden = !can;
}

function drawStatus(idle) {
  const n = state.entries.length;
  const status = $("#status");
  const who = whoOf();
  const flow = flowView();
  const about = who && !flow ? matchCounts(state.base) : null;
  if (state.reading || !idle) status.textContent = flow ? flowReadingLine(state.shown.length) : readingStatusLine(state.shown.length, n, about, who?.choice);
  else if (state.cov) status.textContent = flow ? flowStatusLine({ shown: state.shown.length, total: state.flow.rows.length, checked: n, cov: state.cov, tz: TZ }) : statusLine(state.shown.length, n, state.cov, about, TZ, who?.choice);
  else status.textContent = "";
  const note = idle && !state.reading && state.groups && !flow ? rankNote(state.groups.together.length, state.groups.apart.length) : "";
  $("#rankNote").hidden = !note;
  $("#rankNote").textContent = note;
  $("#clear").hidden = !hasFilters(state.filters);
  $("#clear").textContent = clearLabel(state.filters);
  const none = idle && !state.reading && !!state.cov && state.shown.length === 0;
  $("#emptyBox").hidden = !none;
  $("#searchLonger").hidden = true;
  $("#searchAllTypes").hidden = true;
  if (!none) return;
  const typeId = state.asked?.type || DEFAULT_TYPE;
  if (flow) {
    $("#empty").textContent = flowEmptyText({
      checked: n, cov: state.cov, tz: TZ, total: state.flow.rows.length, base: state.base.length, person: who ? personWords(who.person) : "",
      oldAll: periodOldAll(), periodDetail: state.readDetail || "", unrecorded: unrecordedCount(state.flow.rows), outside: outsideNow(),
    });
    return;
  }
  $("#empty").textContent = emptyText({
    checked: n, partial: state.cov.status !== "complete", filtered: hasFilters(state.filters), person: who ? personWords(who.person) : "", baseCount: state.base.length,
    baseSplit: who ? matchBreakdown(matchCounts(state.base)) : "", cover: coverageWords(state.cov, TZ),
    cov: state.cov, tz: TZ, typeLabel: typeId === DEFAULT_TYPE ? null : typeOf(typeId).label, choice: who?.choice, askedFor: state.cover?.kind === "by",
    hasWords: !!String(state.filters.search || "").trim(),
  });
  if (state.cov.status === "complete" && state.asked) {
    const w = widerSearches({ ...state.asked, oldAll: !!state.cov.oldAll });
    $("#searchLonger").hidden = !w.longer;
    $("#searchAllTypes").hidden = !w.allTypes;
  }
}

function drawChips() {
  const chips = filterChips({ ...state.filters, who: whoOf() }, state.people);
  const box = $("#chips");
  box.hidden = chips.length === 0;
  keepFocus(box, () => box.replaceChildren(...chips.map((c) => el("button", { type: "button", "data-fk": `chip:${c.text}`, title: "Remove this filter", "aria-label": `Remove filter: ${c.text}`, text: c.text, onclick: () => { removeChip(state.filters, c.remove); syncControls(); state.drawn = PAGE_ROWS; refilter(); } }))), { fallback: $("#search") });
}

/** The boxes follow `state.filters` (after a chip or Clear filters changed it). */
function syncControls() {
  $("#search").value = state.filters.search;
  $("#delegateOnly").checked = state.filters.delegateOnly;
  $("#packageOnly").checked = state.filters.packageOnly;
  syncWho(true);
}

// ----- the three lists -----

const facetBox = (name) => $(`details.facet[data-facet="${name}"]`);

function initFacets() {
  for (const name of FACETS) {
    const box = facetBox(name);
    const body = $(".fbody", box);
    const find = el("input", { type: "search", placeholder: `Find in: ${FACET_TITLES[name]}`, "aria-label": `Find in the list: ${FACET_TITLES[name]}`, autocomplete: "off" });
    find.addEventListener("input", () => { state.facetFind[name] = find.value; state.facetShow[name] = FACET_ROWS; drawFacet(name); });
    body.append(find, el("ul", { class: "opts" }), el("div", { class: "foot" }));
    if (name === "person") body.prepend(el("p", { class: "hint", text: PERSON_FACET_HINT }));
    box.addEventListener("toggle", () => { if (box.open) drawFacet(name); });
  }
}

function drawFacets() {
  for (const name of FACETS) {
    const n = state.counts ? state.counts[name].size : 0;
    const f = state.filters[name];
    const chosen = f.inc.size + f.exc.size;
    $(`#fn-${name}`).textContent = state.entries.length ? facetCountText(name, n, chosen) : "";
    if (facetBox(name).open) drawFacet(name);
  }
}

function drawFacet(name, firstNew = -1) {
  if (!state.counts) return;
  const body = $(".fbody", facetBox(name));
  const ul = $("ul.opts", body);
  const keep = ul.scrollTop;
  const all = facetOptions(name, state.counts, state.filters, state.people, state.facetFind[name]);
  const shown = all.slice(0, state.facetShow[name]);
  const optKey = (o) => `f:${name}:c:${o.key}`;
  const lis = shown.map((o) => {
    const code = name === "kind" ? o.codes.join(", ") : name === "person" ? state.people.get(o.key)?.username || o.key : "";
    const hidden = o.state === "exclude";
    return el("li", { class: o.state },
      el("label", {},
        el("input", { type: "checkbox", "data-fk": optKey(o), checked: o.state === "include", "aria-label": `Only show ${o.label}`, onchange: () => { toggleChoice(state.filters, name, "include", o.key); state.drawn = PAGE_ROWS; refilter(); } }),
        el("span", { class: "lab", text: o.label }),
        code && code !== o.label ? el("span", { class: "code", text: code }) : null),
      el("span", { class: "cnt", text: nf(o.count) }),
      el("button", { type: "button", "data-fk": `f:${name}:h:${o.key}`, "aria-label": `${hidden ? "Show again" : "Hide"}: ${o.label}`, text: hidden ? "Show again" : "Hide", onclick: () => { toggleChoice(state.filters, name, "exclude", o.key); state.drawn = PAGE_ROWS; refilter(); } }));
  });
  if (!lis.length) lis.push(el("li", {}, el("span", { class: "none", text: state.entries.length ? "Nothing matches." : "Nothing found yet." })));
  const foot = $(".foot", body);
  const prefer = firstNew >= 0 && all[firstNew] ? optKey(all[firstNew]) : null; // after "Show more", the first option it added
  keepFocus(body, () => {
    ul.replaceChildren(...lis);
    ul.scrollTop = keep;
    foot.replaceChildren(...(all.length > shown.length
      ? [el("button", { type: "button", "data-fk": `f:${name}:more`, text: `Show ${FACET_ROWS} more (${nf(all.length - shown.length)} left)`, onclick: () => { const was = state.facetShow[name]; state.facetShow[name] += FACET_ROWS; drawFacet(name, was); } })]
      : []));
  }, { prefer, fallback: $("input[type=search]", body) });
}

// ----- the table -----

function drawHead() {
  $("#headRow").replaceChildren(...columns().map(([key, label]) => {
    const on = state.sort.key === key;
    return el("th", { "aria-sort": on ? (state.sort.dir === "desc" ? "descending" : "ascending") : "none" },
      el("button", {
        type: "button", class: "sorthead", "data-key": key, title: "Click to sort. Click again to reverse.",
        onclick: () => {
          state.sort = on ? { key, dir: state.sort.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "when" ? "desc" : "asc" };
          drawHead();
          render();
          $(`button.sorthead[data-key="${key}"]`)?.focus();
        },
      }, label, on
        ? el("span", { class: "sortarrow", "aria-hidden": "true", text: state.sort.dir === "desc" ? "▼" : "▲" })
        : el("span", { class: "sortarrow neutral", "aria-hidden": "true" }, el("span", { text: "▲" }), el("span", { text: "▼" }))));
  }));
}

const personLabel = (e) => (e.flow ? (e.userId ? state.people.get(e.userId)?.label || flowWho(e) : NOT_RECORDED) : e.userId ? state.people.get(e.userId)?.label || whoLabel(e) : NO_USER);

// Building 200 rows is a few thousand elements: on a slow computer that is one long block. So a table that nobody is
// using with the keyboard is built in batches, and a table that is already on screen is not built again when nothing in it changed.
const ROW_BATCH = 40;
let tableToken = 0;
/** What the rows on screen were built from: the same changes, words (for the marks), people (for the names) and open row. */
const tableKey = () => `${flowView()}|${state.filters.search}|${state.openSeq}|${boundary()}`;
/** Where the words-apart rows start in the rows on screen (-1: no boundary to mark). */
function boundary() {
  const t = state.groups && !flowView() ? state.groups.together.length : 0;
  return t > 0 && t < state.rows.length ? t : -1;
}
let drawnTable = null;
function tableIsCurrent() {
  const d = drawnTable;
  const rows = state.rows;
  if (!d || d.key !== tableKey() || d.people !== state.people || d.rows.length !== rows.length) return false;
  for (let i = 0; i < rows.length; i++) if (d.rows[i] !== rows[i]) return false;
  return true;
}

function drawMoreButton() {
  const more = $("#more");
  const left = state.shown.length - state.rows.length;
  more.hidden = left <= 0;
  more.textContent = `Show ${PAGE_ROWS} more (${nf(left)} left)`;
}

function drawTable(firstNew = -1) {
  const table = $("#table");
  const list = state.rows;
  table.hidden = list.length === 0;
  const body = $("#rows");
  const token = ++tableToken;
  drawnTable = { rows: list, key: tableKey(), people: state.people };
  const cut = boundary();
  const build = (from, to) => {
    const nodes = [];
    for (let i = from; i < to; i++) {
      const e = list[i];
      if (i === cut) nodes.push(el("tr", { class: "rankrow" }, el("td", { colspan: "5", text: APART_LABEL })));
      nodes.push(e.flow ? flowTableRow(e) : entryRow(e));
      if (e.seq === state.openSeq) nodes.push(e.flow ? flowDetailRow(e) : detailRow(e));
    }
    return nodes;
  };
  const more = $("#more");
  const moreHadFocus = document.activeElement === more;
  const prefer = firstNew >= 0 && list[firstNew] ? `r:${list[firstNew].seq}:when` : null; // after "Show more", the first row it added
  const inBody = document.activeElement && body.contains(document.activeElement);
  if (list.length > ROW_BATCH && !inBody && !moreHadFocus && firstNew < 0) {
    body.replaceChildren(...build(0, ROW_BATCH));
    const next = (from) => setTimeout(() => {
      if (token !== tableToken) return; // a newer drawing replaced this one
      const to = Math.min(list.length, from + ROW_BATCH);
      body.append(...build(from, to));
      if (to < list.length) next(to);
    }, 0);
    next(ROW_BATCH);
  } else {
    keepFocus(body, () => body.replaceChildren(...build(0, list.length)), { prefer, fallback: $("#status") });
  }
  drawMoreButton();
  if (moreHadFocus && more.hidden && prefer) $(`#rows [data-fk="${prefer}"]`)?.focus({ preventScroll: true }); // the button went away: go to the first new row
}

function entryRow(e) {
  const long = e.display.length > CLIP_OVER;
  const what = el("td", { class: `what${long ? " clip" : ""}`, "data-label": "What changed" }, el("span", { class: "txt" }, hl(e.display)),
    e.how && e.nameOnly ? el("span", { class: "sub how", text: e.how }) : null);
  if (long) {
    const b = el("button", { type: "button", class: "link", text: "Show all", "data-fk": `r:${e.seq}:all`, onclick: (ev) => { ev.stopPropagation(); const c = what.classList.toggle("clip"); b.textContent = c ? "Show all" : "Show less"; } });
    what.append(b);
  }
  const open = () => { state.openSeq = state.openSeq === e.seq ? null : e.seq; drawTable(); };
  return el("tr", { class: `entry${e.seq === state.openSeq ? " open" : ""}`, onclick: open },
    el("td", { class: "when", "data-label": "When" }, el("button", { type: "button", class: "link", "data-fk": `r:${e.seq}:when`, "aria-expanded": String(e.seq === state.openSeq), text: formatLocal(e.ms), onclick: (ev) => { ev.stopPropagation(); open(); } })),
    el("td", { "data-label": "Who" },
      hl(personLabel(e)),
      e.delegate ? el("span", { class: "sub delegate", text: `Another user recorded: ${e.delegate}` }) : null,
      e.viaDelegate ? el("span", { class: "tag-delegate", text: ANOTHER_USER_TAG }) : null),
    el("td", { "data-label": "Area of Setup" }, e.section ? hl(e.section) : el("span", { class: "sub", text: NO_SECTION })),
    what,
    el("td", { class: "kind", "data-label": "Kind of change" },
      el("span", { class: "kname" }, hl(e.kind)),
      e.action ? el("span", { class: "code", text: e.action }) : null,
      el("button", { type: "button", "data-fk": `r:${e.seq}:hide`, text: "Hide this kind", "aria-label": `Hide this kind: ${e.kind}`, onclick: (ev) => { ev.stopPropagation(); toggleChoice(state.filters, "kind", "exclude", e.kind); state.drawn = PAGE_ROWS; refilter(); } })));
}

/** One flow name change: when, who, the old and new name (told apart by their labels) with the flow's API name, and how it is known. */
function flowTableRow(e) {
  const f = e.flow;
  const open = () => { state.openSeq = state.openSeq === e.seq ? null : e.seq; drawTable(); };
  return el("tr", { class: `entry${e.seq === state.openSeq ? " open" : ""}`, onclick: open },
    el("td", { class: `when${isBetween(f.rule) ? " between" : ""}`, "data-label": "When" }, el("button", { type: "button", class: "link", "data-fk": `r:${e.seq}:when`, "aria-expanded": String(e.seq === state.openSeq), onclick: (ev) => { ev.stopPropagation(); open(); } },
      ...(isBetween(f.rule)
        ? ["Between ", el("span", { class: "tm", text: formatLocal(f.evidence[0].ms, TZ) }), " and ", el("span", { class: "tm", text: formatLocal(f.evidence[1].ms, TZ) })] // the name of the button is the same words as whenWords gives
        : [whenWords(e, TZ)]))),
    el("td", { "data-label": "Who" }, hl(personLabel(e))),
    el("td", { class: "what flowwhat", "data-label": "What changed" },
      el("span", { class: "fn-line" }, el("span", { class: "fn-lab", text: "Old name" }), el("span", { class: "fn-name old" }, hl(f.oldName))),
      el("span", { class: "fn-line" }, el("span", { class: "fn-lab", text: "New name" }), el("span", { class: "fn-name new" }, hl(f.newName))),
      el("span", { class: "sub apiname" }, "Flow API name: ", hl(f.api))),
    el("td", { class: "howcell", "data-label": "How it is known" }, f.how));
}

function flowDetailRow(e) {
  const f = e.flow;
  const status = el("span", { class: "copied-row", role: "status" });
  const fb = el("div", { hidden: true });
  const copy = async () => {
    const text = flowTicketText(e, { orgName: state.orgName, tz: TZ });
    const { copied } = await copyWithFallback(text, navigator.clipboard);
    status.textContent = copied ? "Copied. Paste it into your ticket." : "";
    showFallback(fb, text, !copied);
  };
  const basis = f.evidence.map((ev, i) => fact(i === 0 ? "Based on (first change in the audit trail)" : "Based on (second change in the audit trail)", flowEvidenceLine(ev, TZ)));
  if (peopleNoteApplies(e)) basis.push(fact("About these people", PEOPLE_NOTE));
  return el("tr", { class: "detailrow" }, el("td", { colspan: String(columns().length), class: "detail" },
    el("dl", { class: "facts" },
      fact("When (your time)", `${whenWords(e, TZ)} (${TZ})`), fact("When (UTC)", whenUtcWords(e)),
      fact("Who", flowWho(e)), fact("Username", e.username),
      fact("Old name", f.oldName), fact("New name", f.newName), fact("Flow API name", f.api), fact("How it is known", f.how), ...basis),
    el("div", { class: "btns" },
      el("button", { type: "button", "data-fk": `r:${e.seq}:d:copy`, class: "primary", text: "Copy for a ticket", onclick: copy }),
      status),
    fb));
}

function fact(label, value) {
  return value ? [el("dt", { text: label }), el("dd", { text: value })] : [];
}

function detailRow(e) {
  const status = el("span", { class: "copied-row", role: "status" });
  const fb = el("div", { hidden: true });
  const copy = async () => {
    const text = ticketText(e, { orgName: state.orgName, tz: TZ });
    const { copied } = await copyWithFallback(text, navigator.clipboard);
    status.textContent = copied ? "Copied. Paste it into your ticket." : "";
    showFallback(fb, text, !copied);
  };
  const pick = (mode, facet, key) => () => { toggleChoice(state.filters, facet, mode, key); state.drawn = PAGE_ROWS; refilter(); };
  return el("tr", { class: "detailrow" }, el("td", { colspan: "5", class: "detail" },
    el("dl", { class: "facts" },
      fact("When (your time)", `${formatLocal(e.ms)} (${TZ})`), fact("When (UTC)", formatUtc(e.ms)),
      fact(e.delegate ? "Recorded as made by" : "Who", whoLabel(e)), fact("Username", e.username), fact("User Id", e.userId),
      fact("Area of Setup", e.section || NO_SECTION), fact("Kind of change", e.kind), fact("Salesforce's own code", e.action),
      fact("What changed", e.display), fact("Another user recorded", e.delegate), fact("How it matched", e.how), fact("Managed package (namespace)", e.namespace)),
    el("div", { class: "btns" },
      el("button", { type: "button", "data-fk": `r:${e.seq}:d:copy`, class: "primary", text: "Copy for a ticket", onclick: copy }),
      el("button", { type: "button", "data-fk": `r:${e.seq}:d:only`, text: "Only this kind", onclick: pick("only", "kind", e.kind) }),
      el("button", { type: "button", "data-fk": `r:${e.seq}:d:hide`, text: "Hide this kind", onclick: pick("exclude", "kind", e.kind) }),
      el("button", { type: "button", "data-fk": `r:${e.seq}:d:person`, text: "Only this person", onclick: pick("only", "person", e.userId) }),
      status),
    fb));
}

// ---------- copy and download ----------

function showFallback(box, text, on) {
  box.hidden = !on;
  box.replaceChildren();
  if (!on) return;
  const ta = el("textarea", { rows: "8", readonly: true, spellcheck: "false", "aria-label": "Text to copy" });
  ta.value = text;
  ta.style.width = "100%";
  box.append(el("p", { class: "hint", text: "Your browser did not allow copying. Select all and copy it yourself." }), ta);
  ta.focus();
  ta.select();
}

const context = () => ({ ...state.ctx, who: whoOf(), filters: state.filters, people: state.people, cov: { ...coverageNow(), searched: searchedInMemory() }, checked: state.entries.length, unrecorded: unrecordedCount(state.flow.rows), outside: flowView() && !state.reading && state.cov ? outsideNow() : 0 });

/**
 * An export is made from the finished filter: the pass is run to its end first and the page is drawn from it, so the file,
 * its counts and what is on screen agree. A search still running says so in the file (never "everything was checked").
 */
function exportReady() {
  if (!state.ctx || (!state.reading && !state.cov)) return false;
  if (!coverageFits(state.cover, state.filters.who)) return false;
  feed();
  state.pipe.configure(whoOf(), state.filters, { rank: !flowView() });
  state.pipe.finish();
  render();
  return true;
}
const exportList = () => (state.sort.key === "when" && state.sort.dir === "desc" ? state.shown : state.groups ? sortRanked(state.groups, state.sort.key, state.sort.dir) : sortEntries(state.shown, state.sort.key, state.sort.dir));

$("#copyShown").addEventListener("click", async () => {
  if (!exportReady()) return;
  const text = flowView() ? flowShownText(exportList(), context()) : shownText(exportList(), context());
  const { copied } = await copyWithFallback(text, navigator.clipboard);
  $("#copied").textContent = copied ? "Copied. Paste it into your ticket." : "";
  showFallback($("#copyFallback"), text, !copied);
});

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$("#csv").addEventListener("click", () => {
  if (!exportReady()) return;
  download(`setup_audit_trail_${stamp()}${state.reading || state.cov?.status !== "complete" ? "_not_complete" : ""}.csv`, toCsv(flowView() ? flowCsvRows(exportList(), context()) : csvRows(exportList(), context())), "text/csv");
});

// ---------- the boxes ----------

let typing = null;
function applyWords() {
  clearTimeout(typing);
  state.filters.search = $("#search").value;
  state.drawn = PAGE_ROWS;
  if (searchedBefore()) refilter();
}
$("#search").addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(applyWords, DEBOUNCE_MS);
});
$("#search").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  applyWords();
  if (needsNewSearch()) runSearch(false); // otherwise the words already filter what was found
});
$("#delegateOnly").addEventListener("change", () => { state.filters.delegateOnly = $("#delegateOnly").checked; state.drawn = PAGE_ROWS; refilter(); });
$("#packageOnly").addEventListener("change", () => { state.filters.packageOnly = $("#packageOnly").checked; state.drawn = PAGE_ROWS; refilter(); });
$("#showApi").addEventListener("change", () => $("#results").classList.toggle("showapi", $("#showApi").checked));
$("#clear").addEventListener("click", () => { clearFilters(state.filters); syncControls(); state.drawn = PAGE_ROWS; refilter(); $("#search").focus({ preventScroll: true }); }); // the button hides itself, so the keyboard goes to the words box
$("#more").addEventListener("click", () => { const was = state.rows.length; state.drawn += PAGE_ROWS; render(); drawTable(was); });
$("#status").setAttribute("tabindex", "-1"); // the place the keyboard lands when the control it was on is gone
$("#read").addEventListener("click", () => { applyWords(); runSearch(false); });
$("#keepGoing").addEventListener("click", () => runSearch(true));
$("#searchLonger").addEventListener("click", () => { $("#period").value = "all"; $("#period").dispatchEvent(new Event("change")); applyWords(); runSearch(false); });
$("#searchAllTypes").addEventListener("click", () => { $("#type").value = DEFAULT_TYPE; $("#type").dispatchEvent(new Event("change")); applyWords(); runSearch(false); });
for (const id of ["period", "dateFrom", "dateTo", "type"]) $(`#${id}`).addEventListener("change", () => { if (searchedBefore()) { drawEarlier(); if (!state.reading) { drawPartial(); } } });
$("#stop").addEventListener("click", () => { if (!state.control || state.control.stop || $("#stop").disabled) return; state.stopPressed = true; state.control.stop = true; $("#stop").disabled = true; $("#progress").textContent = STOPPING_TEXT; });

$("#period").replaceChildren(...PERIODS.map((p) => el("option", { value: p.value, text: p.label })));
$("#period").value = DEFAULT_PERIOD;
$("#period").addEventListener("change", () => {
  const dates = $("#period").value === "dates";
  $("#datesBox").hidden = !dates;
  $("#datesBox2").hidden = !dates;
  if (dates && !$("#dateTo").value) {
    const d = new Date();
    const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
    $("#dateTo").value = iso(d);
    d.setDate(d.getDate() - 7);
    $("#dateFrom").value = iso(d);
  }
});
$("#type").replaceChildren(...CHANGE_TYPES.map((t) => el("option", { value: t.id, text: t.label })));
$("#type").value = DEFAULT_TYPE;
$("#type").addEventListener("change", () => {
  const t = $("#type").value;
  const tip = t === "flows" ? FLOWS_TIP : t === FLOW_NAMES_TYPE ? FLOW_TIP : "";
  $("#typeTip").hidden = !tip;
  $("#typeTip").textContent = tip;
  if (t === FLOW_NAMES_TYPE) { // only changes made by the person can be listed for this type; the choice made before comes back when another type is chosen
    if (state.keptChoice === null) state.keptChoice = state.choice;
    state.choice = "by";
    if (state.filters.who && state.filters.who.choice !== "by") { state.filters.who = { person: state.filters.who.person, choice: "by" }; state.drawn = PAGE_ROWS; if (searchedBefore()) refilter(); }
  } else if (state.keptChoice !== null) {
    state.choice = state.keptChoice;
    state.keptChoice = null;
    if (state.filters.who) { state.filters.who = { person: state.filters.who.person, choice: state.choice }; state.drawn = PAGE_ROWS; if (searchedBefore()) refilter(); }
  }
  syncWho(false);
});
$("#tzName").textContent = TZ;
$("#search").setAttribute("title", SEARCH_HINT);
initFacets();
drawHead();

// ---------- the person picker ----------

/** Show or hide "Which changes", and (when `text`) put the picked person's words back in the box. */
function syncWho(text) {
  const who = state.filters.who;
  const locked = flowLocked();
  $("#choiceBox").hidden = !who || locked;
  $("#choiceHint").hidden = !who;
  if (who) {
    state.choice = who.choice;
    $("#choice").value = who.choice;
    $("#choiceHint").textContent = locked ? FLOW_PERSON_HINT : who.choice === "by" ? BY_HINT : SEARCH_LIMIT_NOTE;
    drawReadLine();
  }
  if (text) $("#personInput").value = who ? personWords(who.person) : "";
}

function setPerson(p) {
  state.filters.who = p ? { person: p, choice: flowLocked() ? "by" : state.choice } : null;
  state.drawn = PAGE_ROWS;
  syncWho(true);
  if (searchedBefore()) refilter();
}

$("#choice").replaceChildren(...CHOICES.map((c) => el("option", { value: c, text: CHOICE_LABELS[c] })));
$("#choice").addEventListener("change", () => {
  state.choice = $("#choice").value;
  if (state.filters.who) state.filters.who = { person: state.filters.who.person, choice: state.choice };
  state.drawn = PAGE_ROWS;
  syncWho(false);
  if (searchedBefore()) refilter();
});

{
  const input = $("#personInput");
  const list = $("#personList");
  let seq = 0;
  let timer = null;
  let items = [];
  let active = -1;
  const message = (m) => { items = []; active = -1; list.replaceChildren(el("li", { class: "none", text: m })); list.hidden = false; input.setAttribute("aria-expanded", "true"); };
  const close = () => { clearTimeout(timer); seq++; list.hidden = true; input.setAttribute("aria-expanded", "false"); };
  const restore = () => { input.value = state.filters.who ? personWords(state.filters.who.person) : ""; };
  const choose = (u) => { setPerson({ id: u.id, name: u.name || "", username: u.username || "", email: u.email || "" }); close(); };
  const mark = (i) => { active = i; [...list.querySelectorAll("li[role=option]")].forEach((li, j) => li.setAttribute("aria-selected", String(j === i))); };
  async function search() {
    const text = input.value.trim();
    const mine = ++seq;
    if (text.length < (DEMO ? 1 : 2)) { message("Type at least 2 letters."); return; }
    message("Searching...");
    try {
      const r = DEMO ? matchUsers(state.demo.users, text, 50, { emailAndId: true }) : await searchUsers(state.api, text, 50, { emailAndId: true });
      if (mine !== seq) return;
      showError("", "", "#personError");
      items = r.users.slice();
      const pasted = pastedUserId(text);
      if (pasted && !items.some((u) => id15(u.id) === id15(pasted))) items.push({ id: pasted, name: "", username: "", email: "", idOnly: true });
      active = items.length ? 0 : -1;
      const lis = items.map((u, i) => el("li", { role: "option", "aria-selected": String(i === 0), onmousedown: (e) => { e.preventDefault(); choose(u); }, onmousemove: () => mark(i) },
        el("span", { class: "nm", text: u.idOnly ? `Use this Id as the person: ${u.id}` : u.name }),
        u.idOnly || u.isActive ? null : el("span", { class: "tag-inactive", text: "Inactive" }),
        el("span", { class: "dev plain", text: u.idOnly ? "No user with this Id was found, but changes can still carry it" : [u.username, u.email && u.email !== u.username ? u.email : ""].filter(Boolean).join(" · ") })));
      if (!lis.length) lis.push(el("li", { class: "none", text: "No user found. Try a different part of the name, username or email, or paste a user Id." }));
      if (r.more) lis.push(el("li", { class: "none", text: "Showing the first matches. Keep typing to narrow the list." }));
      list.replaceChildren(...lis);
      list.hidden = false;
    } catch (e) {
      if (mine !== seq) return;
      message("The search did not work.");
      const p = plainUserSearchProblem(e);
      showError(p.message, p.raw, "#personError"); // the changes already on screen stay as they are
    }
  }
  // Typing over the box does not change the picked person until another one is chosen; emptying the box removes the person at once.
  input.addEventListener("input", () => { clearTimeout(timer); if (!input.value.trim()) { close(); if (personEmptied(input.value, state.filters.who)) setPerson(null); return; } message("Searching..."); timer = setTimeout(search, DEMO ? 0 : 300); });
  input.addEventListener("blur", () => { close(); restore(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" && items.length) { mark(Math.min(active + 1, items.length - 1)); e.preventDefault(); }
    else if (e.key === "ArrowUp" && items.length) { mark(Math.max(active - 1, 0)); e.preventDefault(); }
    else if (e.key === "Enter" && !list.hidden && active >= 0) { choose(items[active]); e.preventDefault(); }
    else if (e.key === "Enter" && list.hidden) runSearch(false);
    else if (e.key === "Escape") { close(); restore(); }
  });
}

// ---------- connecting ----------

async function start() {
  if (DEMO) {
    state.demo = await (await fetch("../../samples/audit_trail_demo.json")).json();
    state.orgName = state.demo.org?.name || "Demo org";
    const records = MANY ? demoManyRecords(state.demo, new Date(), MANY) : demoRecords(state.demo, new Date());
    // Small pages and a short wait, so progress, Stop and Keep searching can be tried. ?fail=1 loses the connection part way (the first search only).
    state.api = demoApi(records, { pageSize: MANY ? 2000 : 20, delayMs: MANY ? 15 : 700, failAtOffset: params.has("fail") ? (MANY ? 20000 : 200) : null });
    $("#org").replaceChildren(el("span", { class: "badge demo", text: "DEMO" }), " Made-up audit trail, no org connected");
    $("#demoHints").hidden = false;
    $("#demoHintList").replaceChildren(...state.demo.hints.map((h) => el("li", { text: h })), ...(MANY ? [el("li", { text: `This demo has ${nf(MANY)} made-up changes (the address has many=${MANY}). Search everything Salesforce keeps, then type in the words box.` })] : []));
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
      $("#read").disabled = true;
      return;
    }
  } catch (e) {
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    $("#read").disabled = true;
    showError(e?.status === 401 || /session/i.test(e?.message || "") ? e.message : "Could not connect to the org. If you have been away a while, reload the Salesforce tab and try again.", e?.message);
    return;
  }
  state.api = new SfApi(session);
  const host = DEV ? (HOST || "") : (HOST || session.apiHost);
  $("#org").textContent = DEV ? "Local dev server" : host;
  try {
    const org = await readOrg(state.api, host);
    state.orgName = org.name || host;
    $("#org").replaceChildren(el("strong", { text: org.name || host }), " ", el("span", { class: `badge ${org.isSandbox ? "sbx" : "prod"}`, text: org.isSandbox ? "Sandbox" : "Production" }));
  } catch { /* the header keeps the host */ }
}

start().catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", {
    href: issueUrl({ kind, tool: FEEDBACK_TOOLS.audit, version }), target: "_blank", rel: "noopener noreferrer", text,
  });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
