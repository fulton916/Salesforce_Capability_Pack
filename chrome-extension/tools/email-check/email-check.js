// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, isSalesforceHost, useNewestVersion } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { errorWords, connectErrorWords, SessionLookupError, copyWithFallback } from "../../shared/permission-logic.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import { analyze, filterDomains, filterRuntime, filterUnread, lookup, copyText, csvText, csvName, CHECKS_SETUP_SENTENCE, APEX_SENTENCE, NOT_COVERED, flowName, plural, nf } from "./email-check-logic.js";
import { readEmailFacts } from "./email-check-read.js";
import { demoFacts, DEMO_VARIANTS } from "./email-check-demo.js";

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

let manifestVersion = "";
try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }

// Kept in memory for this page only.
const state = {
  api: null, orgName: "", facts: null, model: null, busy: false, run: 0, stop: false,
  demoVariant: DEMO ? (DEMO_VARIANTS.some((v) => v.id === params.get("demo")) ? params.get("demo") : "all") : "",
};

$("#checksSetup").textContent = CHECKS_SETUP_SENTENCE;
$("#apexNote").textContent = APEX_SENTENCE;

function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}
const setProgress = (t) => { $("#progress").textContent = t || ""; };

// ---------- the answer ----------

function clearResult() {
  state.facts = null;
  state.model = null;
  $("#results").hidden = true;
  $("#lookupAnswer").replaceChildren();
}

function updateButtons() {
  $("#check").disabled = state.busy || (!DEMO && !state.api);
  $("#stop").hidden = !state.busy || DEMO;
}

async function run() {
  if ($("#check").disabled) return;
  const token = ++state.run;
  state.busy = true;
  state.stop = false;
  updateButtons();
  showError("");
  clearResult();
  try {
    setProgress("Reading…");
    const progress = (t) => { if (token === state.run) setProgress(t); };
    const facts = DEMO ? demoFacts({ variant: state.demoVariant }) : await readEmailFacts(state.api, { progress, shouldStop: () => state.stop || token !== state.run });
    if (token !== state.run) return;
    state.facts = facts;
    render();
  } catch (e) {
    if (token !== state.run) return;
    const w = errorWords(e, "Could not read the senders. If you have been away a while, reload the Salesforce tab and try again.");
    showError(w.message, w.raw);
  } finally {
    if (token === state.run) { state.busy = false; setProgress(""); updateButtons(); }
  }
}

function render() {
  const m = analyze(state.facts, { now: new Date() });
  state.model = m;
  $("#results").hidden = false;
  $("#hero").dataset.tone = m.headline.tone;
  const h = $("#headline");
  h.textContent = m.headline.text;
  h.className = `headline ${m.headline.tone}`;
  $("#lines").replaceChildren(...m.lines.slice(1).map((t) => el("p", { text: t })));
  $("#todo").replaceChildren(...(m.todo.length ? [el("p", { class: "lead", text: "What to do" }), el("ul", {}, m.todo.map((t) => el("li", { text: t })))] : []));
  $("#copied").textContent = "";
  $("#copyFallback").hidden = true;
  $("#readAt").textContent = `Read ${new Date(m.readAt).toLocaleString()}${m.apiVersion ? ` (API version ${m.apiVersion})` : ""}${m.timings?.total ? ` in ${(m.timings.total / 1000).toFixed(1)} seconds` : ""}. ${CHECKS_SETUP_SENTENCE} ${APEX_SENTENCE}`;
  $("#lookupAnswer").replaceChildren();
  renderDomains();
  renderRuntime();
  renderUnread();
  renderSettings();
  $("#notCovered").replaceChildren(...NOT_COVERED.map((t) => el("li", { text: t })));
  const raws = [...m.parts.filter((p) => p.raw).map((p) => `${p.what}: ${p.raw}`), ...m.unreadFlows.filter((u) => u.raw).map((u) => `Flow ${flowName(u.flow)}: ${u.raw}`), ...m.unreadAlerts.filter((u) => u.raw).map((u) => `Email alert ${u.name}: ${u.raw}`)];
  if (m.substitute.raw) raws.push(`Substitute setting: ${m.substitute.raw}`);
  if (m.limits.raw) raws.push(`Limits: ${m.limits.raw}`);
  $("#dkimSwitch").textContent = m.dkimSwitch.text;
  $("#tech").textContent = raws.join("\n");
}

function countsLine(d) {
  const bits = [];
  if (d.owas.length) bits.push(`${d.owas.length} org-wide ${plural(d.owas.length, "address", "addresses")}`);
  if (d.users) bits.push(`${nf(d.users)} active ${plural(d.users, "user", "users")}`);
  if (d.flows.length) bits.push(`${d.flows.length} ${plural(d.flows.length, "flow", "flows")}`);
  if (d.alerts.length) bits.push(`${d.alerts.length} email ${plural(d.alerts.length, "alert", "alerts")}`);
  return bits.length ? bits.join(" · ") : "Not used by any flow, alert, org-wide address or active user";
}

function domainItem(d) {
  const more = [];
  if (d.owas.length) more.push(el("h3", { text: "Org-wide addresses" }), el("ul", {}, d.owas.map((o) => el("li", { text: `${o.address}${o.isVerified ? " (address verified)" : " (address NOT verified)"}` }))));
  if (d.flows.length) {
    more.push(el("h3", { text: "Flows" }), el("ul", {}, d.flows.map((x) => el("li", {},
      x.flow.label || x.flow.apiName,
      x.flow.label && x.flow.apiName && x.flow.label !== x.flow.apiName ? el("span", { class: "apiname", text: ` ${x.flow.apiName}` }) : null,
      el("span", { class: "sub", text: ` · ${x.steps.length} ${plural(x.steps.length, "step", "steps")}: ${[...new Set(x.steps.map((s) => s.address))].join(", ")}` })))));
  }
  if (d.alerts.length) {
    more.push(el("h3", { text: "Email alerts" }), el("ul", {}, d.alerts.map((x) => el("li", {},
      x.name,
      el("span", { class: "sub", text: ` · ${x.address}${x.startedBy.length ? ` · started by ${x.startedBy.map(flowName).join(", ")}` : ""}` })))));
  }
  const li = el("li", { class: "dom", "data-mark": d.chip.tone },
    el("div", { class: "dom-head" },
      el("span", { class: "dom-name", text: d.domain }),
      el("span", { class: `chip ${d.chip.tone}`, text: d.chip.text })),
    el("div", { class: "dom-counts", text: countsLine(d) }),
    d.lead ? el("p", { class: "lead-line", text: d.lead }) : null,
    el("p", { text: d.reason }),
    ...d.notes.map((t) => el("p", { class: "sub", text: t })),
    el("p", { class: "outcome", text: d.outcomeShort }),
    d.todo.length ? el("ul", { class: "todo" }, d.todo.map((t) => el("li", { text: t }))) : null,
    more.length ? el("details", {}, el("summary", { text: "Who uses it" }), ...more) : null);
  return li;
}

function renderDomains() {
  const m = state.model;
  const shown = filterDomains(m, { show: $("#showWhich").value, search: $("#domainSearch").value });
  const c = m.counts;
  $("#domainsHint").textContent = `${nf(c.domains)} sending ${plural(c.domains, "domain", "domains")} found: ${c.verified} verified, ${c.notverified} not verified, ${c.public} public ${plural(c.public, "provider", "providers")}, ${c.unknown} could not tell. Worst first. Addresses of active users count too (${nf(c.users)} users${m.skippedUsers ? `; ${nf(m.skippedUsers)} guest and system users are left out` : ""}).`;
  $("#domainCount").textContent = `Showing ${nf(shown.length)} of ${nf(m.domains.length)} sending ${plural(m.domains.length, "domain", "domains")}.`;
  $("#domainList").replaceChildren(...(shown.length ? shown.map(domainItem) : [el("li", { class: "sub", text: m.domains.length ? "Nothing matches. Choose \"All sending domains\" or clear the search." : "No sending domain was found." })]));
}

/** "Showing N of M flows and email alerts." while a search is typed; nothing when the search is empty. */
function searchCount(f) {
  return $("#domainSearch").value.trim() ? `Showing ${nf(f.shown)} of ${nf(f.total)} ${plural(f.total, "flow or email alert", "flows and email alerts")} that match the search.` : "";
}

function renderRuntime() {
  const m = state.model;
  const f = filterRuntime(m, $("#domainSearch").value);
  const items = [
    ...f.flows.map((r) => el("li", {}, el("strong", { text: `Flow: ${r.flow.label || r.flow.apiName}` }), r.flow.apiName && r.flow.label !== r.flow.apiName ? el("span", { class: "apiname", text: ` ${r.flow.apiName}` }) : null,
      el("div", { class: "sub", text: [...new Set(r.steps.map((s) => s.why))].join(" ") }))),
    ...f.alerts.map((r) => el("li", {}, el("strong", { text: `Email alert: ${r.name}` }), el("div", { class: "sub", text: `${r.why}${r.startedBy.length ? ` Started by ${r.startedBy.map(flowName).join(", ")}.` : ""}` }))),
  ];
  $("#runtimePanel").hidden = !f.total;
  $("#runtimeCount").textContent = searchCount(f);
  $("#runtimeList").replaceChildren(...items);
}

function renderUnread() {
  const m = state.model;
  const f = filterUnread(m, $("#domainSearch").value);
  const items = [
    ...m.parts.map((p) => el("li", {}, el("strong", { text: `${p.what[0].toUpperCase()}${p.what.slice(1)}` }), el("div", { class: "sub", text: "Could not be read. See Technical details." }))),
    ...(m.stopped ? [el("li", {}, el("strong", { text: "The check was stopped" }), el("div", { class: "sub", text: "You pressed Stop, so what is shown is not complete." }))] : []),
    ...f.flows.map((u) => el("li", {}, el("strong", { text: `Flow: ${u.flow.label || u.flow.apiName}` }), u.flow.apiName && u.flow.label !== u.flow.apiName ? el("span", { class: "apiname", text: ` ${u.flow.apiName}` }) : null, el("div", { class: "sub", text: u.plain }))),
    ...f.alerts.map((u) => el("li", {}, el("strong", { text: `Email alert: ${u.name}` }), el("div", { class: "sub", text: u.plain }))),
  ];
  $("#unreadPanel").hidden = !(f.total || m.parts.length || m.stopped);
  $("#unreadCount").textContent = searchCount(f);
  $("#unreadList").replaceChildren(...items);
}

function renderSettings() {
  const m = state.model;
  $("#substituteText").textContent = m.substitute.text;
  $("#substituteHint").textContent = m.substitute.state === "unknown"
    ? "Until it is known, the answer says \"blocked, or sent from a substitute address if that setting is on\"."
    : "";
  $("#limitList").replaceChildren(...(m.limits.state === "read"
    ? m.limits.rows.map((r) => el("li", { text: `${r.name}: ${r.text}` }))
    : [el("li", { text: "The limits could not be read." })]));
}

// ---------- the look-up box ----------

function doLookup() {
  if (!state.model) return;
  const r = lookup($("#lookupInput").value, state.model);
  if (!r.ok) { $("#lookupAnswer").replaceChildren(el("p", { class: "sub", text: r.message })); return; }
  $("#lookupAnswer").replaceChildren(el("div", { class: "answer", "data-mark": r.chip.tone },
    el("div", { class: "dom-head" },
      el("span", { class: "dom-name", text: r.address || r.domain }),
      el("span", { class: `chip ${r.chip.tone}`, text: r.chip.text })),
    r.lead ? el("p", { class: "lead-line", text: r.lead }) : null,
    el("p", { text: r.reason }),
    el("p", { text: r.outcome }),
    r.lines.length ? el("ul", {}, r.lines.map((t) => el("li", { text: t }))) : null,
    r.todo.length ? el("ul", {}, r.todo.map((t) => el("li", { text: t }))) : null));
}
$("#lookupGo").addEventListener("click", doLookup);
$("#lookupInput").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); doLookup(); } });
$("#lookupInput").addEventListener("input", () => { if (!$("#lookupInput").value.trim()) $("#lookupAnswer").replaceChildren(); });

// ---------- show filter, copy, file, stop ----------

$("#showWhich").addEventListener("change", () => { if (state.model) renderDomains(); });
let searchTimer = null;
$("#domainSearch").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { if (state.model) { renderDomains(); renderRuntime(); renderUnread(); } }, 120); });

$("#copy").addEventListener("click", async () => {
  if (!state.model) return;
  const text = copyText(state.model, { orgName: state.orgName });
  const { copied } = await copyWithFallback(text, navigator.clipboard);
  $("#copied").textContent = copied ? "Copied. Paste it into your ticket." : "";
  $("#copyFallback").hidden = copied;
  if (!copied) {
    const ta = $("#copyText");
    ta.value = text;
    ta.focus();
    ta.select();
  }
});

$("#csv").addEventListener("click", () => {
  if (!state.model) return;
  const blob = new Blob([csvText(state.model)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: csvName(state.model, new Date()) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $("#copied").textContent = `Downloaded all ${nf(state.model.domains.length)} sending ${plural(state.model.domains.length, "domain", "domains")}${state.model.notFull ? "; the file says what was not checked" : ""}.`;
});

$("#check").addEventListener("click", run);
$("#stop").addEventListener("click", () => { state.stop = true; setProgress("Stopping…"); });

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
  state.orgName = o.name || host || "";
  document.title = `Will this email be delivered? – ${o.name || host}`;
}

function hideOrgParts() {
  document.querySelectorAll(".org-only").forEach((n) => (n.hidden = true));
}

async function connect() {
  if (DEMO) {
    state.orgName = "Made-up org";
    $("#org").replaceChildren(el("span", { class: "badge demo", text: "DEMO" }), " Made-up org and senders, no org connected");
    $("#demoPanel").hidden = false;
    $("#readHint").textContent = "This shows made-up senders. Nothing is read from an org, and nothing is changed.";
    $("#demoKind").replaceChildren(...DEMO_VARIANTS.map((v) => el("option", { value: v.id, text: v.label })));
    $("#demoKind").value = state.demoVariant;
    $("#demoKind").addEventListener("change", () => { state.demoVariant = $("#demoKind").value; clearResult(); });
    return true;
  }
  try {
    let session;
    if (DEV) {
      session = { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf` };
    } else if (HOST && typeof chrome !== "undefined" && chrome.cookies) {
      $("#org").textContent = `Connecting to ${HOST}…`;
      try { session = await findSession(HOST, chrome.cookies); } catch (e) { throw new SessionLookupError(e?.message || ""); }
    } else {
      $("#org").textContent = "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab.";
      hideOrgParts();
      return false;
    }
    state.api = new SfApi(session);
    await useNewestVersion(state.api);
    const org = await readOrg(state.api, DEV ? "local dev server" : session.apiHost);
    showOrg(org, DEV ? "" : session.apiHost, DEV ? "Local dev server" : null);
    return true;
  } catch (e) {
    state.api = null;
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    hideOrgParts();
    const w = connectErrorWords(e, HOST);
    $("#panelRead").hidden = true;
    $("main").prepend($("#error"));
    showError(w.message, w.raw);
    return false;
  }
}

connect().then((ok) => { if (ok) { updateButtons(); $("#check").focus(); } }).catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
updateButtons();
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS.email, version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
