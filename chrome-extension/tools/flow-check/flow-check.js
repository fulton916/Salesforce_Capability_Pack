// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, isSalesforceHost } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { searchWords, matchesWords } from "../../shared/pick.js";
import { plainFlowType, versionWords } from "../../shared/flow-scan.js";
import { readNewestVersion, readFlowList, jobsFor, readFlowContents, plainProblem } from "./flow-check-read.js";
import {
  CHECKS, RULES, actionState, NOT_CHECKED, checkName, judge, orderResults, summarize, summaryLine, filterProblems, csvText, csvFileName, localStamp, flowKey,
} from "./flow-check-logic.js";
import { showOrg, showDemoOrg } from "../../shared/org-line.js";
import { setDisabledReason } from "../../shared/button-reason.js";
import { createDemoFetch, DEMO_ORG } from "./flow-check-demo.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const LIST_ROWS = 100; // flows drawn in the picker at a time
const CARD_ROWS = 25; // flows with problems drawn at a time (the counts and the file always have all of them)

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
const NOT_CONNECTED = "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab.";

// Kept in memory for this page only. Nothing is stored.
const state = {
  api: null, demoSample: null,
  defs: null, // every flow of the org (FlowDefinitionView), once read
  newest: null, listFailed: false, // the newest API version the org offers
  chosen: null, // the flow picked in the list
  listShown: LIST_ROWS,
  running: false, control: null, run: 0,
  last: null, // {results, asked, scope, cancelled}
  filter: { check: "", words: [] },
  cardsShown: CARD_ROWS,
};

function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}

// ---------- the list of flows ----------

const flowTitle = (d) => d.label || d.apiName;
const fullApi = (d) => (d.namespace ? `${d.namespace}__${d.apiName}` : d.apiName);

function matchingFlows() {
  const words = searchWords($("#flowSearch").value);
  return (state.defs || []).filter((d) => matchesWords(`${d.label} ${d.apiName} ${d.namespace}`, words)).sort((a, b) => flowTitle(a).localeCompare(flowTitle(b)));
}

function drawList() {
  if (!state.defs) return;
  const hits = matchingFlows();
  const rows = hits.slice(0, state.listShown);
  $("#flowList").replaceChildren(...(rows.length ? rows.map((d) => {
    const on = state.chosen && flowKey(state.chosen) === flowKey(d);
    return el("li", {}, el("button", { type: "button", class: "flowrow", "aria-pressed": on ? "true" : "false", onclick: () => choose(d) },
      el("span", { class: "nm", text: flowTitle(d) }),
      el("span", { class: "api", text: fullApi(d) }),
      el("span", { class: "tag", text: d.isActive ? "Active" : "Not active" }),
      el("span", { class: "api kind", text: plainFlowType(d) })));
  }) : [el("li", { class: "none", text: state.defs.length ? "No flow matches. Try a different part of the name." : "This org has no flows." })]));
  const active = state.defs.filter((d) => d.isActive).length;
  $("#flowCount").textContent = `${nf(hits.length)} of ${nf(state.defs.length)} flows${hits.length > rows.length ? `, ${nf(rows.length)} shown` : ""}. ${nf(active)} ${active === 1 ? "is" : "are"} active.`;
  $("#flowMore").hidden = hits.length <= rows.length;
  $("#flowMoreBtn").textContent = `Show ${nf(Math.min(LIST_ROWS, hits.length - rows.length))} more (${nf(rows.length)} of ${nf(hits.length)} shown)`;
}

function choose(d) {
  if (state.running) return;
  state.chosen = d;
  $("#chosen").textContent = `${flowTitle(d)} (${fullApi(d)}), ${d.isActive ? "active" : "not active: its latest version will be checked"}`;
  drawList();
  drawButtons();
}

function drawButtons() {
  const ready = !!state.defs && (!!state.api || DEMO);
  const active = state.defs ? state.defs.filter((d) => d.isActive).length : 0;
  const a = actionState({ running: state.running, ready, chosen: !!state.chosen, active });
  setDisabledReason($("#checkOne"), a.oneReason);
  $("#checkAll").disabled = a.allDisabled;
  $("#checkOne").classList.toggle("primary", a.primary === "one");
  $("#checkAll").classList.toggle("primary", a.primary === "all");
  $("#checkAll").textContent = state.defs ? `Check all ${nf(active)} active flows` : "Check all active flows";
  $("#stop").hidden = !state.running;
  $("#stop").disabled = false;
  $("#flowSearch").disabled = !state.defs;
}

$("#flowSearch").addEventListener("input", () => { state.listShown = LIST_ROWS; drawList(); });
$("#flowMoreBtn").addEventListener("click", () => { state.listShown += LIST_ROWS; drawList(); });

// ---------- a run ----------

async function run(scope) {
  if (state.running || !state.defs) return;
  showError("");
  const control = { cancel: false };
  const mine = ++state.run;
  state.control = control;
  state.running = true;
  state.last = null;
  $("#results").hidden = true;
  drawButtons();
  const jobs = jobsFor(state.defs, scope);
  const asked = jobs.length;
  $("#progress").textContent = `Reading ${nf(asked)} ${asked === 1 ? "flow" : "flows"}...`;
  try {
    const { entries, cancelled } = await readFlowContents(state.api, jobs, {
      control,
      onProgress: (done, total) => { if (mine === state.run) $("#progress").textContent = `Read ${nf(done)} of ${nf(total)} flows...`; },
    });
    if (mine !== state.run) return;
    const results = entries.map((e) => judge(e, { newest: state.newest }));
    state.last = { results, asked, scope: scope.kind === "one" ? { kind: "one", apiName: fullApi(scope.def), label: flowTitle(scope.def) } : { kind: "all" }, cancelled };
    state.filter = { check: "", words: [] };
    $("#checkFilter").value = "";
    $("#textFilter").value = "";
    state.cardsShown = CARD_ROWS;
    const s = summarize(results, asked);
    $("#progress").textContent = cancelled ? `Stopped. ${nf(s.read + s.unreadable)} of ${nf(asked)} flows were looked at; ${nf(s.stopped)} were not.` : "";
    renderResults();
  } catch (e) {
    if (mine !== state.run) return;
    const p = plainProblem(e, "the flows");
    $("#progress").textContent = "";
    showError(p.message, p.raw);
  } finally {
    if (mine === state.run) { state.running = false; drawButtons(); }
  }
}

$("#checkOne").addEventListener("click", () => { if (state.chosen) run({ kind: "one", def: state.chosen }); });
$("#checkAll").addEventListener("click", () => run({ kind: "all" }));
$("#stop").addEventListener("click", () => {
  if (state.control) state.control.cancel = true;
  $("#stop").disabled = true;
  $("#progress").textContent = "Stopping after the flows being read...";
});

// ---------- the results ----------

const builderLink = (versionId) => (!DEMO && HOST && isSalesforceHost(HOST) && /^301[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/.test(versionId || "")
  ? `https://${HOST}/builder_platform_interaction/flowBuilder.app?flowId=${encodeURIComponent(versionId)}` : null);

function renderResults() {
  const r = state.last;
  if (!r) return;
  const s = summarize(r.results, r.asked);
  const o = orderResults(r.results);
  $("#results").hidden = false;

  const problems = [];
  if (r.cancelled) problems.push({ text: `You stopped the run. ${nf(s.stopped)} of ${nf(r.asked)} flows were not checked; they are listed at the bottom, and nothing is said about them.` });
  if (state.listFailed) problems.push({ text: "This page could not ask Salesforce which API versions it offers, so the old-version check could only flag flows below 50.0. Reload the page and check again." });
  if (s.unreadable) problems.push({ text: `${nf(s.unreadable)} of ${nf(r.asked)} flows could not be checked (see the bottom of the page). They are not counted as having no problems.` });
  for (const c of CHECKS) if (s.couldNot[c.id]) problems.push({ text: `"${c.name}" could not be made for ${nf(s.couldNot[c.id])} ${s.couldNot[c.id] === 1 ? "flow" : "flows"} (named under "Checked, but not every check could be made").` });
  $("#problemBox").hidden = !problems.length;
  $("#problemLine").textContent = problems.length ? "Read this before you trust the list:" : "";
  $("#problemList").replaceChildren(...problems.map((p) => el("li", { text: p.text })));

  $("#summary").textContent = summaryLine(s);
  $("#orderNote").textContent = "Flows with the most problems come first, then by name. Only the flow's active version is read (the latest version for a flow that is not active).";
  const sel = $("#checkFilter");
  sel.replaceChildren(el("option", { value: "", text: `All kinds (${nf(s.findings)})` }), ...CHECKS.filter((c) => s.byCheck[c.id] || state.filter.check === c.id).map((c) => el("option", { value: c.id, text: `${c.name} (${nf(s.byCheck[c.id])})` })));
  sel.value = state.filter.check;
  $("#csv").disabled = !r.results.length;
  $("#csvNote").textContent = `The file holds all ${nf(r.results.length)} ${r.results.length === 1 ? "flow" : "flows"}, whatever the filters on this page show.`;
  drawCards();
  drawOthers(o);
}

function drawCards() {
  const r = state.last;
  const o = orderResults(r.results);
  const shown = filterProblems(o.problems, state.filter);
  const total = shown.reduce((n, f) => n + f.shown.length, 0);
  const all = o.problems.reduce((n, f) => n + f.findings.length, 0);
  const filtered = !!state.filter.check || state.filter.words.length > 0;
  $("#shownLine").textContent = !o.problems.length
    ? (s0(r) ? "" : "None of the flows that could be read had a problem found by these five checks.")
    : filtered ? `Showing ${nf(total)} of ${nf(all)} problems in ${nf(shown.length)} of ${nf(o.problems.length)} flows.` : `${nf(all)} problems in ${nf(o.problems.length)} ${o.problems.length === 1 ? "flow" : "flows"}.`;
  const cards = shown.slice(0, state.cardsShown);
  $("#problemFlows").replaceChildren(...cards.map((f, i) => drawCard(f, shown.length === 1 || (i < 3 && all <= 60))));
  $("#flowsMore").hidden = shown.length <= cards.length;
  $("#flowsMoreBtn").textContent = `Show ${nf(Math.min(CARD_ROWS, shown.length - cards.length))} more flows (${nf(cards.length)} of ${nf(shown.length)} shown)`;
}
const s0 = (r) => summarize(r.results, r.asked).read === 0;

function noteLine(n) {
  return el("p", { class: `fnote${n.state === "could-not" ? " warn" : ""}`, text: n.text });
}

function drawCard(f, open) {
  const link = builderLink(f.versionId);
  const groups = CHECKS.map((c) => ({ c, list: f.shown.filter((x) => x.check === c.id) })).filter((g) => g.list.length);
  return el("details", { class: "flow", open: open ? true : false },
    el("summary", {}, el("span", { class: "fname", text: flowTitle(f.def) }), el("span", { class: "api", text: fullApi(f.def) }),
      el("span", { class: "fcount", text: `${nf(f.shown.length)} ${f.shown.length === 1 ? "problem" : "problems"}${f.shown.length !== f.findings.length ? ` of ${nf(f.findings.length)}` : ""}` })),
    el("div", { class: "fbody" },
      el("p", { class: "fmeta" }, `${plainFlowType(f.def)}. ${f.def.isActive ? "Active" : "Not active"}. ${versionWords(f.versionKind, f.def.isActive)}${f.apiVersion ? `, API version ${f.apiVersion.toFixed(1)}` : ""}. `,
        link ? el("a", { href: link, target: "_blank", rel: "noopener noreferrer", text: "Open in Flow Builder" }) : null),
      ...f.notes.map(noteLine),
      ...groups.map((g) => el("details", { class: "group", open: g.list.length <= 6 ? true : false },
        el("summary", {}, checkName(g.c.id), el("span", { class: "n", text: nf(g.list.length) })),
        el("ul", { class: "finds" }, ...g.list.map(drawFinding))))));
}

function drawFinding(x) {
  const whole = x.stepType === "Whole flow";
  return el("li", {},
    el("div", { class: "fstep", text: whole ? "The whole flow" : `${x.stepType} '${x.stepLabel}'` }),
    !whole && x.stepName && x.stepName !== x.stepLabel ? el("div", { class: "api", text: x.stepName }) : null,
    el("p", { class: "fline", text: x.details }),
    x.value ? el("p", { class: "fline" }, el("b", { text: "Value: " }), el("span", { class: "fval", text: x.value })) : null,
    el("p", { class: "fline" }, el("b", { text: "Why it matters: " }), x.why),
    el("p", { class: "fline" }, el("b", { text: "What to do: " }), x.todo));
}

function otherGroup(title, count, body, open = false) {
  if (!count) return null;
  return el("details", { class: "other", open: open ? true : false }, el("summary", {}, el("span", { class: "fname", text: title }), el("span", { class: "fcount", text: nf(count) })), el("div", { class: "fbody" }, body));
}

function nameList(list, withNotes) {
  return el("ul", { class: "plain" }, ...list.map((r) => el("li", {}, `${flowTitle(r.def)} `, el("span", { class: "api", text: fullApi(r.def) }),
    ...(withNotes ? r.notes.filter((n) => n.state === "could-not").map((n) => el("div", { class: "fnote warn", text: n.text })) : []),
    ...(withNotes ? r.notes.filter((n) => n.state === "na").map((n) => el("div", { class: "fnote", text: n.text })) : []))));
}

function drawOthers(o) {
  const reasons = new Map();
  for (const r of o.unreadable) {
    const k = r.plain || "Salesforce did not return the contents of this flow.";
    if (!reasons.has(k)) reasons.set(k, []);
    reasons.get(k).push(r);
  }
  const unreadableBody = [...reasons].map(([plain, list]) => el("div", {},
    el("p", { class: "reason", text: `${plain} (${nf(list.length)} ${list.length === 1 ? "flow" : "flows"})` }),
    el("ul", { class: "plain" }, ...list.map((r) => el("li", {}, `${flowTitle(r.def)} `, el("span", { class: "api", text: fullApi(r.def) }),
      r.raw ? el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: r.raw })) : null)))));
  $("#otherGroups").replaceChildren(...[
    otherGroup("Checked, but not every check could be made", o.partial.length, [el("p", { class: "hint", text: "No problem was found by the checks that could be made. The checks named under each flow could not be made, so these flows are not called clean." }), nameList(o.partial, true)]),
    otherGroup("No problems found by these five checks", o.clean.length, [el("p", { class: "hint", text: "Only the five checks were made. A flow listed here can still have other problems." }), nameList(o.clean, true)]),
    otherGroup("Could not be checked", o.unreadable.length, [el("p", { class: "hint", text: "Nothing can be said about these flows, good or bad." }), ...unreadableBody], true),
    otherGroup("Not checked because you pressed Stop", o.stopped.length, [el("p", { class: "hint", text: "Check them again to see their results." }), nameList(o.stopped, false)], true),
  ].filter(Boolean));
}

$("#checkFilter").addEventListener("change", () => { state.filter.check = $("#checkFilter").value; state.cardsShown = CARD_ROWS; if (state.last) drawCards(); });
let wordTimer = null;
$("#textFilter").addEventListener("input", () => {
  clearTimeout(wordTimer);
  wordTimer = setTimeout(() => { state.filter.words = searchWords($("#textFilter").value); state.cardsShown = CARD_ROWS; if (state.last) drawCards(); }, 150);
});
$("#flowsMoreBtn").addEventListener("click", () => { state.cardsShown += CARD_ROWS; drawCards(); });

$("#csv").addEventListener("click", () => {
  if (!state.last) return;
  const blob = new Blob([csvText(state.last.results)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: csvFileName(state.last.scope, localStamp()) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

// ---------- connecting ----------

const DEMO_HINTS = [
  "Press \"Check all active flows\": 13 flows are active in this made-up org. 4 of them cannot be looked inside (two installed-package flows, one whose read fails, one with no contents) and are listed as \"Could not be checked\", not as clean.",
  "\"Sync account contacts\" has a loop inside a loop: one Get Records and one Update Records run once per item, and the finding names the loop. \"Create tasks for each item\" reaches its Get Records and Create Records through a decision; its Delete Records after the loop is not flagged.",
  "\"Sync account contacts\" also has record Ids typed in (a 15-character one and a valid 18-character one). Text that only looks like an Id (a long number, a word with digits) is not flagged.",
  "\"Big cleanup flow\" has 30 steps with no path for errors, folded in one group; it is exactly 9 versions behind, the line where the old-version check starts. \"Legacy welcome\" is below 50.0.",
  "\"Set defaults before save\" runs before a record is saved, so the error-path check is not made for it and the page says so.",
  "Search for \"inactive\" and pick \"Inactive draft flow\": a flow that is not active can be checked on its own (its latest version is read).",
  "Press Stop while the flows are being read (this demo is slowed down so you can): the flows not read are named and counted.",
];

async function start() {
  $("#rulesSummary").textContent = `What is checked (${RULES.length} checks)`;
  $("#ruleList").replaceChildren(...RULES.map((t) => el("li", { text: t })));
  $("#notList").replaceChildren(...NOT_CHECKED.map((t) => el("li", { text: t })));
  drawButtons();
  if (DEMO) {
    const res = await fetch("../../samples/flow_check_demo.json");
    if (!res.ok) throw new Error("Could not load samples/flow_check_demo.json");
    state.demoSample = await res.json();
    state.api = new SfApi({ apiHost: DEMO_ORG.host, sessionId: "demo", fetchImpl: createDemoFetch(state.demoSample, { delayMs: 350 }) });
    showDemoOrg($("#org"));
    $("#demoHints").hidden = false;
    $("#demoTrySummary").textContent = `Things to try in this demo (${DEMO_HINTS.length})`;
    $("#demoHintList").replaceChildren(...DEMO_HINTS.map((h) => el("li", { text: h })));
  } else {
    let session;
    try {
      if (DEV) {
        session = { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf` };
      } else if (HOST && typeof chrome !== "undefined" && chrome.cookies) {
        $("#org").textContent = `Connecting to ${HOST}...`;
        session = await findSession(HOST, chrome.cookies);
      } else {
        $("#org").textContent = NOT_CONNECTED;
        return;
      }
    } catch (e) {
      $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
      showError(e?.status === 401 || /session/i.test(e?.message || "") ? e.message : "Could not connect to the org. If you have been away a while, reload the Salesforce tab and try again.", e?.message);
      return;
    }
    state.api = new SfApi(session);
    const host = DEV ? (HOST || "") : (HOST || session.apiHost);
    showOrg($("#org"), { org: null, host: DEV ? "" : host, dev: DEV });
    readOrg(state.api, host).then((org) => {
      const shown = showOrg($("#org"), { org, host: DEV ? "" : host, dev: DEV });
      document.title = `Check a flow for common problems – ${shown.name || host}`;
    }).catch(() => { /* the header keeps the host */ });
  }
  $("#flowCount").textContent = "Reading the list of flows...";
  try {
    const v = await readNewestVersion(state.api);
    state.newest = v.newest;
    state.listFailed = v.listFailed;
    state.defs = await readFlowList(state.api);
    drawList();
    drawButtons();
  } catch (e) {
    $("#flowCount").textContent = "";
    const p = plainProblem(e, "the list of flows");
    showError(p.message, p.raw);
  }
}

start().catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", {
    href: issueUrl({ kind, tool: FEEDBACK_TOOLS.flowcheck, version }), target: "_blank", rel: "noopener noreferrer", text,
  });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
