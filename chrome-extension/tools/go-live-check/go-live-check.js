// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The "Did everything reach production?" page. Read-only. DOM is built with textContent only (org data is never parsed as HTML).
// Nothing is stored: the chosen org, the facts read and the rows the person hid live in this page's memory and are gone on reload.

import { SfApi, findSession } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { choiceLabel, sameOrg, id15, orgListMessage, SAME_ORG_TEXT, orgSideNames } from "../../shared/orgs-logic.js";
import { findOtherOrgs } from "../../shared/orgs-read.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import { readOrgFacts, readPermissionable, readFieldLabels } from "./go-live-check-read.js";
import { createRunGuard, runComparison } from "./go-live-check-run.js";
import {
  KINDS, LISTS, NOT_COMPARED, readDoneText, kindCounts, hiddenRows, hiddenGroups, groupRows, groupRowIds, rowMatches, kindLine, verdict,
  defaultDirection, orgKind, orgKindLabel, csvText, plural, hideLabel, unhideLabel,
} from "./go-live-check-logic.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const PAGE_ROWS = 500; // rows drawn at once per kind; "Show more" draws the rest, the download always has every shown row
const OPEN_ALL_UNDER = 40; // a kind with this many rows or fewer shows its groups open

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const fmt = (n) => Number(n).toLocaleString("en-US");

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

/** Replace the children of a node. A null, undefined or false child is skipped (replaceChildren would write the word "null"). */
function fill(node, ...children) {
  node.replaceChildren(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
}

const DEMO_THIS = "Example Production"; // the made-up org of this tab in the demo (the other made-up orgs are in samples/go_live_check_demo.json)

const guard = createRunGuard();

const state = {
  api: null,
  orgThis: null, // {id, name, host, isSandbox, edition, trial}: the org of this tab
  choices: [], skipped: [], chosen: null, // the other orgs found, and the one picked ({..., api})
  demo: { orgs: [] },
  thisIsFrom: false, // direction: is the org of this tab "from"?
  running: false,
  finished: false, // every list of the result is read
  prog: { from: {}, to: {} },
  result: null,
  hidden: new Set(), // ids of rows the person hid (memory only)
  shown: {}, // rows drawn per kind, and which groups the person opened or closed
  search: "",
  raw: [],
  stoppedByPerson: false,
};

const fromOrg = () => (state.thisIsFrom ? state.orgThis : state.chosen);
const toOrg = () => (state.thisIsFrom ? state.chosen : state.orgThis);
const apiOf = (org) => (org === state.orgThis ? state.api : org?.api);

function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}
const plainError = (e, fallback) => (e?.status === 401 ? e.message : fallback);
const rawOf = (e, fallback) => (e?.status === 401 ? "" : e?.message || String(e || fallback));

// ---------- connecting ----------

/** The badge of an org: "Production" only for a real production org; the others say what they are. */
function orgBadge(o) {
  const k = orgKind(o);
  if (!k) return null;
  const text = k === "production" ? "Production" : k === "sandbox" ? "Sandbox" : orgKindLabel(o);
  return el("span", { class: `badge ${k === "production" ? "prod" : k === "unknown" ? "demo" : "sbx"}`, text });
}

function showOrg(o) {
  fill($("#org"), el("strong", { text: o.name || o.host }), " ", orgBadge(o), o.host ? " " : null, o.host ? el("span", { class: "host", text: o.host }) : null);
  document.title = `Did everything reach production? – ${o.name || o.host}`;
}

async function connect() {
  if (DEMO) {
    $("#org").replaceChildren(el("span", { class: "badge demo", text: "DEMO" }), " Made-up sample orgs, no org connected");
    const sample = await (await fetch("../../samples/go_live_check_demo.json")).json();
    state.demo.orgs = sample.orgs || [];
    const mine = state.demo.orgs.find((o) => o.name === DEMO_THIS) || state.demo.orgs[0];
    state.orgThis = { id: mine.id, name: mine.name, host: mine.host, isSandbox: mine.isSandbox, edition: mine.edition, trial: mine.trial };
    refreshOrgs();
    return;
  }
  let session = null;
  try {
    if (DEV) {
      session = { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf` };
    } else if (HOST && typeof chrome !== "undefined" && chrome.cookies) {
      $("#org").textContent = `Connecting to ${HOST}…`;
      session = await findSession(HOST, chrome.cookies);
    } else {
      $("#org").textContent = "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab.";
      $$(".org-only").forEach((n) => (n.hidden = true));
      return;
    }
    state.api = new SfApi(session);
    const org = await readOrg(state.api, DEV ? "local dev server" : session.apiHost);
    state.orgThis = { id: org.id, name: org.name, host: DEV ? "local dev server" : session.apiHost, isSandbox: org.isSandbox, edition: org.edition, trial: org.trial };
    showOrg(state.orgThis);
    refreshOrgs();
  } catch (e) {
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    showError(plainError(e, "Could not connect to the org. If you have been away a while, reload the Salesforce tab and try again."), rawOf(e));
  }
}

// ---------- the other org ----------

async function refreshOrgs() {
  $("#orgRefresh").disabled = true;
  $("#orgStatus").textContent = "Looking for other open orgs…";
  let found = { choices: [], skipped: [], message: "" };
  try {
    const tabs = !DEMO && !DEV && typeof chrome !== "undefined" && chrome.tabs && chrome.cookies ? await chrome.tabs.query({}) : null;
    found = await findOtherOrgs({
      ownOrgId: state.orgThis?.id,
      demoOrgs: DEMO ? state.demo.orgs.filter((o) => !sameOrg(o.id, state.orgThis.id)).map((o) => ({ id: o.id, name: o.name, host: o.host, isSandbox: o.isSandbox, edition: o.edition, trial: o.trial, demo: o })) : null,
      dev: DEV,
      tabs,
    });
  } catch (e) {
    found.skipped.push({ host: "(tabs)", reason: e?.message || String(e) });
  }
  state.choices = found.choices;
  state.skipped = found.skipped;
  if (state.chosen && !state.choices.some((c) => sameOrg(c.id, state.chosen.id))) chooseOrg(null);
  $("#orgRefresh").disabled = false;
  $("#orgStatus").textContent = "";
  const sel = $("#orgB");
  sel.replaceChildren(
    el("option", { value: "", text: state.choices.length ? "Choose the other org…" : "No other org found" }),
    ...state.choices.map((c) => el("option", { value: id15(c.id), text: `${choiceLabel(c)}${orgKind(c) ? ` – ${orgKindLabel(c).toLowerCase()}` : ""}` })));
  if (state.chosen) sel.value = id15(state.chosen.id);
  $("#orgMsg").textContent = orgListMessage(state.choices.length, state.skipped, found.message);
  $("#orgTech").hidden = !state.skipped.length;
  $("#orgTechText").textContent = state.skipped.map((s) => `${s.host}: ${s.reason}`).join("\n");
}

/** Everything of an earlier comparison goes: the reads stop (and never write into the page again), the buttons come back,
 *  the read table, the results, the hidden rows and the search are cleared. Used for every change of org or direction. */
function cancelRun() {
  guard.cancel();
  state.running = false;
  state.finished = false;
  state.result = null;
  state.raw = [];
  state.prog = { from: {}, to: {} };
  state.hidden = new Set();
  state.shown = {};
  state.search = "";
  state.stoppedByPerson = false;
  $("#search").value = "";
  $("#results").hidden = true;
  $("#readGrid").hidden = true;
  $("#readGrid").replaceChildren();
  $("#runStatus").textContent = "";
  $("#stop").hidden = true;
  $("#stop").disabled = false;
  $("#swap").disabled = false;
  showError("");
}

function chooseOrg(choice) {
  if (choice && sameOrg(choice.id, state.orgThis?.id)) {
    $("#orgMsg").textContent = SAME_ORG_TEXT;
    $("#orgB").value = state.chosen ? id15(state.chosen.id) : "";
    return;
  }
  cancelRun();
  state.chosen = choice;
  $("#dirNote").textContent = "";
  if (choice) {
    const d = defaultDirection(state.orgThis, choice);
    state.thisIsFrom = d.from === state.orgThis;
    $("#dirNote").textContent = d.note;
  }
  drawDirection();
}

function drawDirection() {
  const ok = !!state.chosen;
  $("#dirPanel").hidden = !ok;
  if (!ok) return;
  const names = orgSideNames(fromOrg(), toOrg());
  const box = (id, label, o, name) => $(id).replaceChildren(
    el("div", { class: "dir-label", text: label }),
    el("div", { class: "dir-name" }, name, " ", orgBadge(o)),
    el("div", { class: "dir-host", text: o.host || "" }));
  box("#dirFrom", "From (where the work was built)", fromOrg(), names.a);
  box("#dirTo", "To (where it should have arrived)", toOrg(), names.b);
  $("#run").disabled = state.running;
}

$("#orgRefresh").addEventListener("click", refreshOrgs);
$("#orgB").addEventListener("change", (e) => chooseOrg(state.choices.find((c) => id15(c.id) === e.target.value) || null));
$("#swap").addEventListener("click", () => {
  if (!state.chosen) return;
  cancelRun(); // a change of direction: the old result and its read table name the wrong direction
  state.thisIsFrom = !state.thisIsFrom;
  $("#dirNote").textContent = "";
  drawDirection();
});

// ---------- reading ----------

const LIST_ORDER = ["flows", "rules", "jobs", "fields", "access", "objects"];
const LIST_SHORT = { flows: "Flows", rules: "Validation rules", jobs: "Scheduled jobs", fields: "Custom fields", access: "Field access settings", objects: "Objects" };

function drawReadGrid() {
  const grid = $("#readGrid");
  grid.hidden = false;
  const names = orgSideNames(fromOrg(), toOrg());
  const cell = (label, side, id) => {
    const p = state.prog[side][id];
    return el("td", { class: `status ${p?.cls || ""}`, "data-label": label, text: p?.text || "waiting" });
  };
  grid.replaceChildren(el("table", {},
    el("thead", {}, el("tr", {}, el("th", { text: "Being read" }), el("th", { text: `From: ${names.a}` }), el("th", { text: `To: ${names.b}` }))),
    el("tbody", {}, ...LIST_ORDER.map((id) => el("tr", {},
      el("td", { class: "listname", text: LIST_SHORT[id] }),
      cell(`From: ${names.a}`, "from", id), cell(`To: ${names.b}`, "to", id))))));
}

function setProg(side, id, text, cls = "") {
  state.prog[side][id] = { text, cls };
  drawReadGrid();
}

const doneText = readDoneText;

/** The reader of one org for `runComparison`: the real reads, or (demo) the made-up facts. */
function readerOf(org) {
  if (DEMO) {
    return async (opts) => {
      const d = org.demo || state.demo.orgs.find((o) => sameOrg(o.id, org.id));
      opts.onVersion(!!d.facts.versionListFailed);
      for (const id of LIST_ORDER) {
        const l = d.facts.lists[id];
        opts.progress(id, doneText(l), l.status === "ok" ? "done" : "bad");
        opts.onList(id, l);
      }
      return d.facts;
    };
  }
  return (opts) => readOrgFacts(apiOf(org), {
    ...opts,
    onList: (id, l) => { opts.progress(id, doneText(l), l.status === "ok" ? "done" : "bad"); opts.onList(id, l); },
  });
}

async function runCompare() {
  if (state.running || !state.chosen) return;
  const from = fromOrg();
  const to = toOrg();
  state.running = true;
  state.finished = false;
  state.result = null;
  state.raw = [];
  state.prog = { from: {}, to: {} };
  state.stoppedByPerson = false;
  state.shown = {};
  const run = guard.begin(); // every older run is no longer current: its reads stop and it never writes here again
  showError("");
  $("#results").hidden = true;
  $("#run").disabled = true;
  $("#stop").hidden = false;
  $("#stop").disabled = false;
  $("#runStatus").textContent = "Reading both orgs. Each kind is shown as soon as it is read; the field access settings take a few minutes in a big org.";
  drawReadGrid();
  const earlier = guard.idle(); // an earlier comparison finishes its last request first: two never run side by side
  const work = (async () => {
    await earlier;
    if (!guard.isCurrent(run)) return;
    const toDemo = DEMO ? (to.demo || state.demo.orgs.find((o) => sameOrg(o.id, to.id))) : null;
    const fromDemo = DEMO ? (from.demo || state.demo.orgs.find((o) => sameOrg(o.id, from.id))) : null;
    await runComparison({
      fromOrg: from, toOrg: to,
      read: { from: readerOf(from), to: readerOf(to) },
      readPermissions: DEMO
        ? async (cands, o) => new Map(cands.map((c) => { const v = toDemo.permissionable?.[c.key]; if (typeof v !== "boolean") o.why?.set(c.key, "field"); return [c.key, typeof v === "boolean" ? v : null]; }))
        : (cands, o) => readPermissionable(apiOf(to), cands, o),
      readLabels: DEMO
        ? async (rows) => new Map(Object.entries(fromDemo.fieldLabels || {}).filter(([k]) => rows.some((r) => r.key === k)))
        : (rows, o) => readFieldLabels(apiOf(from), rows, o),
      shouldStop: () => guard.shouldStop(run),
      isCurrent: () => guard.isCurrent(run),
      onProgress: (side, id, text, cls) => setProg(side, id, text, cls),
      onUpdate: (result, { finished, stopped, facts }) => {
        if (!guard.isCurrent(run)) return;
        state.result = result;
        state.stoppedByPerson = stopped;
        state.finished = finished;
        collectRaw(facts);
        const waiting = result.kinds.filter((k) => k.state === "reading").map((k) => k.title.toLowerCase());
        $("#runStatus").textContent = finished ? "" : waiting.length ? `Still reading: ${waiting.join(", ")}. What is ready is shown below.` : "Finishing…";
        draw();
      },
    });
  })();
  guard.track(work);
  try {
    await work;
  } catch (e) {
    if (guard.isCurrent(run)) showError(plainError(e, "The comparison could not be finished. Reload the Salesforce tabs and try again."), rawOf(e));
  } finally {
    if (guard.isCurrent(run)) {
      state.running = false;
      $("#run").disabled = false;
      $("#stop").hidden = true;
      $("#runStatus").textContent = "";
      if (state.result) { state.finished = true; draw(); }
    }
  }
}

/** The raw Salesforce texts of lists that failed, for "Technical details". */
function collectRaw(facts) {
  state.raw = [];
  for (const [side, label] of [["from", "From"], ["to", "To"]]) {
    for (const id of LIST_ORDER) {
      const l = facts?.[side]?.lists?.[id];
      if (l?.raw) state.raw.push(`${label} org, ${LISTS[id]}: ${l.raw}`);
    }
  }
}

$("#run").addEventListener("click", runCompare);
$("#stop").addEventListener("click", () => { guard.stop(); $("#stop").disabled = true; $("#runStatus").textContent = "Stopping…"; });

// ---------- results ----------

function draw() {
  const r = state.result;
  if (!r) return;
  $("#results").hidden = false;
  const v = verdict(r, state.hidden);
  const vEl = $("#verdict");
  vEl.className = `verdict ${v.level}`;
  vEl.textContent = v.text;
  $("#verdictLines").replaceChildren(...v.lines.map((t) => el("li", { text: t })));
  $("#verdictSub").textContent = state.stoppedByPerson ? "You stopped the reading early, so some lists are partial." : "";
  $("#csv").disabled = !state.finished;
  $("#csvHint").textContent = state.finished ? "" : "The download is ready when every list is read.";
  const counts = kindCounts(r, state.hidden);

  $("#cards").replaceChildren(...r.kinds.map((k) => {
    const c = counts[k.id];
    const line = kindLine(k, c, state.hidden);
    return el("div", { class: `card ${c.shown ? "has" : ""}`, role: "button", tabindex: "0", onclick: () => jumpTo(k.id), onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); jumpTo(k.id); } } },
      el("div", { class: "card-title" }, el("span", { text: k.title }), el("b", { text: k.state === "notCompared" ? "–" : k.state === "reading" ? "…" : String(c.shown) })),
      el("div", { class: "card-line", text: line }));
  }));

  $("#kinds").replaceChildren(...r.kinds.map((k) => kindSection(r, k, counts[k.id])));

  const hid = hiddenRows(r, state.hidden);
  $("#hiddenPanel").hidden = !hid.length;
  $("#hiddenTitle").textContent = `Hidden by you (${hid.length})`;
  const hg = hiddenGroups(r, state.hidden);
  $("#hiddenGroups").replaceChildren(...hg.map((g) => el("div", { class: "hiddengroup" },
    el("span", { text: `${g.kindTitle}: ${g.title} (${g.hidden} of ${g.total} hidden)` }), " ",
    el("button", { text: "Bring this group back", "aria-label": `Bring back the group ${g.title} of ${g.kindTitle.toLowerCase()}`, "data-unhide-group": `${g.kind}|${g.groupId}`, onclick: () => unhideGroup(g.kind, g.groupId) }))));
  $("#hiddenTable").replaceChildren(el("table", {}, el("thead", {}, el("tr", {}, el("th", { text: "Kind" }), el("th", { text: "What" }), el("th", { text: "" }))),
    el("tbody", {}, ...hid.map((row) => el("tr", {}, el("td", { "data-label": "Kind", text: KINDS.find((k) => k.id === row.kind).title }), el("td", { "data-label": "What", text: row.code === "objectMissing" ? `Object ${row.label}` : row.label }),
      el("td", { class: "act" }, el("button", { text: "Bring back", "data-unhide-id": row.id, "aria-label": unhideLabel(row), onclick: (e) => unhideRow(row, e.currentTarget) })))))));

  $("#notCompared").replaceChildren(...NOT_COMPARED.map((t) => el("li", { text: t })));
  const notes = [...r.notes, ...r.caveats];
  $("#notesPanel").hidden = !notes.length && !state.raw.length;
  $("#notesTitle").textContent = `Notes (${notes.length})`;
  fill($("#notes"), ...notes.map((t) => el("li", { text: t })),
    state.raw.length ? el("li", {}, el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: state.raw.join("\n") }))) : null);
}

function jumpTo(id) {
  const d = document.getElementById(`kind-${id}`);
  if (d) { d.open = true; d.scrollIntoView({ block: "start" }); }
}

// ---------- hiding and bringing back, with the keyboard focus kept ----------

/** Put the keyboard focus back after the page was drawn again: on the button of `nextHideId` in the kind, or the kind's heading. */
function refocus({ kindId, nextHideId = null, fallbacks = [] }) {
  const box = kindId ? document.getElementById(`kind-${kindId}`) : null;
  const target = (nextHideId && box && $$("button[data-hide-id]", box).find((b) => b.dataset.hideId === nextHideId))
    || fallbacks.map((f) => (typeof f === "function" ? f() : $(f))).find(Boolean)
    || (box && $("summary", box)) || $("#verdict");
  target?.focus({ preventScroll: false });
}

/** The row buttons of a kind that come after `anchor` (and are not about to be hidden), nearest first, then the ones before it. */
function neighbours(anchor, skipIds) {
  const box = anchor?.closest(".kindbox");
  if (!box) return { kindId: null, nextHideId: null };
  const btns = $$("button[data-hide-id]", box);
  const i = btns.indexOf(anchor);
  const after = btns.slice(i + 1).map((b) => b.dataset.hideId);
  const before = btns.slice(0, Math.max(i, 0)).reverse().map((b) => b.dataset.hideId);
  return { kindId: box.id.replace(/^kind-/, ""), nextHideId: [...after, ...before].find((id) => !skipIds.includes(id)) || null };
}

function hideRows(ids, anchor) {
  const { kindId, nextHideId } = neighbours(anchor, ids);
  for (const id of ids) state.hidden.add(id);
  draw();
  refocus({ kindId, nextHideId });
}

function unhideRow(row, button) {
  const btns = $$("button[data-unhide-id]");
  const i = btns.indexOf(button);
  const nextId = (btns[i + 1] || btns[i - 1])?.dataset.unhideId;
  state.hidden.delete(row.id);
  draw();
  const next = nextId && $$("button[data-unhide-id]").find((b) => b.dataset.unhideId === nextId);
  (next || $$("button[data-hide-id]").find((b) => b.dataset.hideId === row.id) || $("#unhideAll:not([hidden])") || $("#verdict"))?.focus();
}

function unhideGroup(kindId, groupId) {
  const k = state.result.kinds.find((x) => x.id === kindId);
  for (const id of groupRowIds(k, groupId)) state.hidden.delete(id);
  draw();
  ($$("button[data-unhide-group]")[0] || $("#unhideAll:not([hidden])") || $(`#kind-${kindId} > summary`) || $("#verdict")).focus();
}

$("#unhideAll").addEventListener("click", () => { state.hidden = new Set(); draw(); $("#verdict").focus(); });
$("#search").addEventListener("input", (e) => { state.search = e.target.value; draw(); });

// ---------- one kind ----------

function rowCells(r) {
  const apiLine = r.api && r.api !== r.label ? (r.object && r.object !== r.api ? `${r.object} · ${r.api}` : r.api) : (r.object && r.object !== r.label ? r.object : null);
  const what = el("td", { class: "what", "data-label": "What" }, r.code === "objectMissing" ? el("span", { class: "tag solo", text: "Object" }) : null, r.code === "objectMissing" ? " " : null, r.label,
    ...r.tags.map((t) => el("span", { class: "tag", text: t })),
    r.unchecked ? el("span", { class: "tag warn", text: "could not be checked" }) : null,
    apiLine ? el("div", { class: "api", text: apiLine }) : null,
    r.fieldNames?.length ? el("details", { class: "fieldnames" }, el("summary", { text: `${plural(r.fieldNames.length, "custom field")} under it` }), el("div", { text: r.fieldNames.join(", ") })) : null);
  return [what, el("td", { class: "problem", "data-label": "What is wrong", text: r.problem }), el("td", { class: "fix", "data-label": "What to do", text: r.fix })];
}

function rowTable(rows) {
  return el("div", { class: "tablewrap" }, el("table", { class: "rows" },
    el("thead", {}, el("tr", {}, el("th", { text: "What" }), el("th", { text: "What is wrong" }), el("th", { text: "What to do" }), el("th", { text: "" }))),
    el("tbody", {}, ...rows.map((r) => el("tr", {}, ...rowCells(r),
      el("td", { class: "act" }, el("button", { text: "Hide", "data-hide-id": r.id, "aria-label": hideLabel(r), title: "Hide this row: it is expected to differ", onclick: (e) => hideRows([r.id], e.currentTarget) })))))));
}

function kindSection(result, k, c) {
  const open = state.shown[`open-${k.id}`] ?? (c.shown > 0 || c.unchecked > 0 || k.state !== "compared");
  const box = el("details", { class: "panel kindbox", id: `kind-${k.id}` });
  box.open = open;
  box.addEventListener("toggle", () => { state.shown[`open-${k.id}`] = box.open; });
  const countText = k.state === "notCompared" ? "not compared" : k.state === "reading" ? "reading…" : `${c.shown}${c.hidden ? ` (+${c.hidden} hidden)` : ""}`;
  box.append(el("summary", {}, k.title, el("span", { class: `count ${k.state === "notCompared" || k.state === "reading" ? "zero" : c.shown ? "some" : "zero"}`, text: countText })));
  if (k.state === "notCompared") {
    box.append(el("div", { class: "kindnote", text: `Not compared. ${k.reason}` }));
    return box;
  }
  if (k.state === "reading") {
    box.append(el("div", { class: "kindnote", text: `Not read yet. ${k.reason} Nothing is said about this kind until it is read, and it is not an all-clear.` }));
    return box;
  }
  if (k.state === "partial") box.append(el("div", { class: "kindnote", text: `Only partly compared. ${k.reason} The differences below are real, but there may be more.` }));
  const rows = k.rows.filter((r) => !state.hidden.has(r.id));
  if (!rows.length) {
    box.append(el("div", { class: "kindnote none", text: c.hidden || c.uncheckedHidden ? "Nothing left. Every row of this kind is hidden by you." : k.state === "partial" ? "No differences found in the part that could be compared." : "No differences of this kind." }));
    return box;
  }
  if (k.id === "fieldsMissing" || k.rows.some((r) => r.unchecked)) box.append(el("div", { class: "kindnote summary", text: kindLine(k, c, state.hidden) }));
  const matches = state.search ? rows.filter((r) => rowMatches(r, state.search)) : rows;
  if (state.search) box.append(el("div", { class: "help", text: `${fmt(matches.length)} of ${fmt(rows.length)} rows match "${state.search}".` }));
  if (!matches.length) {
    box.append(el("div", { class: "kindnote none", text: "No row of this kind matches what you typed." }));
    return box;
  }
  const limit = state.shown[k.id] || PAGE_ROWS;
  const groups = groupRows(matches);
  const grouped = groups.some((g) => g.title);
  let budget = limit;
  let drawn = 0;
  if (!grouped) {
    const part = matches.slice(0, budget);
    drawn = part.length;
    box.append(rowTable(part));
  } else {
    for (const g of groups) {
      if (budget <= 0) break;
      const part = g.rows.slice(0, budget);
      budget -= part.length;
      drawn += part.length;
      const gkey = `g|${k.id}|${g.id}`;
      const gOpen = state.shown[gkey] ?? (!!state.search || matches.length <= OPEN_ALL_UNDER || g.rank === 3);
      const gbox = el("details", { class: "group" });
      gbox.open = gOpen;
      gbox.addEventListener("toggle", () => { state.shown[gkey] = gbox.open; });
      const whole = groupRowIds(k, g.id);
      const left = whole.filter((id) => !state.hidden.has(id)).length;
      gbox.append(el("summary", {}, el("span", { class: "gtitle", text: g.title }), el("span", { class: "gcount", text: ` ${g.rows.length}${g.rows.length !== left ? ` of ${left}` : ""}` })));
      gbox.append(el("div", { class: "groupbar" },
        el("button", { text: `Hide this group (${plural(left, "row")})`, "aria-label": `Hide the group ${g.title} of ${k.title.toLowerCase()} (${plural(left, "row")})`, title: "Hide every row of this group: they are expected to differ", "data-hide-group": g.id, onclick: (e) => hideRows(whole, e.currentTarget) })));
      gbox.append(rowTable(part));
      box.append(gbox);
    }
  }
  if (matches.length > drawn) {
    box.append(el("div", { class: "moreline" }, `Showing ${fmt(drawn)} of ${fmt(matches.length)}${state.search ? " that match" : ""}. The download has every row that is not hidden.`,
      el("button", { text: `Show ${fmt(Math.min(PAGE_ROWS, matches.length - drawn))} more`, onclick: () => { state.shown[k.id] = limit + PAGE_ROWS; draw(); } }),
      el("button", { text: "Show all", onclick: () => { state.shown[k.id] = matches.length; draw(); } })));
  } else if (matches.length > 5) {
    box.append(el("div", { class: "moreline", text: `Showing ${fmt(drawn)} of ${fmt(matches.length)}${state.search ? " that match" : ""}.` }));
  }
  return box;
}

// ---------- download ----------

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $$(".menu").forEach((m) => { m.open = false; });
}
const safe = (s) => String(s || "").replace(/[^\w.-]+/g, "_").slice(0, 60);
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");

$("#csv").addEventListener("click", () => {
  if (!state.result || !state.finished) return;
  const n = state.result.names;
  download(`go-live-check_${safe(n.from)}_to_${safe(n.to)}_${stamp()}.csv`, csvText(state.result, state.hidden), "text/csv");
});
document.addEventListener("click", (e) => { if (!e.target.closest(".menu")) $$(".menu").forEach((m) => { m.open = false; }); });

connect();
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  let manifestVersion = "";
  try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", {
    href: issueUrl({ kind, tool: FEEDBACK_TOOLS.golive, version }), target: "_blank", rel: "noopener noreferrer", text,
  });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
