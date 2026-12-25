// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, isSalesforceHost, useNewestVersion } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { errorWords, connectErrorWords, SessionLookupError } from "../../shared/permission-logic.js";
import { el } from "../../shared/combo.js";
import { showOrg as drawOrg, showDemoOrg } from "../../shared/org-line.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import { NEVER_CHECKED, analyze, countWords, csvName, csvText, linkUrl, linkWords, plural, scopeWords } from "./forecast-check-logic.js";
import { readForecastCheck } from "./forecast-check-read.js";
import { DEMO_CASES, demoFetch } from "./forecast-check-demo.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const LINK_HOST = !DEMO && HOST && isSalesforceHost(HOST) ? HOST : null;

const $ = (sel) => document.querySelector(sel);

let manifestVersion = "";
try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }

// Kept in memory for this page only.
const state = { api: null, model: null };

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

function listInto(box, lines) {
  box.hidden = !lines.length;
  box.replaceChildren(...lines.map((t) => el("li", { text: t })));
}

/** The names behind a count: written out when there are a few, folded (never cut) when there are many. */
function names(f) {
  if (!f.items.length) return null;
  if (f.items.length <= 5) return el("p", { class: "people", text: `${f.itemsTitle}: ${f.items.join("; ")}` });
  return el("details", {}, el("summary", { text: `${f.itemsTitle}: show all ${f.items.length}` }), el("p", { class: "people", text: f.items.join("; ") }));
}

/** A username that wraps only before "@" or after ".", not in the middle of a word. */
function username(text) {
  return el("span", { class: "api" }, text.split(/(?<=\.)|(?=@)/).flatMap((piece, i) => (i ? [el("wbr"), piece] : [piece])));
}

/** A link into Setup (nothing in the demo, or without a Salesforce host). */
function setupLink(link) {
  const href = LINK_HOST ? linkUrl(LINK_HOST, link) : null;
  return href ? el("a", { href, target: "_blank", rel: "noopener noreferrer", text: linkWords(link) }) : null;
}

function findingRow(check, f) {
  const link = setupLink(f.link);
  return el("tr", {},
    el("th", { scope: "row" }, f.name, f.username ? username(f.username) : null),
    check.contextHeader ? el("td", { text: check.contextHeader === "Kind" ? f.kind : f.place }) : null,
    el("td", {}, f.what, names(f)),
    el("td", { class: "fix" }, f.fix, link ? [" ", link] : null));
}

function findingTable(check) {
  return el("table", { class: "gaps" },
    el("colgroup", {}, el("col", { class: "name" }), check.contextHeader ? el("col", { class: "context" }) : null, el("col", {}), el("col", { class: "fix" })),
    el("thead", {}, el("tr", {},
      el("th", { scope: "col", text: check.nameHeader }),
      check.contextHeader ? el("th", { scope: "col", text: check.contextHeader }) : null,
      el("th", { scope: "col", text: "What is wrong" }),
      el("th", { scope: "col", text: "Where to fix it" }))),
    el("tbody", {}, check.findings.map((f) => findingRow(check, f))));
}

function checkPanel(check) {
  const several = check.parts.length > 1;
  const line = (p) => el("p", { class: p.state === "not-used" ? "unused" : "unread", text: `Not checked${several ? ` (${p.label})` : ""}: ${p.reason}.` });
  const none = check.state === "checked" ? "Nothing found." : check.state === "partial" ? "Nothing found in the parts that were checked." : "";
  return el("section", { class: "panel check-panel", id: `check-${check.id}` },
    el("h2", { text: `${check.title} (${countWords(check)})` }),
    el("p", { class: "hint", text: check.why }),
    check.parts.filter((p) => p.state !== "checked").map(line),
    check.findings.length ? findingTable(check) : none ? el("p", { class: "empty small", text: none }) : null);
}

function overviewRow(check) {
  const cls = check.state === "not-checked" || check.state === "partial" ? "unrun" : check.state === "not-used" ? "unused" : check.findings.length ? "found" : "";
  return el("li", {}, el("a", { href: `#check-${check.id}`, text: check.title }), el("span", { class: `n ${cls}`, text: countWords(check) }));
}

function draw(model) {
  state.model = model;
  const off = model.forecasting === "off";
  $("#hero").dataset.tone = model.headline.tone;
  $("#headline").textContent = model.headline.text;
  $("#turnOn").hidden = !off;
  const settings = off ? setupLink({ page: "Forecasting3Settings" }) : null;
  $("#turnOnLink").replaceChildren(...(settings ? [" ", settings] : []));
  listInto($("#failedList"), model.failed);
  listInto($("#skippedList"), model.skipped);
  $("#overview").hidden = off;
  $("#overview").replaceChildren(...model.checks.map(overviewRow));
  $("#scope").replaceChildren(...scopeWords(model).map((t) => el("p", { text: t })));
  $("#actions").hidden = off;
  $("#downloaded").textContent = "";
  $("#readAt").textContent = `Read at ${new Date(model.readAt).toLocaleString()}${model.apiVersion ? ` (API version ${model.apiVersion})` : ""}.`;
  $("#checks").replaceChildren(...model.checks.map(checkPanel));
  $("#notesPanel").hidden = !model.raws.length;
  $("#tech").textContent = model.raws.join("\n");
  $("#results").hidden = false;
}

$("#neverList").replaceChildren(...NEVER_CHECKED.map((t) => el("li", { text: t })));

$("#csv").addEventListener("click", () => {
  if (!state.model) return;
  const url = URL.createObjectURL(new Blob([csvText(state.model)], { type: "text/csv;charset=utf-8" }));
  const a = el("a", { href: url, download: csvName(state.model, new Date()) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  const n = state.model.total;
  $("#downloaded").textContent = `Downloaded ${n} ${plural(n, "gap", "gaps")}${state.model.incomplete || state.model.skipped.length ? "; the file says what was not checked" : ""}.`;
});

// ---------- connecting ----------

function hideOrgParts() {
  document.querySelectorAll(".org-only").forEach((n) => (n.hidden = true));
}

async function connect() {
  if (DEMO) {
    const chosen = params.get("case") || "";
    state.api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", fetchImpl: demoFetch(chosen) });
    showDemoOrg($("#org"));
    $("#demoHints").hidden = false;
    $("#demoHintTitle").textContent = `Things to try in this demo (${DEMO_CASES.length})`;
    $("#demoHintList").replaceChildren(...DEMO_CASES.map((c) => el("li", {},
      c.id === chosen ? el("strong", { text: `${c.text} (shown)` }) : el("a", { href: `?demo=1${c.id ? `&case=${c.id}` : ""}`, text: c.text }))));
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
    const d = drawOrg($("#org"), { org, host: DEV ? "" : session.apiHost, dev: DEV });
    document.title = `Forecast setup check – ${d.name}`;
    return true;
  } catch (e) {
    state.api = null;
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    hideOrgParts();
    const w = connectErrorWords(e, HOST);
    showError(w.message, w.raw);
    return false;
  }
}

async function load() {
  try {
    const facts = await readForecastCheck(state.api, { progress: setProgress });
    draw(analyze(facts));
  } catch (e) {
    const w = errorWords(e, "Could not read the forecast setup. If you have been away a while, reload the Salesforce tab and try again.");
    showError(w.message, w.raw);
  } finally {
    setProgress("");
  }
}

connect().then((ok) => { if (ok) return load(); }).catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS.forecast, version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
