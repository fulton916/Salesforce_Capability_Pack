// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { showOrg, showDemoOrg } from "../../shared/org-line.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import { explain, toPlainText, formatLocal } from "./case-routing-logic.js";
import { readCase, readCaseRouting } from "./case-routing-read.js";
import { carryQuery } from "./case-routing-all-logic.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");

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

// The link to the all-rules page keeps this page's org (host) and demo or dev mode.
{
  const carry = carryQuery(params);
  $("#allLink").href = `case-routing-all.html${carry ? `?${carry}` : ""}`;
}

const state = { noOrg: false, picking: true, api: null, demo: null, ctx: null, view: null, busy: false, run: 0, flowCache: new Map() };

function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}
const plainError = (e, fallback) => (e?.status === 401 ? e.message : fallback);
const rawOf = (e) => (e?.status === 401 ? "" : e?.message || String(e || ""));
const setProgress = (t) => { $("#progress").textContent = t || ""; };

// ---------- connecting ----------

const NO_ORG = "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab.";

/** Show the box row only when no case is chosen yet (or the person asked for a different one). */
function setPicking(open, focus) {
  state.picking = open;
  $("#caseRow").hidden = state.noOrg || !open;
  const b = $("#changeCase");
  b.hidden = state.noOrg || open || !state.ctx;
  b.setAttribute("aria-expanded", String(open));
  if (open && focus) $("#caseInput").focus();
}

async function connect() {
  if (DEMO) {
    showDemoOrg($("#org"));
    state.demo = await (await fetch("../../samples/case_routing_demo.json")).json();
    await useCase(state.demo.case.id);
    return;
  }
  try {
    let session;
    if (DEV) {
      session = { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf`, metaBase: `${location.origin}/sfmeta` };
    } else if (HOST && typeof chrome !== "undefined" && chrome.cookies) {
      $("#org").textContent = `Connecting to ${HOST}…`;
      session = await findSession(HOST, chrome.cookies);
    } else {
      $("#org").textContent = NO_ORG;
      state.noOrg = true;
      $("#caseCard").textContent = NO_ORG;
      setPicking(false);
      $("#caseRow").hidden = true;
      return;
    }
    state.api = new SfApi(session);
    const org = await readOrg(state.api, DEV ? "local dev server" : session.apiHost);
    const shown = showOrg($("#org"), { org, host: DEV ? "" : session.apiHost, dev: DEV });
    document.title = `Why does this case have this owner? – ${shown.name || session.apiHost}`;
  } catch (e) {
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    showError(plainError(e, "Could not connect to the org. If you have been away a while, reload the Salesforce tab and try again."), rawOf(e));
    return;
  }
  const given = params.get("record") || params.get("case") || "";
  if (given) await useCase(given);
  else $("#caseInput").focus();
}

// ---------- the case ----------

function clearResult() {
  state.view = null;
  $("#results").hidden = true;
}

async function useCase(input) {
  if (state.busy) return;
  const token = ++state.run;
  state.busy = true;
  $("#caseUse").disabled = true;
  showError("");
  clearResult();
  state.ctx = null;
  $("#caseCard").textContent = "Reading the case…";
  try {
    if (DEMO) state.ctx = state.demo.case;
    else state.ctx = await readCase(state.api, input);
    if (token !== state.run) return;
    renderCase();
    $("#caseInput").value = "";
    setPicking(false);
    const progress = (t) => { if (token === state.run) setProgress(t); };
    setProgress("Reading the owner history, the rules, flows and Omni-Channel…");
    const facts = DEMO ? state.demo : await readCaseRouting(state.api, state.ctx, { cache: state.flowCache, progress });
    if (token !== state.run) return;
    state.view = explain(facts, { formatTime: formatLocal });
    renderResult();
  } catch (e) {
    clearResult();
    // A plain Error from the reader already has plain words; a Salesforce error (it has a status) goes under Technical details.
    const unreached = !e?.status && /failed to fetch|networkerror|load failed/i.test(e?.message || "");
    const plain = unreached
      ? "Could not reach the org. Check your connection, or reload the Salesforce tab and try again."
      : e?.status ? plainError(e, "Could not read from the org. If you have been away a while, reload the Salesforce tab and try again.") : e?.message || "Something went wrong.";
    showError(plain, unreached ? e?.message || String(e) : e?.status ? rawOf(e) : "");
    if (!state.ctx) { setPicking(true, !DEMO); $("#caseCard").textContent = state.noOrg ? NO_ORG : "The case could not be read."; }
  } finally {
    if (token === state.run) { state.busy = false; setProgress(""); $("#caseUse").disabled = false; }
  }
}

function renderCase() {
  const c = state.ctx;
  $("#caseCard").replaceChildren(
    el("div", {}, el("span", { class: "case-name", text: `Case ${c.number || c.id}` }), c.subject ? el("span", { text: `  ${c.subject}` }) : null),
    el("div", { class: "case-sub", text: [c.status ? `Status: ${c.status}` : "", c.ownerName ? `Owner: ${c.ownerName}${c.ownerKind === "queue" ? " (a queue)" : ""}` : "Owner: not shown"].filter(Boolean).join(" · ") }),
  );
}

$("#changeCase").addEventListener("click", () => setPicking(true, true));
$("#caseUse").addEventListener("click", () => useCase($("#caseInput").value));
$("#caseInput").addEventListener("keydown", (e) => { if (e.key === "Enter") useCase($("#caseInput").value); });

// ---------- results ----------

const head = (n, title) => el("h2", {}, el("span", { class: "num", text: String(n) }), title);

function drawHistory(h) {
  const nodes = [head(1, "Who changed the owner, and when"), el("p", { class: "lead", text: h.lead })];
  if (h.items.length) {
    nodes.push(el("ol", { class: "timeline" }, h.items.map((i) => el("li", { class: i.auto ? "auto" : "" }, el("span", { class: "when", text: i.when }), i.text))));
  }
  if (h.note) nodes.push(el("p", { class: "hint", text: h.note }));
  return nodes;
}

function drawRule(r) {
  const nodes = [head(2, "Case assignment rule"), el("p", { class: "lead", text: r.header })];
  if (r.entries.length) {
    nodes.push(el("ol", { class: "entries" }, r.entries.map((e) => el("li", { class: `${e.state}${e.skipped ? " skipped" : ""}` },
      el("div", { class: "head" }, el("span", { text: `Entry ${e.n}` }), el("span", { class: `chip ${e.state}`, text: e.stateText }), e.winner ? el("span", { class: "chip yes", text: "First match: this one decides" }) : null,
        e.skipped ? el("span", { class: "chip skipchip", text: "After the first match, so Salesforce does not get to it" }) : null),
      el("div", { class: "row", text: `When: ${e.words}` }),
      e.state === "no" && e.detail ? el("div", { class: "row", text: `Why not: ${e.detail}` }) : null,
      e.formula ? el("div", { class: "formula", text: e.formula }) : null,
      el("div", { class: "row", text: `Assigns to: ${e.assignee}${e.isOwner ? " (the current owner)" : ""}` })))));
    nodes.push(el("p", { class: "outcome", text: r.outcome }));
  }
  if (r.caveat) nodes.push(el("p", { class: "hint", text: r.caveat }));
  return nodes;
}

function drawEscalation(x) {
  const nodes = [head(3, "Escalation rule"), el("p", { class: "lead", text: x.header })];
  if (x.statusLine) nodes.push(el("p", { class: "row", text: x.statusLine }));
  if (x.entries.length) {
    nodes.push(el("ol", { class: "entries" }, x.entries.map((e) => el("li", { class: `${e.state}${e.skipped ? " skipped" : ""}` },
      el("div", { class: "head" }, el("span", { text: `Entry ${e.n}` }), el("span", { class: `chip ${e.state}`, text: e.stateText }), e.winner ? el("span", { class: "chip yes", text: "First match: this one decides" }) : null,
        e.skipped ? el("span", { class: "chip skipchip", text: "After the first match, so Salesforce does not get to it" }) : null),
      el("div", { class: "row", text: `When: ${e.words}` }),
      e.state === "no" && e.detail ? el("div", { class: "row", text: `Why not: ${e.detail}` }) : null,
      e.formula ? el("div", { class: "formula", text: e.formula }) : null,
      el("div", { class: "row", text: `Timing: ${e.clockText}${e.stopWhenModified ? ". Escalation stops when the case is changed." : "."}` }),
      ...e.actions.map((a) => el("div", { class: "row", text: a.text }))))));
    nodes.push(el("p", { class: "outcome", text: x.outcome }));
  }
  if (x.ties.length) {
    nodes.push(el("h3", { text: "Owner changes an escalation could explain" }));
    nodes.push(el("ol", { class: "timeline" }, x.ties.map((t) => el("li", {}, el("span", { class: "when", text: t.when }), t.text))));
  }
  if (x.caveat) nodes.push(el("p", { class: "hint", text: x.caveat }));
  return nodes;
}

function drawFlows(f) {
  const nodes = [head(4, "Flows that set the owner"), el("p", { class: "lead", text: f.header })];
  if (f.items.length) {
    nodes.push(el("ul", { class: "flowlist" }, f.items.map((i) => el("li", {},
      el("div", { class: "fname", text: i.api && i.api !== i.name ? `${i.name} (${i.api})` : i.name }),
      el("div", { text: i.trigger }),
      el("ul", {}, i.steps.map((s) => el("li", { text: `${s.text}${s.may ? " (possible)" : ""}` }))),
      el("p", { class: "hint", text: i.verdict })))));
  }
  for (const n of f.notes) nodes.push(el("p", { class: "hint", text: n }));
  return nodes;
}

function drawOmni(o) {
  const nodes = [head(5, "Omni-Channel"), el("p", { class: "lead", text: o.header })];
  const rows = [...o.pending.map((p) => el("li", {}, p.text, p.skills ? el("div", { class: "hint", text: p.skills }) : null)), ...o.work.map((w) => el("li", { text: w.text }))];
  if (rows.length) nodes.push(el("ul", { class: "omnilist" }, rows));
  for (const n of o.notes) nodes.push(el("p", { class: "hint", text: n }));
  return nodes;
}

function renderResult() {
  const v = state.view;
  $("#results").hidden = false;
  $("#headline").textContent = v.headline;
  $("#timeNote").textContent = "Times are in your local time.";
  $("#copied").textContent = "";
  $("#history").replaceChildren(...drawHistory(v.history));
  $("#rule").replaceChildren(...drawRule(v.rule));
  $("#escalation").replaceChildren(...drawEscalation(v.escalation));
  $("#flows").replaceChildren(...drawFlows(v.flows));
  $("#omni").replaceChildren(...drawOmni(v.omni));
  $("#notesPanel").hidden = !v.notes.length && !v.warnings.length;
  $("#notesTitle").textContent = `Notes (${v.notes.length})`;
  $("#notes").replaceChildren(...v.notes.map((t) => el("li", { text: t })));
  $("#techPanel").hidden = !v.warnings.length;
  $("#tech").textContent = v.warnings.join("\n");
  $("#results").scrollIntoView({ behavior: "smooth", block: "start" });
}

$("#copy").addEventListener("click", async () => {
  if (!state.view) return;
  try {
    await navigator.clipboard.writeText(toPlainText(state.view));
    $("#copied").textContent = "Copied. Paste it into your ticket.";
    setTimeout(() => { $("#copied").textContent = ""; }, 3000);
  } catch (e) {
    showError("Copying did not work in this window. Click on the page and try again.", rawOf(e));
  }
});

connect();
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  let manifestVersion = "";
  try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", {
    href: issueUrl({ kind, tool: FEEDBACK_TOOLS.cases, version }), target: "_blank", rel: "noopener noreferrer", text,
  });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
