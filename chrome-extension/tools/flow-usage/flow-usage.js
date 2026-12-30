// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { findSession, isSalesforceHost } from "../../shared/sfconn.js";
import { MemoryApi, readLimits, limitsOf, isLimitError, isLow, costLine, lowCallsText, keptLine, LIMIT_BANNER, CONNECT_LIMIT_TEXT } from "./flow-usage-memory.js";
import { readOrg } from "../../shared/sfread.js";
import { searchWords, matchesWords } from "../../shared/pick.js";
import { readFlowList, pickableObjects, versionsToRead, readFlowVersion, readVersions, whyUnreadable, resolveContext } from "./flow-usage-read.js";
import { scanFlow, startInfo, stepName, buildResults, possibleTitle, plainFlowType, versionWords, nameWithApi, uniqueSteps, looksLikeId, csvFileName, localStamp, startSearchNotes } from "./flow-usage-scan.js";
import { buildObjectView, RUN_ORDER_RULE, noOrderBlockText, metaWords, objectSummary, objectCsvRows, objectCsvFileName } from "./flow-usage-object.js";
import { readPlaces, unreadResult } from "./flow-usage-places-read.js";
import { placesModel, ticketText, withPlaces, missedHeading, missedHelp, versionsNote } from "./flow-usage-places.js";
import { coverageModel, statusText, flowCounts, fieldHeadline, fieldEmptyText, textHeadline, coverageTicketText, withCoverage, howNote, REASONS } from "./flow-usage-coverage.js";
import { READERS, runReaders } from "./flow-usage-readers.js";
import { toCsv } from "../../shared/csv.js";
import { afterPress } from "../../shared/combo.js";
import { csvRows } from "./flow-usage-scan.js";
import { contextFromParams } from "../../shared/urlcontext.js";
import { showOrg, showDemoOrg } from "../../shared/org-line.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEMO_LOW_CALLS = DEMO && params.has("lowcalls"); // demo only: show the low-calls warning
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");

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

const state = {
  api: null,
  objects: null, // [{name, label}], once read
  object: null, // the object picked in step one: {name, label}
  fields: null, // fields of that object: [{name, label}]
  defs: null, // every flow of the org (FlowDefinitionView), once read
  cache: new Map(), // flow version Id -> {metadata} | {error}; in memory only, for this page session
  readCalls: 0, // flow contents read so far
  target: null, // what was last searched for
  results: null,
  pending: [], // notes found while getting ready for the next search
  tech: [], // raw messages for Notes
  chain: Promise.resolve(), // reads and searches run one after the other
  seq: 0,
  describes: new Map(), // object API name -> describe (promise); one describe call per object for the whole page session
  scans: new Map(), // flow version Id -> {start, records}, what the object view needs from a flow's contents
  objectView: null, // what the object view shows now
  placesCache: new Map(), // "Object.Field" -> what the dependency list returned; memory only, for the page session
  places: null, // {target, result} for the search on screen
  flowsDone: null, // the target whose flow results are on screen
  model: null, // what the "other places" panel shows now (object searches)
  cov: null, // {target, dep, readers}: what the coverage list needs besides the flows (field and text searches)
  coverage: null, // the coverage list on screen (field and text searches)
  readersCache: new Map(), // placesKey(target) -> what the place readers returned; memory only, for the page session
  stopSeq: 0, // the search whose place readers the person stopped (a new search has a new number, so the flag resets)
  flowCounts: null, // {total, read, unread} flows of the search on screen
  flowsFailed: false, // the flows of the search on screen could not be read
  flowsRaw: "", // technical text of a failed flow read
  gate: 0, // the newest search waiting for the org's API call count (a newer one replaces it)
  meter: null, // the search on screen: what the page had used when it started, and which of its parts are done
  running: false, // a search is running now ("Read again" waits)
  placesRead: new Set(), // ids of the places a reader has read completely, so the next search finds them in memory
  lastUsed: 0, // calls the last finished search used
  keptAt: null, // when the page first kept something (a Date), for the line under the cost
};

// ---------- where the data comes from: the org, or the made-up sample in demo mode ----------

let sampleData = null;
async function sample() {
  if (!sampleData) {
    const res = await fetch("../../samples/flow_usage.json");
    if (!res.ok) throw new Error("Could not load samples/flow_usage.json");
    sampleData = await res.json();
  }
  return sampleData;
}

const source = {
  async objects() {
    if (DEMO) return pickableObjects(Object.entries((await sample()).objects).map(([name, o]) => ({ name, label: o.label, queryable: o.queryable })));
    return pickableObjects((await state.api.describeGlobal()).sobjects);
  },
  describe(name) {
    const k = String(name).toLowerCase();
    if (!state.describes.has(k)) {
      state.describes.set(k, (async () => {
        if (DEMO) return (await sample()).objects[name] || null;
        return state.api.describe(name);
      })().catch((e) => { state.describes.delete(k); throw e; }));
    }
    return state.describes.get(k);
  },
  async places(target) {
    if (!DEMO) return readPlaces(state.api, target);
    const skip = unreadResult(target);
    if (skip) return skip;
    const d = (await sample()).dependencies || {};
    const key = target.kind === "field" ? `${target.object}.${target.field}` : target.object;
    const e = d[key] || { rows: [] };
    return { status: "ok", rows: e.rows, objectOf: e.objectOf || {}, capped: !!e.capped };
  },
  /** The org's daily API calls {max, remaining}, or null. One GET /limits (the sample in demo mode, with no call). */
  async limits() {
    if (DEMO) {
      const lim = (await sample()).limits;
      return limitsOf(DEMO_LOW_CALLS ? { ...lim, Remaining: 1500 } : lim);
    }
    return state.api ? readLimits(state.api) : null;
  },
  async readerDemo() {
    return DEMO ? (await sample()).readers || {} : null;
  },
  async flows() {
    if (DEMO) return (await sample()).flows.map((f) => f.def);
    return readFlowList(state.api);
  },
  async version(id) {
    if (DEMO) {
      for (const f of (await sample()).flows) if (id in f.versions) return f.versions[id];
      return { error: { message: "Not in the sample" } };
    }
    return readFlowVersion(state.api, id);
  },
};

// ---------- messages ----------

function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}

const plainError = (e, fallback) => (e?.status === 401 ? e.message : isLimitError(e) ? LIMIT_BANNER : fallback);
const rawOf = (e) => (e?.status === 401 ? "" : e?.message || String(e || ""));
const setProgress = (t) => { $("#progress").textContent = t || ""; };

// ---------- connecting ----------

function showOrgLine(o, host, dev) {
  const shown = showOrg($("#org"), { org: o, host, dev });
  document.title = `Where is it used? – ${shown.name || host}`;
}

async function connect() {
  if (DEMO) {
    showDemoOrg($("#org"));
    return true;
  }
  try {
    let session;
    if (DEV) {
      // The dev server holds the org login; the page never sees a session id.
      session = { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf`, metaBase: `${location.origin}/sfmeta` };
    } else if (HOST && typeof chrome !== "undefined" && chrome.cookies) {
      $("#org").textContent = `Connecting to ${HOST}…`;
      session = await findSession(HOST, chrome.cookies);
    } else {
      $("#org").textContent = "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab.";
      return false;
    }
    state.api = new MemoryApi(session);
    const org = await readOrg(state.api, DEV ? "local dev server" : session.apiHost);
    showOrgLine(org, DEV ? "" : session.apiHost, DEV);
    return true;
  } catch (e) {
    $("#org").textContent = isLimitError(e) ? "Not connected: the org's API calls are used up." : `Could not connect${HOST ? " to " + HOST : ""}.`;
    showError(isLimitError(e) ? CONNECT_LIMIT_TEXT : plainError(e, "Could not connect to the org. If you have been away a while, reload the Salesforce tab and try again."), rawOf(e));
    return false;
  }
}

// ---------- the search box: object first, then field (or text) ----------

const find = { items: [], active: -1, seq: 0 };

function closeFind() {
  $("#findList").hidden = true;
  $("#find").setAttribute("aria-expanded", "false");
  $("#find").removeAttribute("aria-activedescendant");
}

function rankedMatches(list, text, limit) {
  const words = searchWords(text);
  const hits = list.filter((x) => matchesWords(`${x.label} ${x.name}`, words));
  const q = words.join(" ");
  const starts = (x) => (q && searchWords(x.label).join(" ").startsWith(q) ? 0 : 1);
  hits.sort((x, y) => starts(x) - starts(y) || x.label.localeCompare(y.label));
  return { items: hits.slice(0, limit), total: hits.length };
}

async function openFind() {
  const my = ++find.seq;
  const input = $("#find");
  const text = input.value.trim();
  let items = [];
  let more = 0;
  try {
    if (!looksLikeId(text)) {
      if (!state.object) {
        if (!state.objects) { setProgress("Reading the list of objects…"); state.objects = await source.objects(); setProgress(""); }
        const m = rankedMatches(state.objects, text, 50);
        items = m.items.map((o) => ({ kind: "object", o }));
        more = m.total - m.items.length;
      } else {
        if (!state.fields) {
          setProgress(`Reading the fields of ${state.object.label}…`);
          const d = await source.describe(state.object.name);
          state.fields = (d?.fields || []).map((f) => ({ name: f.name, label: f.label || f.name }));
          setProgress("");
        }
        const m = rankedMatches(state.fields, text, 50);
        items = m.items.map((f) => ({ kind: "field", f }));
        more = m.total - m.items.length;
      }
    }
  } catch (e) {
    setProgress("");
    showError(plainError(e, "Could not read the list from the org."), rawOf(e));
  }
  if (my !== find.seq) return; // a newer keystroke took over
  if (text) items.unshift(...(looksLikeId(text) ? [{ kind: "text", text }] : []));
  if (text && !looksLikeId(text)) items.push({ kind: "text", text });
  find.items = items;
  find.active = items.length && text ? 0 : -1; // an empty box picks nothing: Enter there must not start a search
  const lis = items.map((it, i) => {
    const attrs = { role: "option", id: `find-opt-${i}`, "aria-selected": String(i === find.active), onmousedown: (e) => { e.preventDefault(); choose(it); }, onmousemove: () => highlight(i) };
    if (it.kind === "text") return el("li", { ...attrs, class: "text" }, el("span", { class: "nm", text: `Find this text in flows and Apex: “${it.text}”` }));
    const x = it.kind === "object" ? it.o : it.f;
    return el("li", attrs, el("span", { class: "nm", text: x.label }), el("span", { class: "api", text: x.name }));
  });
  if (!looksLikeId(text) && !items.some((i) => i.kind !== "text")) lis.unshift(el("li", { class: "none", text: text ? (state.object ? `No field of ${state.object.label} matches that.` : "No object matches that.") : "Nothing to show." }));
  if (more > 0) lis.push(el("li", { class: "none", text: `Showing the first 50 of ${(50 + more).toLocaleString("en-US")} matches. Keep typing to narrow the list.` }));
  $("#findList").replaceChildren(...lis);
  $("#findList").hidden = false;
  input.setAttribute("aria-expanded", "true");
  if (find.active >= 0) input.setAttribute("aria-activedescendant", "find-opt-0");
  else input.removeAttribute("aria-activedescendant");
}

function highlight(i) {
  if (i < 0 || i >= find.items.length) return;
  find.active = i;
  [...$("#findList").querySelectorAll("li[role=option]")].forEach((li, j) => li.setAttribute("aria-selected", String(j === i)));
  const li = document.getElementById(`find-opt-${i}`);
  if (li) { li.scrollIntoView({ block: "nearest" }); $("#find").setAttribute("aria-activedescendant", li.id); }
}

function setObject(obj) {
  state.object = obj;
  state.fields = null;
  $("#objectChip").hidden = !obj;
  $("#objectChipText").textContent = obj ? obj.label : "";
  const input = $("#find");
  input.value = "";
  input.placeholder = obj ? "Type part of a name, for example Status" : "Type part of a name, for example Account";
  setFindLabel();
  $("#examples").hidden = !!obj || !$("#exampleButtons").childElementCount; // the examples are only for the start state
}

const EXAMPLE_OBJECTS = ["Account", "Opportunity", "Case"];

/** "Try: Account · Opportunity · Case": a button only for an object this org has; the row is hidden if there is none. */
async function showExamples() {
  try {
    if (state.object) return;
    if (!state.objects) state.objects = await source.objects();
    if (state.object) return;
    const found = EXAMPLE_OBJECTS.map((n) => state.objects.find((o) => o.name === n)).filter(Boolean);
    $("#exampleButtons").replaceChildren(...found.map((o) => el("button", { type: "button", class: "example", text: o.label, onclick: () => { setObject(o); runObject(o); $("#find").focus(); } })));
    $("#examples").hidden = !found.length;
  } catch { $("#examples").hidden = true; }
}

/** The heading over the box describes the results on screen, so it comes from the search that ran (`state.target`), never from a
 *  pick since: that may still be waiting on the low-calls question, or cancelled. What to do next is added only while the box
 *  still has that search's object (`here`). */
function setFindLabel() {
  const t = state.target;
  const here = !!t && t.kind !== "text" && state.object?.name === t.object;
  let words = "What do you want to find?";
  if (t && state.flowsFailed) words = `The flows could not be read. ${here ? `Pick ${t.kind === "field" ? "another" : "a"} field of ${t.objectLabel} to try again` : words}`;
  else if (t?.kind === "field") words = `Showing the flows that use ${t.fieldLabel} of ${t.objectLabel}${here ? ". Type another field to change it" : ""}`;
  else if (t?.kind === "object") words = `Showing the flows on ${t.objectLabel}${here ? `. Pick a field of ${t.objectLabel} to see only the flows that use it` : ""}`;
  $("#findLabel").textContent = words;
}

/** Back to "no object": the object view (if it is what is on screen) goes away. */
function clearObject() {
  closeLowAsk(); // a waiting low-calls question or a search still reading /limits belongs to the old object
  setObject(null);
  if (state.target?.kind === "object") {
    state.seq++;
    state.target = null;
    state.objectView = null;
    $("#results").hidden = true;
    setProgress("");
  }
  setFindLabel(); // again: an object view that was just hidden is no longer described
}

const runObject = (o) => search({ kind: "object", object: o.name, objectLabel: o.label });

function choose(it) {
  closeFind();
  if (it.kind === "object") { setObject(it.o); runObject(it.o); $("#find").focus(); openFind(); return; }
  if (it.kind === "field") {
    $("#find").value = it.f.label;
    $("#find").select(); // so typing the next name replaces this one
    search({ kind: "field", object: state.object.name, field: it.f.name, objectLabel: state.object.label, fieldLabel: it.f.label });
    return;
  }
  search({ kind: "text", text: it.text });
}

{
  const input = $("#find");
  input.addEventListener("input", openFind);
  input.addEventListener("focus", () => { input.select(); openFind(); });
  input.addEventListener("click", () => { if ($("#findList").hidden) openFind(); });
  input.addEventListener("blur", () => afterPress(closeFind));
  input.addEventListener("keydown", (e) => {
    const open = !$("#findList").hidden;
    if (e.key === "ArrowDown" && open) { highlight(Math.min(find.active + 1, find.items.length - 1)); e.preventDefault(); }
    else if (e.key === "ArrowUp" && open) { highlight(Math.max(find.active - 1, 0)); e.preventDefault(); }
    else if (e.key === "Enter" && open && find.active >= 0) { choose(find.items[find.active]); e.preventDefault(); }
    else if (e.key === "Escape") closeFind();
    else if (e.key === "Backspace" && !input.value && state.object) { clearObject(); openFind(); }
  });
  $("#objectChipClear").addEventListener("click", () => { clearObject(); input.focus(); });
  $("#inactive").addEventListener("change", () => { if (state.target) search(state.target); });
}

// ---------- reading the flows ----------

/** Make sure the flow list and the contents of the needed versions are in memory. Returns the jobs. */
async function ensureFlows(includeInactive) {
  if (!state.defs) {
    setProgress("Reading the list of flows…");
    state.defs = await source.flows();
  }
  const jobs = versionsToRead(state.defs, { includeInactive });
  const before = state.cache.size;
  await readVersions((id) => source.version(id), jobs, state.cache, {
    onProgress: (done, total) => setProgress(total ? `Reading flows: ${done} of ${total}` : ""),
  });
  state.readCalls += state.cache.size - before;
  return jobs;
}

// ---------- running a search ----------

const sinceStart = () => ({ calls0: state.api?.calls ?? 0, hits0: state.api?.hits ?? 0, limit0: state.api?.limitHits ?? 0 });

/** Every search starts here: read the org's API calls once, and when few are left and the search is not already in memory,
 *  wait for the person ("Search anyway" or "Cancel"). Then `run`. */
async function search(target, { limits, begin, anyway = false, forget = false } = {}) {
  const gate = ++state.gate;
  state.lowAsk = null;
  $("#lowWarn").hidden = true;
  const b = begin || sinceStart();
  let lim = limits;
  if (lim === undefined) {
    lim = await source.limits();
    if (gate !== state.gate) return; // a newer search took over
  }
  // "Read again" (forget) counts as not in memory: the memory is emptied only when the search really goes ahead.
  if (!anyway && isLow(lim) && (forget || !isInMemory(target))) {
    $("#lowWarnText").textContent = lowCallsText(lim, state.lastUsed);
    $("#lowWarn").hidden = false;
    state.lowAsk = { target, limits: lim, begin: b, forget };
    return;
  }
  if (forget) forgetKept();
  return run(target, { begin: b, limits: lim, afterLimits: state.api?.calls ?? 0 });
}

/** Would this search be answered from what the page already holds (no new reads worth warning about)? */
function isInMemory(target) {
  if (!state.defs) return false;
  const jobs = versionsToRead(state.defs, { includeInactive: $("#inactive").checked });
  if (!jobs.every((j) => !j.versionId || state.cache.has(j.versionId))) return false;
  return READERS.filter((r) => r.applies(target)).every((r) => state.placesRead.has(r.place)); // which places a search needs depends on what is searched
}

/** Close the low-calls question, drop it, and cancel a search still waiting for /limits. Keeps memory and results. */
function closeLowAsk() {
  state.lowAsk = null;
  ++state.gate;
  $("#lowWarn").hidden = true;
}

$("#lowGo").addEventListener("click", () => {
  const a = state.lowAsk;
  closeLowAsk();
  if (a) search(a.target, { limits: a.limits, begin: a.begin, anyway: true, forget: a.forget });
});
$("#lowCancel").addEventListener("click", closeLowAsk);

function run(target, ctx = {}) {
  const my = ++state.seq;
  const begin = ctx.begin || sinceStart();
  state.meter = { my, ...begin, afterLimits: ctx.afterLimits ?? (state.api?.calls ?? 0), limits: ctx.limits ?? null, flows: false, other: false };
  state.running = true;
  showCostBox({});
  Object.assign(state, startSearchNotes(state.pending));
  state.target = target;
  // One at a time: a second search waits for the first read, then finds everything already in memory.
  state.places = null;
  state.model = null;
  state.cov = null;
  state.coverage = null;
  state.flowCounts = null;
  state.flowsDone = null;
  state.flowsFailed = false;
  state.flowsRaw = "";
  setFindLabel(); // names the search that now runs
  $("#placesPanel").hidden = true;
  $("#coveragePanel").hidden = true;
  showStop(false);
  if (target.kind === "object") loadPlaces(target, my);
  else loadCoverage(target, my);
  state.chain = state.chain.then(() => (target.kind === "object" ? doRunObject(target, my) : doRun(target, my))).catch(() => {});
  return state.chain;
}

// ---------- other places: Salesforce's dependency list ----------

/** What a target is kept under. No object name holds a space, so a text never answers for an object or a field. */
const placesKey = (t) => (t.kind === "text" ? `text ${t.text}` : t.kind === "field" ? `${t.object}.${t.field}` : t.object);

/** Read the other places for a field or an object. Runs beside the flow reading; the panel draws when both are ready. */
async function loadPlaces(target, my) {
  try {
    const result = await readDependency(target);
    if (my !== state.seq) return;
    if (result.status === "failed" && result.error?.raw) state.tech.push(`Other places: ${result.error.raw}`);
    state.places = { target, result };
    maybeDrawPlaces();
  } finally {
    markDone("other", my);
  }
}

/** What Salesforce's dependency list says (cached for the page session, except a failed read or one made while the org stopped answering). */
async function readDependency(target) {
  const key = placesKey(target);
  let result = state.placesCache.get(key);
  if (!result) {
    const limit0 = state.api?.limitHits ?? 0;
    try { result = await source.places(target); } catch (e) { result = { status: "failed", error: { message: e.message, raw: e.message } }; }
    if ((state.api?.limitHits ?? 0) === limit0 && (result.status === "ok" || result.status === "standard" || result.status === "unsupported" || result.status === "notfound")) state.placesCache.set(key, result); // a failed read is tried again
  }
  return result;
}

/** Show or hide the Stop button of the place readers (only while they run for the search on screen). */
function showStop(on) {
  const b = $("#stopReaders");
  b.hidden = !on;
  b.disabled = false;
  b.textContent = "Stop";
}
$("#stopReaders").addEventListener("click", () => {
  state.stopSeq = state.seq;
  const b = $("#stopReaders");
  b.disabled = true;
  b.textContent = "Stopping…";
});

/** Every applicable place reader (flow-usage-readers.js): most places for a standard field, some for a custom one, Apex for a text.
 *  A place that was checked, not stopped, while the org kept answering, counts as "in memory" (`placesRead`), failed items or not:
 *  what could be read is in MemoryApi, for every later search. The answer itself is kept (`readersCache`) only if that holds for
 *  every place and no item failed, so a later search goes through the places again and tries the failed item.
 *  Stop (or a newer search) ends a long read: what was read so far is shown, the rest is named as "stopped". */
async function readPlaceReaders(target, my) {
  const key = placesKey(target);
  let out = state.readersCache.get(key);
  if (!out) {
    const limit0 = state.api?.limitHits ?? 0;
    if (my === state.seq) showStop(true);
    try {
      out = await runReaders(state.api, target, {
        describe: (o) => source.describe(o),
        progress: (t) => { if (my === state.seq) setProgress(t); },
        demo: await source.readerDemo(),
        stopped: () => state.stopSeq === my || my !== state.seq,
      });
    } finally {
      if (my === state.seq) showStop(false);
    }
    const limited = (state.api?.limitHits ?? 0) !== limit0; // the org stopped answering during this read: never kept
    const failed = out.some((r) => (r.result.unread || []).some((u) => u.reason === "failed")); // other reasons would answer the same way again
    const whole = limited ? [] : out.filter((r) => r.result.state === "checked" && !(r.result.unread || []).some((u) => u.reason === "stopped"));
    for (const r of whole) state.placesRead.add(r.place);
    if (out.length && whole.length === out.length && !failed) state.readersCache.set(key, out);
  }
  return out;
}

/** A field or text search: the dependency list (fields only) and the place readers run beside the flow search; the list draws when
 *  all are ready. */
async function loadCoverage(target, my) {
  try {
    const [dep, readers] = await Promise.all([target.kind === "field" ? readDependency(target) : null, readPlaceReaders(target, my)]);
    if (my !== state.seq) return;
    if (dep?.status === "failed" && dep.error?.raw) state.tech.push(`Other places: ${dep.error.raw}`);
    for (const r of readers) if (r.result.state === "notChecked" && r.result.raw) state.tech.push(`${r.place}: ${r.result.raw}`);
    state.cov = { target, dep, readers };
    maybeDrawCoverage();
  } finally {
    markDone("other", my);
  }
}

const NO_FLOWS = { sure: [], possible: [], unreadable: [] };

/** Draw the panel once what it needs is there: the dependency list, and for a field the flow results (they decide which flows are "new"). */
function maybeDrawPlaces() {
  const p = state.places;
  if (!p || p.target !== state.target) return;
  const t = p.target;
  if (t.kind !== "object") return;
  const m = placesModel(p.result, t, null, { flowsFailed: state.flowsFailed });
  state.model = m;
  drawPlaces(m);
}

/** Draw the coverage list once the flow search, the dependency list and the readers are all in. */
function maybeDrawCoverage() {
  const c = state.cov;
  if (!c || c.target !== state.target || state.flowsDone !== c.target) return;
  // With no flow results (the flow read failed) there is nothing to compare with, so the list names every flow Salesforce lists.
  const flows = state.flowsFailed ? { failed: true, raw: state.flowsRaw } : { failed: false, results: state.results, counts: state.flowCounts };
  const m = coverageModel({ target: c.target, flows, dep: c.dep, readers: c.readers });
  state.coverage = m;
  drawCoverage(m);
  if (c.target.kind === "text") {
    const apex = m.lines.find((l) => l.id === "apex");
    $("#summary").textContent = textHeadline({ flows, apex, activeOnly: !$("#inactive").checked });
    if (apex.found) $("#empty").hidden = true; // "no flow contains it" is in the headline; alone here it reads as "not found"
  }
  $("#download").disabled = !canDownload();
}

/** Something to download? Only once the list is drawn, so the file holds the other places too. A text search also downloads when only
 *  flows that could not be read are listed. */
const canDownload = () => !!state.coverage && (state.coverage.canDownload || (state.target.kind === "text" && !!state.results?.unreadable.length));

function itemList(items, tail) {
  return el("ul", {}, items.map((it) => el("li", {},
    el("span", { class: "nm", text: it.name }),
    it.objectLabel ? el("span", { class: "on", text: ` on ${it.objectLabel}` }) : null,
    it.versions > 1 ? el("span", { class: "on", text: versionsNote(it) }) : null,
    howNote(it) ? el("span", { class: "on", text: ` (${howNote(it)})` }) : null,
    it.why ? el("span", { class: "on", text: `: ${it.why}` }) : null)), tail);
}

const COV_CLASS = { checked: "cov-checked", partial: "cov-partial", notChecked: "cov-not" };

function coverageLine(l) {
  const shown = l.listedAbove ? [] : l.items;
  const parts = [
    el("div", { class: "covhead" },
      el("span", { class: "nm", text: l.label }),
      el("span", { class: "covstate", text: statusText(l) }),
      l.via && l.state !== "notChecked" ? el("span", { class: "on", text: `(${l.via})` }) : null),
    l.listedAbove && l.found ? el("p", { class: "hint", text: "Listed above." }) : null,
    l.listedAbove && l.unreadCount ? el("p", { class: "hint", text: "The flows that could not be read are listed under “Could not look inside” above." }) : null,
    l.state === "notChecked" && l.detail ? el("p", { class: "hint", text: l.detail }) : null,
    ...l.notes.map((t) => el("p", { class: "hint", text: t })),
  ];
  if (shown.length) parts.push(el("details", { class: "group", open: shown.length <= 10 }, el("summary", { text: `Found (${shown.length})` }), itemList(shown)));
  if (l.extra.length) parts.push(el("details", { class: "group", open: true }, el("summary", { text: `${l.extraHeading} (${l.extra.length})` }), el("p", { class: "hint", text: l.extraHelp }), itemList(l.extra)));
  if (l.unread.some((u) => u.name)) parts.push(el("details", { class: "group" }, el("summary", { text: `Could not be read (${l.unread.length})` }), el("ul", {}, l.unread.map((u) => el("li", { text: `${u.name || "One item"}: ${REASONS[u.reason]?.short || "could not be read"}` })))));
  if (l.raw) parts.push(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: l.raw })));
  return el("li", { class: `cov ${COV_CLASS[l.state]}` }, parts);
}

function drawCoverage(m) {
  $("#coveragePanel").hidden = false;
  $("#coverageSummary").textContent = m.summary;
  $("#coverageList").replaceChildren(...[...m.lines, ...(m.other ? [m.other] : [])].map(coverageLine));
  $("#coverageNotes").replaceChildren(...m.notes.map((t) => el("li", { text: t })));
  $("#coverageCopyBox").hidden = true;
}

$("#coverageCopy").addEventListener("click", async () => {
  const m = state.coverage;
  const t = state.target;
  if (!m || !t || t.kind === "object") return;
  const title = t.kind === "text" ? `Where is the ${looksLikeId(t.text) ? `record ID ${t.text}` : `text “${t.text}”`}?` : `Where is ${nameWithApi(t.fieldLabel, t.field)} on ${nameWithApi(t.objectLabel, t.object)} used?`;
  const text = coverageTicketText({ title, headline: $("#summary").textContent, model: m });
  const box = $("#coverageCopyBox");
  try {
    await navigator.clipboard.writeText(text);
    box.hidden = false;
    box.replaceChildren(el("p", { class: "hint", text: "Copied. Paste it into your ticket." }));
  } catch {
    const ta = el("textarea", { readonly: true, "aria-label": "Text to copy" });
    ta.value = text;
    box.hidden = false;
    box.replaceChildren(el("p", { class: "hint", text: "Select all and copy." }), ta);
  }
});

function placeItem(it) {
  return el("li", {}, el("span", { class: "nm", text: it.shown }), it.objectLabel ? el("span", { class: "on", text: ` on ${it.objectLabel}` }) : null, it.versions > 1 ? el("span", { class: "on", text: versionsNote(it) }) : null);
}

function drawPlaces(m) {
  $("#placesPanel").hidden = false;
  $("#placesLead").textContent = m.lead;
  const big = m.total > 40;
  $("#placesGroups").replaceChildren(...m.groups.map((g) => el("details", { class: "group", open: !big || g.items.length <= 10 }, el("summary", { text: `${g.label} (${g.items.length})` }), el("ul", {}, g.items.map(placeItem)))));
  $("#placesMissed").replaceChildren(...(m.missed.length ? [el("details", { class: "group", open: true },
    el("summary", { text: `${missedHeading} (${m.missed.length})` }), el("p", { class: "hint", text: missedHelp }), el("ul", {}, m.missed.map(placeItem)))] : []));
  const notes = m.notes.map((n) => el("li", { text: n }));
  if (m.raw) notes.push(el("li", {}, el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: m.raw }))));
  $("#placesNotes").replaceChildren(...notes);
  $("#placesTools").hidden = m.status !== "ok" || m.total === 0;
  $("#placesCopyBox").hidden = true;
}

$("#placesCopy").addEventListener("click", async () => {
  const m = state.model;
  const t = state.target;
  if (!m || !t) return;
  const title = `Where is ${nameWithApi(t.objectLabel, t.object)} used?`;
  const text = ticketText({ title, flowNames: null, model: m });
  const box = $("#placesCopyBox");
  try {
    await navigator.clipboard.writeText(text);
    box.hidden = false;
    box.replaceChildren(el("p", { class: "hint", text: "Copied. Paste it into your ticket." }));
  } catch {
    const ta = el("textarea", { readonly: true, "aria-label": "Text to copy" });
    ta.value = text;
    box.hidden = false;
    box.replaceChildren(el("p", { class: "hint", text: "Select all and copy." }), ta);
  }
});

async function doRun(target, my) {
  if (my !== state.seq) return; // a newer search is already queued
  showError("");
  $("#find").disabled = true;
  try {
    const jobs = await ensureFlows($("#inactive").checked);
    setProgress("Searching…");
    const scans = [];
    for (const job of jobs) {
      const entry = job.versionId ? state.cache.get(job.versionId) : null;
      const why = whyUnreadable(job, entry);
      const base = { def: job.def, versionId: job.versionId, versionKind: job.versionKind };
      if (why) { scans.push({ ...base, error: why }); continue; } // the raw reason is shown under that flow's Technical details
      const r = await scanFlow(entry.metadata, target, { describe: (o) => source.describe(o) });
      scans.push({ ...base, ...r });
    }
    if (my !== state.seq) return;
    state.results = buildResults(scans);
    state.flowCounts = flowCounts(scans);
    state.flowsDone = target;
    setProgress("");
    render();
    maybeDrawCoverage();
  } catch (e) {
    if (my !== state.seq) return; // a newer search replaced this one: its failure must not touch the page
    setProgress("");
    showError(plainError(e, "The flows could not be read. Your user may not be allowed to see them."), rawOf(e));
    if (rawOf(e)) state.tech.push(`Flows: ${rawOf(e)}`); // an expired session has no technical text
    showFlowsNotRead(target);
    if (my === state.seq) { state.flowsRaw = rawOf(e); state.results = null; state.flowsDone = target; maybeDrawCoverage(); } // the other places do not depend on the flow read
  } finally {
    $("#find").disabled = false;
    markDone("flows", my);
  }
}

// ---------- the object view ----------

/** One job per flow: its active version, or (with the tick box) its newest one. */
function onePerFlow(jobs) {
  const seen = new Map();
  for (const j of jobs) if (!seen.has(j.def.id) || j.versionKind === "active") seen.set(j.def.id, j);
  return [...seen.values()];
}

/** What the object view needs from one flow: its start element and its record steps (kept for the page session). */
async function entryOf(job) {
  const base = { def: job.def, versionId: job.versionId, versionKind: job.versionKind };
  if (job.versionId && !state.cache.has(job.versionId)) return base; // not read yet
  const cached = job.versionId ? state.cache.get(job.versionId) : null;
  const why = whyUnreadable(job, cached);
  if (why) return { ...base, error: why };
  let sc = state.scans.get(job.versionId);
  if (!sc) {
    const r = await scanFlow(cached.metadata, null, { describe: (o) => source.describe(o) });
    sc = { start: startInfo(cached.metadata), records: r.records };
    state.scans.set(job.versionId, sc);
  }
  return { ...base, ...sc };
}

async function fieldLabeler(objectName) {
  try {
    const d = await source.describe(objectName);
    const m = new Map((d?.fields || []).map((f) => [f.name.toLowerCase(), f.label || f.name]));
    return (api) => m.get(String(api).toLowerCase()) || api;
  } catch { return (api) => api; }
}

const READ_SLICE = 20; // flows read between two looks at whether a newer search has replaced this one

async function doRunObject(target, my) {
  if (my !== state.seq) return;
  showError("");
  try {
    if (!state.defs) { setProgress("Reading the list of flows…"); state.defs = await source.flows(); }
    const jobs = onePerFlow(versionsToRead(state.defs, { includeInactive: $("#inactive").checked }));
    const labelOf = await fieldLabeler(target.object);
    const show = async (partial) => {
      const entries = [];
      for (const j of jobs) { if (my !== state.seq) return; entries.push(await entryOf(j)); }
      if (my !== state.seq) return;
      state.objectView = buildObjectView(target.object, entries, { labelOf, objectLabel: target.objectLabel, partial });
      state.objectView.unknownSteps = entries.reduce((n, e) => n + (e.records || []).filter((r) => !r.objectKnown).length, 0);
      renderObject(target);
    };
    // First what the list of flows already says (the trigger object's API name), then the contents.
    const mine = jobs.filter((j) => j.def.triggerObjectName && j.def.triggerObjectName.toLowerCase() === target.object.toLowerCase());
    const rest = jobs.filter((j) => !mine.includes(j));
    // Read in slices and look at state.seq between them: when the person has already picked a field (a newer search), this
    // object view stops here instead of reading every remaining flow while the newer search waits behind it in state.chain.
    const uncached = new Set(jobs.map((j) => j.versionId).filter((id) => id && !state.cache.has(id))).size;
    let readSoFar = 0;
    const reader = async (list) => {
      for (let i = 0; i < list.length; i += READ_SLICE) {
        if (my !== state.seq) return;
        const total = await readVersions((id) => source.version(id), list.slice(i, i + READ_SLICE), state.cache, {
          onProgress: (done) => { if (my === state.seq) setProgress(uncached ? `Reading flows: ${readSoFar + done} of ${uncached}` : ""); },
        });
        readSoFar += total;
      }
    };
    await show(true);
    let before = state.cache.size;
    await reader(mine);
    state.readCalls += state.cache.size - before;
    if (my !== state.seq) return;
    await show(true);
    before = state.cache.size;
    await reader(rest);
    state.readCalls += state.cache.size - before;
    if (my !== state.seq) return;
    await show(false);
    if (my !== state.seq) return;
    setProgress("");
    maybeDrawPlaces();
  } catch (e) {
    if (my !== state.seq) return; // a newer search replaced this one: its failure must not touch the page
    setProgress("");
    showError(plainError(e, "The flows could not be read. Your user may not be allowed to see them."), rawOf(e));
    if (rawOf(e)) state.tech.push(`Flows: ${rawOf(e)}`);
    showFlowsNotRead(target);
    maybeDrawPlaces(); // the panel may already say something about the flow results
  } finally {
    markDone("flows", my);
  }
}

// ---------- the cost of a search, what is kept, and "Read again" ----------

/** One part of the search on screen (the flows, or the other places) is done. When both are, say what the search cost. */
function markDone(part, my) {
  const m = state.meter;
  if (!m || m.my !== my || my !== state.seq) return; // a newer search replaced this one
  m[part] = true;
  if (m.flows && m.other && !m.finished) finishSearch(m);
}

function hasKept() {
  return !!(state.api?.memory?.size || state.defs || state.readersCache.size || state.placesCache.size);
}

/** The words under the search box: the banner when the org stopped answering, the cost, and what is kept. */
function showCostBox({ cost = "", kept = "", banner = null, rawBanner = "" }) {
  const b = $("#limitBanner");
  b.hidden = !banner;
  b.replaceChildren();
  if (banner) {
    b.append(banner);
    if (rawBanner) b.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: rawBanner })));
  }
  $("#cost").textContent = cost;
  $("#kept").textContent = kept;
  const again = $("#readAgain");
  again.hidden = !hasKept();
  again.disabled = state.running;
  $("#costBox").hidden = !(banner || cost || kept || !again.hidden);
}

function finishSearch(m) {
  m.finished = true;
  state.running = false;
  const api = state.api;
  const used = api ? api.calls - m.calls0 : 0;
  const fromMemory = api ? api.hits - m.hits0 : 0;
  const limitHit = api ? api.limitHits > m.limit0 : false;
  state.lastUsed = used;
  state.keptAt ||= api?.firstReadAt || new Date();
  const answers = fromMemory + Math.max(0, used - (m.afterLimits - m.calls0));
  showCostBox({
    cost: costLine({ used, usedAfterLimits: api ? api.calls - m.afterLimits : 0, limits: m.limits }),
    kept: hasKept() ? keptLine(api?.firstReadAt || state.keptAt, { fromMemory, answers, demo: DEMO }) : "",
    banner: limitHit ? LIMIT_BANNER : null,
    rawBanner: limitHit ? api.limitRaw : "",
  });
}

/** Empty everything the page kept, then search again for what is on screen (the "Read again" button). */
function forgetKept() {
  state.api?.forget();
  state.readersCache.clear();
  state.placesCache.clear();
  state.cache.clear();
  state.scans.clear();
  state.describes.clear();
  state.defs = null;
  state.readCalls = 0;
  state.objects = null;
  state.fields = null;
  state.placesRead.clear();
  state.keptAt = null;
}

$("#readAgain").addEventListener("click", async () => {
  if (state.running || state.againBusy) return; // disabled while a search runs; a second click while /limits is read does nothing
  if (!state.target) { forgetKept(); showCostBox({}); return; }
  state.againBusy = true;
  try { await search(state.target, { forget: true }); } finally { state.againBusy = false; }
});

// ---------- showing the results ----------

const builderLink = (versionId) => (HOST && isSalesforceHost(HOST) && versionId
  ? `https://${HOST}/builder_platform_interaction/flowBuilder.app?flowId=${encodeURIComponent(versionId)}` : null);

const openLink = (versionId) => {
  const link = builderLink(versionId);
  return link ? el("a", { class: "open", href: link, target: "_blank", rel: "noopener noreferrer", text: "Open in Flow Builder" }) : null;
};

const activeBadge = (d) => el("span", { class: `badge ${d.isActive ? "on" : "off"}`, text: d.isActive ? "Active" : "Not active" });

function stepItem(h, target) {
  if (target.kind === "text") {
    return el("li", {}, el("span", { class: "kind", text: stepName(h) }), h.part ? ` (in ${h.part})` : "", ": found ",
      el("span", { class: "snip", text: `“${h.ref}”` }));
  }
  if (h.detail) return el("li", {}, el("span", { class: "kind", text: stepName(h) }), ": ", h.detail);
  const written = (h.refs || [h.ref]).filter((r) => lcRef(r) !== lcRef(h.field));
  const via = written.length ? el("span", { class: "via", text: ` (written as ${written.join(", ")})` }) : null;
  return el("li", {}, el("span", { class: "kind", text: stepName(h) }), h.part ? ` (in ${h.part})` : "", ": ",
    el("span", { class: `does ${h.action}`, text: h.action }), " ", h.field, via);
}
const lcRef = (s) => String(s).toLowerCase();

function flowItem(scan, list, target, extra) {
  const d = scan.def;
  return el("li", {},
    el("div", { class: "flowhead" },
      el("span", { class: "nm", text: d.label || d.apiName }),
      el("span", { class: "api", text: d.apiName }),
      activeBadge(d),
      openLink(scan.versionId)),
    el("div", { class: "flowmeta", text: `${plainFlowType(d)}. Read: ${versionWords(scan.versionKind, d.isActive).toLowerCase()}.` }),
    extra || null,
    el("ul", { class: "steps" }, uniqueSteps(list, target).map((h) => stepItem(h, target))));
}

/** A flow the page could not look inside: why, in plain words, the raw text folded away, and a link where there is a version to open. */
function unreadableItem(s) {
  return el("li", { class: "unread" },
    el("div", { class: "flowhead" },
      el("span", { class: "nm", text: s.def.label || s.def.apiName }),
      el("span", { class: "api", text: s.def.apiName }),
      activeBadge(s.def),
      openLink(s.versionId)),
    el("p", { class: "why", text: (s.error || s.unreadable).plain }),
    (s.error || s.unreadable).raw ? el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: (s.error || s.unreadable).raw })) : null);
}

const unreadableHelp = (list, isText = false) => `These flows were not searched, so they may ${isText ? "contain the text" : "use it"}. ${list.some((s) => builderLink(s.versionId))
  ? "Where there is an “Open in Flow Builder” link, open that flow and check; for the others, look in Setup."
  : "Look at them in Setup."}`;

function targetText(t) {
  if (t.kind === "text") return looksLikeId(t.text) ? `Searched for the record ID ${t.text} (15 and 18 character forms)` : `Searched for the text “${t.text}”`;
  return `Searched for ${nameWithApi(t.fieldLabel, t.field)} on ${nameWithApi(t.objectLabel, t.object)}`;
}

const objSearchedText = (t) => `Flows for ${nameWithApi(t.objectLabel, t.object)}. Flows are matched to the object by its API name.`;

function drawNotes(notes) {
  $("#notesPanel").hidden = !notes.length;
  $("#notesTitle").textContent = `Notes (${notes.length})`;
  $("#notes").replaceChildren(...notes.map((n) => el("li", { text: n })));
}

/** The flows could not be read: show the view of this target saying so (with the other places under it), and drop whatever an
 *  earlier search left there. */
function showFlowsNotRead(target) {
  const object = target.kind === "object";
  $("#results").hidden = false;
  $("#fieldView").hidden = object;
  $("#objectView").hidden = !object;
  if (object) {
    state.objectView = null;
    $("#objSummary").textContent = `The flows could not be read, so this page cannot say which flows run on or use ${target.objectLabel}.`;
    $("#objSearched").textContent = objSearchedText(target);
    $("#objSections").replaceChildren();
    $("#objDownload").disabled = true;
  } else {
    // "Copy for a ticket" uses this summary as its headline, so it has to be true there too. For a text search whose list is
    // about to be drawn, maybeDrawCoverage writes it (the line is announced, so it is not written twice).
    if (!(target.kind === "text" && state.cov?.target === target)) {
      $("#summary").textContent = `The flows could not be read, so this page cannot say whether any flow ${target.kind === "text" ? "contains that text. Apex classes and triggers are still being read." : "uses it."}`;
    }
    $("#searched").textContent = targetText(target);
    for (const id of ["#flows", "#possible", "#unreadable"]) $(id).replaceChildren();
    for (const id of ["#empty", "#possiblePanel", "#unreadablePanel"]) $(id).hidden = true;
    $("#download").disabled = true; // it comes back when the coverage list has something in it
  }
  state.flowsFailed = true;
  setFindLabel();
  drawNotes(state.tech.filter(Boolean));
}

function renderNotes(extra) {
  const notes = [
    `Read ${state.readCalls.toLocaleString("en-US")} flow ${state.readCalls === 1 ? "version" : "versions"}, one call to Salesforce each${state.api ? `; ${state.api.calls.toLocaleString("en-US")} calls to Salesforce so far on this page` : ""}. They are kept in memory until you close this page, so the next search is quick.`,
    $("#inactive").checked ? "Inactive flows and the newest draft of each flow were included." : "Only the active version of each active flow was read. Tick “Also look in inactive flows and drafts” to include the rest.",
    ...extra,
    HOST && isSalesforceHost(HOST) ? null : "The “Open in Flow Builder” links need this page to be opened from the Salesforce Capability Pack button on a Salesforce tab.",
    ...state.tech,
  ].filter(Boolean);
  drawNotes(notes);
}

function render() {
  const r = state.results;
  const t = state.target;
  $("#results").hidden = false;
  $("#fieldView").hidden = false;
  $("#objectView").hidden = true;
  const activeOnly = !$("#inactive").checked;
  if (t.kind === "field") $("#summary").textContent = fieldHeadline(r, state.flowCounts, { activeOnly });
  // A text search: flows and Apex in one line, written by maybeDrawCoverage when the list is ready now (the line is announced).
  else if (state.cov?.target !== t) $("#summary").textContent = textHeadline({ flows: { failed: false, results: r, counts: state.flowCounts }, activeOnly });
  $("#searched").textContent = targetText(t);
  $("#flows").replaceChildren(...r.sure.map((s) => flowItem(s, s.hits, t)));
  $("#empty").hidden = r.sure.length > 0;
  $("#empty").textContent = r.sure.length ? "" : t.kind === "text" ? "No flow that could be read contains that text." : fieldEmptyText(state.flowCounts);
  $("#download").disabled = !canDownload(); // it comes on when the coverage list is drawn (that counts the other places too)

  $("#possiblePanel").hidden = !r.possible.length;
  $("#possiblePanel").open = r.possible.length > 0 && r.sure.length === 0;
  $("#possibleTitle").textContent = possibleTitle(r);
  $("#possibleHelp").textContent = "A field with this name appears in these steps, but the flow does not say which object it belongs to, the link to it could not be followed, or the step saves a whole record at once.";
  $("#possible").replaceChildren(...r.possible.map((s) => flowItem(s, s.possible, t)));

  $("#unreadablePanel").hidden = !r.unreadable.length;
  $("#unreadableTitle").textContent = `Could not look inside (${r.unreadable.length})`;
  $("#unreadableHelp").textContent = unreadableHelp(r.unreadable, t.kind === "text");
  $("#unreadable").replaceChildren(...r.unreadable.map(unreadableItem));

  renderNotes(["Steps that save a whole record from a variable do not name their fields, so they are listed under Possible matches."]);
}

// ---------- showing the object view ----------

/** One flow in the object view: label, when it runs, active or not, how it starts, its paths and its steps. */
function objectItem(it, { numbered }) {
  const d = it.def;
  const lines = [];
  if (it.unreadable) lines.push(el("p", { class: "why", text: `We could not look inside this flow, so its entry conditions are not shown. ${it.unreadable.plain}` }));
  else if (!it.detailsKnown) lines.push(el("p", { class: "flowmeta", text: "Reading the details of this flow…" }));
  else if (it.conditions) {
    lines.push(el("p", { class: "flowmeta", text: it.conditions.has
      ? `Starts only when: ${it.conditions.text}${it.conditions.changeOnly ? " (and only when the record changes to meet them)" : ""}.`
      : "No entry conditions: it starts for every record." }));
  }
  if (it.paths.length) lines.push(el("p", { class: "flowmeta" }, "Also: ", it.paths.join("; "), it.pathsPartial ? " (details are still being read)" : "", "."));
  return el("li", {},
    el("div", { class: "flowhead" },
      it.band === "low" || it.band === "high" ? el("span", { class: "pos", text: `Trigger order ${it.order}` }) : null,
      el("span", { class: "nm", text: it.label }),
      el("span", { class: "api", text: it.apiName }),
      it.isProcess ? el("span", { class: "tag", text: "Process Builder" }) : null,
      activeBadge(d),
      openLink(it.versionId)),
    el("div", { class: "flowmeta", text: `${metaWords(it)}.` }),
    ...lines,
    it.steps.length ? el("ul", { class: "steps" }, it.steps.map((s) => el("li", {}, s.text))) : null);
}

function objectSection(title, help, items, opts = {}) {
  // Inside a group, a note stands above the flows that have no trigger order (when there are two or more of them).
  const rows = [];
  // The note only mentions flows above when flows with a trigger order of 1 to 1000 are above, and below for 1001 to 2000.
  const above = items.some((x) => x.band === "low");
  const below = items.some((x) => x.band === "high");
  items.forEach((it, i) => {
    if (it.band === "none" && !it.orderKnown && items[i - 1]?.band !== "none") {
      rows.push(el("li", { class: "orderblock" }, el("strong", { text: "No trigger order set. " }), noOrderBlockText({ above, below }).replace(/^No trigger order set\. /, "")));
    }
    rows.push(objectItem(it, opts));
  });
  const body = items.length
    ? el("ul", { class: "flows" }, rows)
    : el("p", { class: "none", text: opts.none || "None." });
  return el("section", { class: "objsec" }, el("h2", { text: `${title} (${items.length})` }), help ? el("p", { class: "hint", text: help }) : null, body);
}

function renderObject(t) {
  const v = state.objectView;
  if (!v) return;
  $("#results").hidden = false;
  $("#fieldView").hidden = true;
  $("#objectView").hidden = false;
  $("#objSummary").textContent = objectSummary(v);
  $("#objSearched").textContent = objSearchedText(t);
  $("#objDownload").disabled = v.partial;
  const sec = (g) => objectSection(g.title, g.help, g.items, { numbered: true, none: "No flow runs here." });
  const processSec = objectSection(v.process.title, v.process.help, v.process.items, { numbered: false, none: v.partial ? "Still reading the other flows." : "None." });
  const sections = [sec(v.groups[0]), processSec, ...v.groups.slice(1).map(sec)];
  sections.push(objectSection("Runs on a schedule over these records", "Scheduled flows whose start names this object.", v.scheduled, { numbered: false, none: v.partial ? "Still reading the other flows." : "None." }));
  sections.push(objectSection("Other flows that change these records", "They create, update or delete these records in a step.", v.changes, { numbered: false, none: v.partial ? "Still reading the other flows." : "None." }));
  sections.push(objectSection("Other flows that only read these records", "They look these records up (Get Records) and change nothing here.", v.reads, { numbered: false, none: v.partial ? "Still reading the other flows." : "None." }));
  if (v.unreadable.length) {
    sections.push(el("details", { class: "panel notes objsec" },
      el("summary", { text: `Could not look inside (${v.unreadable.length})` }),
      el("p", { class: "hint", text: `These flows do not say which object they are about and could not be read, so they may also use ${t.objectLabel} records. ${unreadableHelp(v.unreadable).replace(/^These flows were not searched, so they may use it\. /, "")}` }),
      el("ul", { class: "flows" }, v.unreadable.map(unreadableItem))));
  }
  $("#objSections").replaceChildren(...sections);
  renderNotes([
    `${RUN_ORDER_RULE} This page can't see when a flow was activated, so flows with no trigger order are listed by name. Give each flow a trigger order if the order matters.`,
    v.unknownSteps ? `${v.unknownSteps} record ${v.unknownSteps === 1 ? "step" : "steps"} in the flows could not be tied to an object (a record variable with no known type), so they are not listed.` : null,
  ]);
}

// ---------- download ----------

const stamp = () => localStamp();

function downloadCsv(text, name) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$("#download").addEventListener("click", () => {
  if (!state.results && !state.coverage) return;
  const rows = csvRows(state.results || NO_FLOWS);
  downloadCsv(toCsv(withCoverage(rows, state.coverage)), csvFileName(state.target, stamp()));
});

$("#objDownload").addEventListener("click", () => {
  if (!state.objectView || state.objectView.partial) return;
  downloadCsv(toCsv(withPlaces(objectCsvRows(state.objectView), state.model)), objectCsvFileName(state.target?.object, stamp()));
});

// ---------- start ----------

/** Fill the box from the Setup or record page the person came from (the `object` and `field` in the address). */
async function applyContext() {
  const ctx = contextFromParams(params);
  if (!ctx.object) return;
  try {
    let { object, field } = ctx;
    if (!DEMO) {
      const r = await resolveContext(state.api, ctx);
      object = r.object;
      field = r.field;
      state.pending.push(...r.notes);
    }
    state.objects = await source.objects();
    const obj = state.objects.find((o) => o.name.toLowerCase() === String(object).toLowerCase());
    if (!obj) return;
    setObject(obj);
    if (!field) { runObject(obj); $("#find").focus(); return; } // an object only: the object view runs at once
    const d = await source.describe(obj.name);
    state.fields = (d?.fields || []).map((f) => ({ name: f.name, label: f.label || f.name }));
    const f = state.fields.find((x) => x.name.toLowerCase() === field.toLowerCase());
    if (!f) { runObject(obj); $("#find").focus(); return; }
    $("#find").value = f.label;
    search({ kind: "field", object: obj.name, field: f.name, objectLabel: obj.label, fieldLabel: f.label });
  } catch (e) {
    state.pending.push(`Starting values: ${rawOf(e)}`);
  }
}

async function start() {
  if (!(await connect())) { $("#findRow").hidden = true; return; }
  await applyContext();
  await showExamples();
}

start();
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  let manifestVersion = "";
  try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", {
    href: issueUrl({ kind, tool: FEEDBACK_TOOLS.flows, version }), target: "_blank", rel: "noopener noreferrer", text,
  });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
