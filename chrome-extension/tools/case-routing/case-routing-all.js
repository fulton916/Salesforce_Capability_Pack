// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import { toCsv } from "../../shared/csv.js";
import { allView, filterAll, csvRows, carryQuery } from "./case-routing-all-logic.js";
import { readAllRouting } from "./case-routing-all-read.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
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

const state = { api: null, view: null, shown: null, flowCache: new Map(), noConfigOpen: false };

const carry = carryQuery(params);
$("#oneCase").href = `case-routing.html${carry ? `?${carry}` : ""}`;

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

function orgKind(o) {
  if (o.isSandbox) return ["Sandbox", "sbx"];
  if (/developer|trial/i.test(o.edition || "")) return [o.edition, "sbx"];
  return ["Production", "prod"];
}

function showOrg(o, host, via) {
  const [kind, cls] = orgKind(o);
  const parts = [el("strong", { text: o.name || o.id }), " ", el("span", { class: `badge ${cls}`, text: kind })];
  if (via) parts.push(el("span", { class: "badge demo", text: via }));
  parts.push(el("span", { class: "host", text: host }));
  $("#org").replaceChildren(...parts);
  document.title = `All case routing rules – ${o.name || host}`;
}

async function connect() {
  let facts;
  if (DEMO) {
    $("#org").replaceChildren(el("span", { class: "badge demo", text: "DEMO" }), " Made-up sample, no org connected");
    facts = await (await fetch("../../samples/case_routing_all_demo.json")).json();
    return show(facts);
  }
  try {
    let session;
    if (DEV) {
      session = { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf`, metaBase: `${location.origin}/sfmeta` };
    } else if (HOST && typeof chrome !== "undefined" && chrome.cookies) {
      $("#org").textContent = `Connecting to ${HOST}…`;
      session = await findSession(HOST, chrome.cookies);
    } else {
      $("#org").textContent = "No org connected. Open this page from the link on the “Why does this case have this owner?” page, or from a Salesforce tab.";
      return;
    }
    state.api = new SfApi(session);
    const org = await readOrg(state.api, DEV ? "local dev server" : session.apiHost);
    showOrg(org, DEV ? "" : session.apiHost, DEV ? "Local dev server" : null);
  } catch (e) {
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    showError(plainError(e, "Could not connect to the org. If you have been away a while, reload the Salesforce tab and try again."), rawOf(e));
    return;
  }
  try {
    setProgress("Reading the rules, flows and Omni-Channel routing configurations…");
    facts = await readAllRouting(state.api, { cache: state.flowCache, progress: setProgress });
    show(facts);
  } catch (e) {
    const unreached = !e?.status && /failed to fetch|networkerror|load failed/i.test(e?.message || "");
    showError(unreached ? "Could not reach the org. Check your connection, or reload the Salesforce tab and try again." : plainError(e, "Could not read from the org. If you have been away a while, reload the Salesforce tab and try again."), rawOf(e));
  } finally { setProgress(""); }
}

function show(facts) {
  state.view = allView(facts);
  $("#tools").hidden = false;
  $("#results").hidden = false;
  render();
  const w = state.view.warnings;
  $("#notesPanel").hidden = !w.length;
  $("#tech").textContent = w.join("\n");
}

// ---------- drawing ----------

const head = (title) => el("h2", { text: title });
const count = (t) => (t ? el("p", { class: "count", text: t, role: "status" }) : null);

function drawRules(r) {
  const nodes = [head(r.title), el("p", { class: "lead", text: r.header })];
  if (r.note) nodes.push(el("p", { class: "hint", text: r.note }));
  nodes.push(count(r.countText));
  for (const x of r.rules) {
    nodes.push(el("div", { class: `rulebox ${x.active ? "active" : "inactive"}` },
      el("h3", {}, el("span", { text: x.name }), el("span", { class: `chip ${x.active ? "active" : "inactive"}`, text: x.statusText })),
      x.emptyText ? el("p", { class: "hint", text: x.emptyText }) : null,
      x.entries.length ? el("ol", { class: "entries plain" }, x.entries.map((e) => el("li", { value: e.n },
        el("div", { class: "head" }, el("span", { text: `Entry ${e.n}` })),
        el("div", { class: "row", text: `When: ${e.words}` }),
        e.formula ? el("div", { class: "formula", text: e.formula }) : null,
        el("div", { class: "row" }, `Assigns to: ${e.assignee}${e.kind ? ` (${e.kind})` : ""} `, e.found === false ? el("span", { class: "chip notfound", text: "not found" }) : null),
        e.template ? el("div", { class: "row", text: `Email template: ${e.template}` }) : null))) : null));
  }
  return nodes;
}

function drawFlows(f) {
  const nodes = [head(f.title), el("p", { class: "lead", text: f.header })];
  if (f.coverage) nodes.push(el("p", { class: "coverage", text: f.coverage }));
  if (f.leftOut.length) {
    nodes.push(el("details", { class: "leftout" }, el("summary", { text: `Flows not looked inside (${f.leftOut.length})` }),
      el("ul", {}, f.leftOut.map((l) => el("li", { text: `${l.label}${l.api && l.api !== l.label ? ` (${l.api})` : ""}: ${l.why}` })))));
  }
  nodes.push(count(f.countText));
  if (f.items.length) {
    nodes.push(el("ul", { class: "flowlist" }, f.items.map((i) => el("li", {},
      el("div", { class: "fname", text: i.api && i.api !== i.name ? `${i.name} (${i.api})` : i.name }),
      el("div", { text: i.trigger }),
      el("ul", {}, i.steps.map((s) => el("li", { text: `${s.step}${s.what ? `: ${s.what}` : ""}${s.may ? " (possible)" : ""}${s.owner ? `. Sets the owner to: ${s.owner}` : ""}` })))))));
  }
  for (const n of f.notes) nodes.push(el("p", { class: "hint", text: n }));
  return nodes;
}

function drawOmni(o) {
  const nodes = [head(o.title), el("p", { class: "lead", text: o.header })];
  nodes.push(count(o.countText));
  if (o.configs.length) {
    nodes.push(el("ul", { class: "omnilist" }, o.configs.map((c) => el("li", {},
      el("div", { class: "fname", text: c.api && c.api !== c.label ? `${c.label} (${c.api})` : c.label }),
      el("dl", {},
        el("dt", { text: "Routing model" }), el("dd", { text: c.modelText }),
        el("dt", { text: "Priority" }), el("dd", { text: String(c.priority) }),
        el("dt", { text: "Capacity" }), el("dd", { text: c.capacityText }),
        el("dt", { text: "Push timeout" }), el("dd", { text: c.timeoutText }),
        el("dt", { text: "Overflow assignee" }), el("dd", { text: c.overflow })),
      c.queues.length ? el("div", {}, el("div", { class: "hint", text: c.queuesShown < c.queuesTotal ? `Queues that use it (${c.queuesShown} of ${c.queuesTotal}, only those that fit your search)` : "Queues that use it" }), ...c.queues.map((q) => el("div", { class: "qline", text: `${q.shownName}: ${q.takesText}` })))
        : el("div", { class: "hint", text: "No queue uses this configuration." })))));
  }
  if (o.totalNoConfig) {
    // Folded by default (the list can be long). A search opens it; a hand-opened list stays open when the page is drawn again.
    const searching = !!o.query.trim();
    const box = el("details", { class: "leftout", open: searching || state.noConfigOpen },
      el("summary", { text: `Queues that take Cases but have no routing configuration (${o.noConfigText})` }),
      o.noConfig.length ? el("ul", { class: "omnilist" }, o.noConfig.map((q) => el("li", { text: q.shownName }))) : el("p", { class: "hint", text: "None of them fit the words you typed." }));
    box.addEventListener("toggle", () => { if (!$("#search").value.trim()) state.noConfigOpen = box.open; });
    nodes.push(box);
  }
  for (const n of o.notes) nodes.push(el("p", { class: "hint", text: n }));
  return nodes;
}

function render() {
  const shown = filterAll(state.view, $("#search").value);
  state.shown = shown;
  $("#rules").replaceChildren(...drawRules(shown.rules).filter(Boolean));
  $("#flows").replaceChildren(...drawFlows(shown.flows).filter(Boolean));
  $("#omni").replaceChildren(...drawOmni(shown.omni).filter(Boolean));
  $("#searchNote").textContent = shown.query.trim() ? "Only what fits every word you typed is shown, and only that goes into the CSV file. The note on how many flows were looked inside, and the flows left out, always go into the file. The words active and inactive match the status of a rule or flow, or the same word anywhere in its text (such as an inactive user); for a queue or routing configuration they match its text. A routing configuration that fits only through some of its queues is shown with just those queues." : "Type words to narrow all three lists. Every word has to appear in an item, in any order.";
}

let typing = null;
$("#search").addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(() => { if (state.view) render(); }, 120);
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
  if (!state.view) return;
  render(); // the file always matches the words in the box right now
  download(`case_routing_rules_${stamp()}.csv`, toCsv(csvRows(state.shown)), "text/csv");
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
