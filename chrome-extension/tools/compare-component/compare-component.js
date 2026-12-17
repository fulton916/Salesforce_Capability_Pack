// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The "Compare one flow, class or rule between two orgs" page. Read-only. DOM is built with textContent only (org data is never parsed as HTML).
// Nothing is stored: the other org, the names read and the two versions live in this page's memory and are gone on reload.

import { SfApi, findSession } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { choiceLabel, sameOrg, id15, orgListMessage, SAME_ORG_TEXT, orgSideNames } from "../../shared/orgs-logic.js";
import { findOtherOrgs } from "../../shared/orgs-read.js";
import { searchWords, matchesWords } from "../../shared/pick.js";
import { showOrg, showDemoOrg } from "../../shared/org-line.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import { readNames, readSide } from "./compare-component-read.js";
import { createDemoFetch } from "./compare-component-demo.js";
import {
  KINDS, kindById, unionItems, presenceText, defaultSides, onlyOtherOrg, orgKind, orgKindLabel, compareSides, copyText, enterRow, diffFileName, foldPlan, inlineParts, sideNote,
} from "./compare-component-logic.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const LIST_ROWS = 100; // names drawn in the picker at a time ("Show more" draws the next ones; the count says X of Y)
const CONTEXT = 3; // unchanged lines shown around a change

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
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

const DEMO_THIS = "Example Production"; // the made-up org of this tab in the demo
const DEMO_HINTS = [
  "Apex class: Invoice_Totals differs in several places (a changed line, a new method, a removed method). Account_Helper is the same. Sandbox_Only_Class is only in the sandbox. Billing_Engine is from an installed package, so Salesforce hides its code. Legacy_Export could not be read in production.",
  "Flow: Update_Account_Rating differs only by canvas positions, so it says the two versions are the same; tick \"Include canvas positions\" to see them. Lead_Routing has a real change. Case_Escalation is active in the sandbox and not active in production (the page says which version it shows).",
  "Validation rule: Account.Require_Industry differs. Contact.Require_Phone and Account.Require_Phone share a rule name but are different rules on different objects.",
  "Try \"Ignore spacing\", \"Copy for a ticket\" and the two Download buttons.",
];

const state = {
  api: null, orgThis: null, // the org of this tab: {id, name, host, isSandbox, edition, trial}
  choices: [], skipped: [], chosen: null, // other orgs found, and the one picked ({..., api})
  demoSample: null,
  leftIsThis: true, // this tab's org is on the left (the production org goes on the right when the other is known not to be production)
  kind: "class",
  lists: new Map(), // `${orgKey}|${kind}` -> promise of {status, items, ...}
  listsDone: new Map(), // same key -> the settled value
  rows: [], // the union of the names of both orgs for the kind
  listShown: LIST_ROWS,
  picked: null, // the row picked
  run: 0, // grows with every new read; an answer of an older run is dropped
  sides: null, // {a, b}: what was read
  cmp: null,
  view: "changes",
  ignoreSpace: false,
  positions: false,
  expanded: new Set(), // folds the person opened
};

const leftOrg = () => (state.leftIsThis ? state.orgThis : state.chosen);
const rightOrg = () => (state.leftIsThis ? state.chosen : state.orgThis);
const apiOf = (org) => (org === state.orgThis ? state.api : org?.api);
const orgKey = (org) => id15(org?.id);
const names = () => orgSideNames(leftOrg(), rightOrg());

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

function orgBadge(o) {
  const k = orgKind(o);
  if (!k) return null;
  const text = k === "production" ? "Production" : k === "sandbox" ? "Sandbox" : orgKindLabel(o);
  return el("span", { class: `badge ${k === "production" ? "prod" : k === "unknown" ? "unknown" : "sbx"}`, text });
}

// ---------- connecting ----------

async function connect() {
  if (DEMO) {
    showDemoOrg($("#org"));
    $("#demoTry").hidden = false;
    $("#demoTrySummary").textContent = `Things to try in this demo (${DEMO_HINTS.length})`;
    $("#demoHintList").replaceChildren(...DEMO_HINTS.map((h) => el("li", { text: h })));
    const res = await fetch("../../samples/compare_component_demo.json");
    if (!res.ok) throw new Error("Could not load samples/compare_component_demo.json");
    state.demoSample = await res.json();
    const mine = state.demoSample.orgs.find((o) => o.name === DEMO_THIS) || state.demoSample.orgs[0];
    state.api = demoApi(mine);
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
    showOrg($("#org"), { org: state.orgThis, host: state.orgThis.host, dev: DEV });
    document.title = `Compare one flow, class or rule between two orgs – ${org.name || state.orgThis.host}`;
    refreshOrgs();
  } catch (e) {
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    showError(plainError(e, "Could not connect to the org. If you have been away a while, reload the Salesforce tab and try again."), rawOf(e));
  }
}

/** The made-up org's own SfApi: the real reader on top of a stand-in for fetch. */
function demoApi(org) {
  return new SfApi({ apiHost: "demo.invalid", sessionId: "demo", fetchImpl: createDemoFetch(state.demoSample, org, { delayMs: 120 }) });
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
      demoOrgs: DEMO ? state.demoSample.orgs.filter((o) => !sameOrg(o.id, state.orgThis.id)).map((o) => ({ id: o.id, name: o.name, host: o.host, isSandbox: o.isSandbox, edition: o.edition, trial: o.trial, api: demoApi(o) })) : null,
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
  // Exactly one other org found: pick it, as if the person had (step 2 opens). Two or more: the person chooses.
  const only = onlyOtherOrg(state.choices);
  if (only && !state.chosen) { sel.value = id15(only.id); chooseOrg(only); }
}

/** A new org, a swap or a new kind: the earlier result goes and any read still going is ignored when it ends. */
function clearResult() {
  state.run++;
  state.picked = null;
  state.sides = null;
  state.cmp = null;
  state.expanded = new Set();
  $("#results").hidden = true;
  $("#outcome").hidden = true;
  $("#diff").replaceChildren();
  drawList();
}

function chooseOrg(choice) {
  if (choice && sameOrg(choice.id, state.orgThis?.id)) {
    $("#orgMsg").textContent = SAME_ORG_TEXT;
    $("#orgB").value = state.chosen ? id15(state.chosen.id) : "";
    return;
  }
  state.chosen = choice;
  state.focusSearch = !!choice; // step 2 opens now: the cursor goes in Search once the names have loaded
  state.lists = new Map();
  state.listsDone = new Map();
  state.rows = [];
  $("#sideNote").textContent = "";
  if (choice) {
    const d = defaultSides(state.orgThis, choice);
    state.leftIsThis = d.left === state.orgThis;
    $("#sideNote").textContent = d.note;
  }
  clearResult();
  drawSides();
  if (choice) loadNames();
}

function drawSides() {
  const ok = !!state.chosen;
  $("#pickPanel").hidden = !ok;
  if (!ok) return;
  const n = names();
  const box = (id, label, o, name) => $(id).replaceChildren(
    el("div", { class: "side-label", text: label }),
    el("div", { class: "side-name" }, name, " ", orgBadge(o)),
    el("div", { class: "side-host", text: o.host || "" }));
  box("#boxLeft", "Left", leftOrg(), n.a);
  box("#boxRight", "Right", rightOrg(), n.b);
  const seg = $("#kindButtons");
  if (seg.children.length !== KINDS.length) {
    seg.replaceChildren(...KINDS.map((k) => el("button", {
      type: "button", "data-kind": k.id, "aria-pressed": k.id === state.kind ? "true" : "false", text: k.title,
      onclick: () => { if (state.kind !== k.id) { state.kind = k.id; $("#search").value = ""; clearResult(); drawSides(); loadNames(); } },
    })));
  } else {
    // Keep the same buttons so keyboard focus stays where it is.
    for (const b of seg.children) b.setAttribute("aria-pressed", b.getAttribute("data-kind") === state.kind ? "true" : "false");
  }
}

$("#orgRefresh").addEventListener("click", refreshOrgs);
$("#orgB").addEventListener("change", (e) => chooseOrg(state.choices.find((c) => id15(c.id) === e.target.value) || null));
$("#swap").addEventListener("click", () => {
  if (!state.chosen) return;
  state.leftIsThis = !state.leftIsThis;
  $("#sideNote").textContent = "";
  const keep = state.picked;
  clearResult();
  drawSides();
  buildRows();
  if (keep) pick(state.rows.find((r) => r.key === keep.key) || keep);
});

// ---------- the names of both orgs ----------

function listFor(org, kindId) {
  const key = `${orgKey(org)}|${kindId}`;
  if (!state.lists.has(key)) {
    const p = readNames(apiOf(org), kindId).then((v) => { state.listsDone.set(key, v); return v; });
    state.lists.set(key, p);
  }
  return state.lists.get(key);
}
const settled = (org, kindId) => state.listsDone.get(`${orgKey(org)}|${kindId}`) || null;

async function loadNames() {
  const kindId = state.kind;
  const chosen = state.chosen;
  $("#search").disabled = true;
  $("#listCount").textContent = `Reading the ${kindById(kindId).plural} of both orgs…`;
  $("#itemList").replaceChildren();
  $("#listProblems").replaceChildren();
  $("#listMore").hidden = true;
  const orgs = [leftOrg(), rightOrg()];
  await Promise.all(orgs.map((o) => listFor(o, kindId)));
  if (kindId !== state.kind || chosen !== state.chosen) return;
  state.listShown = LIST_ROWS;
  buildRows();
}

function buildRows() {
  const kindId = state.kind;
  const la = settled(leftOrg(), kindId);
  const lb = settled(rightOrg(), kindId);
  if (!la || !lb) return;
  state.rows = unionItems(kindId, la, lb);
  const search = $("#search");
  search.disabled = false;
  if (state.focusSearch) {
    state.focusSearch = false;
    // Only when the other org was just chosen, and not when focus is already on a control in step 2 (kind, Swap).
    if (!$("#pickPanel").contains(document.activeElement)) search.focus(); // a plain input: no list opens
  }
  const n = names();
  const problems = [];
  for (const [list, name] of [[la, n.a], [lb, n.b]]) {
    if (list.status === "failed") {
      problems.push(el("div", { class: "error listproblem" }, `The list of ${kindById(kindId).plural} could not be read in ${name}. ${list.plain || ""} Names that only ${name} has are missing below; you can still compare something you know the name of if it is in the other org's list.`,
        list.raw ? el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: list.raw })) : null));
    } else if (list.status === "partial") {
      problems.push(el("div", { class: "error listproblem" }, `The list of ${kindById(kindId).plural} in ${name} was read only in part (${nf(list.items.length)} of ${nf(list.total)}), so a name may be missing below.`));
    }
  }
  $("#listProblems").replaceChildren(...problems);
  drawList();
}

function matchingRows() {
  const words = searchWords($("#search").value);
  return state.rows.filter((r) => matchesWords(r.search, words));
}

function drawList() {
  const ul = $("#itemList");
  if (!state.chosen || (!state.rows.length && !settled(leftOrg(), state.kind))) { ul.replaceChildren(); return; }
  const n = names();
  const hits = matchingRows();
  const shown = hits.slice(0, state.listShown);
  ul.replaceChildren(...(shown.length ? shown.map((r) => {
    const on = state.picked && state.picked.key === r.key;
    const pres = presenceText(r, n);
    return el("li", {}, el("button", { type: "button", class: "itemrow", "aria-pressed": on ? "true" : "false", onclick: () => pick(r) },
      el("span", { class: "nm", text: r.label }),
      r.label !== r.api ? el("span", { class: "api", text: r.api }) : null,
      pres ? el("span", { class: `tag${pres.startsWith("Only in") ? " only" : ""}`, text: pres }) : null));
  }) : [el("li", { class: "none", text: state.rows.length ? "Nothing matches. Try a different part of the name." : `Neither org has any ${kindById(state.kind).plural}, or they could not be read.` })]));
  $("#listCount").textContent = `${nf(hits.length)} of ${nf(state.rows.length)} names${hits.length > shown.length ? `, ${nf(shown.length)} shown` : ""}. Names from both orgs are listed, so something that exists in only one of them can still be picked.`;
  $("#listMore").hidden = hits.length <= shown.length;
  $("#listMoreBtn").textContent = `Show ${nf(Math.min(LIST_ROWS, hits.length - shown.length))} more (${nf(shown.length)} of ${nf(hits.length)} shown)`;
}

$("#search").addEventListener("input", () => { state.listShown = LIST_ROWS; drawList(); });
$("#search").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const row = enterRow(state.rows, e.target.value); // one name left, or one exact name: compare it now; otherwise Enter does nothing
  if (row) { e.preventDefault(); pick(row); }
});
$("#listMoreBtn").addEventListener("click", () => { state.listShown += LIST_ROWS; drawList(); });

// ---------- reading one item from both orgs ----------

async function readOne(org, kindId, row) {
  try {
    return await readSide(apiOf(org), kindId, { name: row.name, namespace: row.namespace, object: row.object });
  } catch (e) {
    return { state: "unreadable", plain: plainError(e, "Salesforce would not let us read it."), raw: rawOf(e) };
  }
}

async function pick(row) {
  const kindId = state.kind;
  const run = ++state.run;
  state.picked = row;
  state.sides = null;
  state.cmp = null;
  state.expanded = new Set();
  drawList();
  const n = names();
  $("#results").hidden = false;
  $("#outcome").hidden = true;
  $("#resTitle").textContent = `${kindById(kindId).title}: ${row.label}${row.label !== row.api ? ` (${row.api})` : ""}`;
  $("#progress").textContent = `Reading it from ${n.a} and ${n.b}…`;
  const [a, b] = await Promise.all([readOne(leftOrg(), kindId, row), readOne(rightOrg(), kindId, row)]);
  if (run !== state.run) return;
  state.sides = { a, b };
  $("#progress").textContent = "";
  render();
  $("#headline").focus();
}

// ---------- the result ----------

function recompute() {
  const n = names();
  const kindId = state.kind;
  const row = state.picked;
  const left = { name: n.a, kindLabel: orgKindLabel(leftOrg()) };
  const right = { name: n.b, kindLabel: orgKindLabel(rightOrg()) };
  state.cmp = compareSides({
    kindId, item: { name: row.name, namespace: row.namespace, object: row.object }, left, right, a: state.sides.a, b: state.sides.b,
    opts: { ignoreSpace: state.ignoreSpace, positions: state.positions, context: CONTEXT },
  });
}

function render() {
  if (!state.sides || !state.picked) return;
  recompute();
  const c = state.cmp;
  $("#outcome").hidden = false;
  const hl = $("#headline");
  hl.textContent = c.headline;
  hl.className = `headline ${c.verdict}`;
  $("#breakdown").textContent = c.breakdown ? `${c.breakdown}.` : "";
  $("#detailList").replaceChildren(...c.details.map((d) => el("li", { text: `${d.label}: ${d.a} in ${c.left.name}, ${d.b} in ${c.right.name}` })));
  $("#messages").replaceChildren(...[[c.messages.a, "a"], [c.messages.b, "b"]].filter(([m]) => m).map(([m, side]) => {
    const missing = state.sides[side].state === "missing";
    return el("div", { class: `msgbox${missing ? " notin" : ""}` }, el("strong", { text: m.headline }), el("span", { text: m.plain }),
      m.raw ? el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: m.raw })) : null);
  }));
  const cannot = c.verdict === "cannot";
  $("#controls").hidden = cannot;
  $("#posLabel").hidden = state.kind !== "flow" || cannot;
  $("#settingsLine").textContent = cannot ? "" : c.settings.length ? `Settings: ${c.settings.join("; ")}.` : "";
  $("#actions").hidden = false;
  $("#legend").hidden = cannot || c.verdict === "same" && !c.rows.length;
  drawDiff();
}

/** The header cell of one side: org name, badge, which version and other details. */
function sideHead(cls, org, name, side) {
  const bits = [];
  const note = sideNote(side);
  if (note) bits.push(note);
  if (side?.state === "ok") for (const [k, v] of side.details || []) if (v !== "") bits.push(`${k}: ${v}`);
  if (side?.state === "missing") bits.push("Not here");
  if (side?.state === "unreadable") bits.push("Could not be read");
  return el("th", { class: cls, colspan: 3 }, el("span", { class: "oname" }, name, " ", orgBadge(org)), el("span", { class: "ometa", text: bits.join(" · ") || org.host || "" }));
}

function codeCell(cls, text, mid) {
  const td = el("td", { class: `code ${cls}` });
  if (mid && text !== null) {
    td.append(mid.pre, el("span", { class: "hl", text: mid.mid }), mid.post);
  } else td.textContent = text ?? "";
  return td;
}

function rowEl(r) {
  const tr = el("tr", { class: r.type });
  const mk = (cls, ch, label) => el("td", { class: `mk ${cls}`, text: ch, "aria-label": label || null });
  const mid = r.type === "changed" ? inlineParts(r.ta, r.tb) : null;
  tr.append(
    el("td", { class: "ln L", text: r.a ?? "" }),
    mk("L", r.type === "removed" ? "−" : r.type === "changed" ? "~" : "", r.type === "removed" ? "only on the left" : r.type === "changed" ? "changed" : ""),
    codeCell("L", r.ta, mid ? { pre: mid.pre, mid: mid.midA, post: mid.post } : null),
    el("td", { class: "ln R", text: r.b ?? "" }),
    mk("R", r.type === "added" ? "+" : r.type === "changed" ? "~" : "", r.type === "added" ? "only on the right" : r.type === "changed" ? "changed" : ""),
    codeCell("R", r.tb, mid ? { pre: mid.pre, mid: mid.midB, post: mid.post } : null));
  return tr;
}

function drawDiff() {
  const c = state.cmp;
  const box = $("#diff");
  if (c.verdict === "cannot") { drawOneSide(box, c); return; }
  const table = el("table", { class: "diff" });
  table.append(el("colgroup", {}, ...[0, 1, 2, 0, 1, 2].map((i) => el("col", { style: i === 0 ? "width:4.6em" : i === 1 ? "width:2em" : "" }))));
  table.append(el("thead", {}, el("tr", {}, sideHead("sideL", leftOrg(), c.left.name, c.a), sideHead("sideR", rightOrg(), c.right.name, c.b))));
  const tb = el("tbody");
  const rows = c.rows;
  if (!rows.length) {
    tb.append(el("tr", {}, el("td", { colspan: 6, class: "nothing", text: "Both are empty." })));
  } else if (state.view === "all") {
    const frag = document.createDocumentFragment();
    for (const r of rows) frag.append(rowEl(r));
    tb.append(frag);
  } else {
    const frag = document.createDocumentFragment();
    for (const s of foldPlan(rows, { context: CONTEXT })) {
      if (!s.fold || state.expanded.has(s.from)) { for (let i = s.from; i < s.to; i++) frag.append(rowEl(rows[i])); continue; }
      const count = s.to - s.from;
      const same = c.summary.lines === 0;
      const tr = el("tr", { class: "fold" }, el("td", { colspan: 6 }, el("button", {
        type: "button", "aria-label": `Show ${nf(count)} unchanged lines`,
        text: same ? `All ${nf(count)} lines are the same. Show them` : `Show ${nf(count)} unchanged lines`,
        onclick: () => { state.expanded.add(s.from); drawDiff(); },
      })));
      frag.append(tr);
    }
    tb.append(frag);
  }
  table.append(tb);
  box.replaceChildren(table);
}

/** A side that is missing or could not be read is never compared with an empty text. The side that was read is shown alone. */
function drawOneSide(box, c) {
  const col = (org, name, side, shown) => {
    const m = c.messages[org === leftOrg() ? "a" : "b"];
    const h = el("h3", {}, name, " ", orgBadge(org));
    if (side.state !== "ok") return el("div", { class: "col" }, h, el("p", { class: "nothing", text: m?.headline || "" }));
    const t = el("table", { class: "plain" });
    const tb = el("tbody");
    const frag = document.createDocumentFragment();
    (shown || []).forEach((l, i) => frag.append(el("tr", {}, el("td", { class: "ln", text: i + 1 }), el("td", { class: "code", text: l }))));
    tb.append(frag);
    t.append(tb);
    const note = sideNote(side);
    return el("div", { class: "col" }, h, note ? el("p", { class: "help", text: note }) : null, t);
  };
  box.replaceChildren(el("div", { class: "oneside" }, col(leftOrg(), c.left.name, c.a, c.shown.a), col(rightOrg(), c.right.name, c.b, c.shown.b)));
}

// ---------- controls ----------

$$("input[name=view]").forEach((r) => r.addEventListener("change", (e) => { state.view = e.target.value; state.expanded = new Set(); drawDiff(); }));
$("#ignoreSpace").addEventListener("change", (e) => { state.ignoreSpace = e.target.checked; state.expanded = new Set(); render(); });
$("#positions").addEventListener("change", (e) => { state.positions = e.target.checked; state.expanded = new Set(); render(); });

$("#copy").addEventListener("click", async () => {
  if (!state.cmp) return;
  try {
    await navigator.clipboard.writeText(copyText(state.cmp, { context: CONTEXT }));
    $("#copied").textContent = "Copied. Paste it into your ticket.";
    setTimeout(() => { $("#copied").textContent = ""; }, 3000);
  } catch (e) {
    $("#copied").textContent = "Copying did not work in this window. Click on the page and try again, or use a Download button.";
  }
});

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$("#dlDiff").addEventListener("click", () => { if (state.cmp) download(diffFileName(state.cmp, "diff"), copyText(state.cmp, { context: CONTEXT }) + "\n", "text/plain"); });
$("#dlTxt").addEventListener("click", () => { if (state.cmp) download(diffFileName(state.cmp, "txt"), copyText(state.cmp, { context: CONTEXT }) + "\n", "text/plain"); });

connect();
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  let manifestVersion = "";
  try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", {
    href: issueUrl({ kind, tool: FEEDBACK_TOOLS.compare, version }), target: "_blank", rel: "noopener noreferrer", text,
  });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
