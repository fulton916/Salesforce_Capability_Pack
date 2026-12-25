// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, useNewestVersion } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { errorWords, connectErrorWords, SessionLookupError } from "../../shared/permission-logic.js";
import { el } from "../../shared/combo.js";
import { showOrg as drawOrg, showDemoOrg } from "../../shared/org-line.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import { NOT_CHECKED, OPEN_HEADER, analyze, csvName, csvText, downloadedWords, headPieces, headWidth, recordTypeWords, shownRows, uncheckedWords } from "./stage-map-logic.js";
import { readStageMap } from "./stage-map-read.js";
import { DEMO_CASES, demoFetch } from "./stage-map-demo.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");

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

// ---------- the table ----------

// A name is shown in the pieces of headPieces (stage-map-logic.js): a line may break between two pieces, and inside a
// long one only.
const words = (text) => headPieces(text).flatMap((p, i) => [i ? el("wbr") : null, p.long ? el("span", { class: "long-word", text: p.text }) : p.text]).filter(Boolean);

// A header's words twice: an unseen copy that gives the column its width, and the copy that is shown (stage-map.css).
const headText = (make) => [el("div", { class: "size", "aria-hidden": "true" }, make()), el("div", { class: "shown" }, make())];

function recordTypeHead(c) {
  const th = el("th", { scope: "col", class: "rt" }, headText(() => [
    el("span", { class: "rt-name" }, words(c.name)),
    el("span", { class: "sub" }, words(`Process: ${c.processName}`)),
    c.inactive ? el("span", { class: "tag", text: "Inactive record type" }) : null]));
  th.style.setProperty("--head", `${headWidth(c)}px`); // stage-map.css holds it between 76px and 180px
  return th;
}

function needsLook(row) {
  return el("td", { class: "look" },
    row.flags.map((f) => el("div", { class: "flag", text: f.text })),
    row.notChecked.length ? el("div", { class: "unread", text: `Not checked: ${row.notChecked.join("; ")}` }) : null);
}

// One sales process per line, in a column as wide as the longest of them, so a row stays low.
const processCell = (row, cls) => el("td", { class: `processes ${cls}` }, el("div", {}, row.processLines.map((t) => el("div", { text: t }))));

function stageRow(model, row) {
  const unread = (text) => (text === NOT_CHECKED ? "unread" : "");
  return el("tr", { class: row.flags.length ? "flagged" : "" },
    el("th", { scope: "row", class: "stage" },
      el("span", { class: "stage-name", text: row.label }),
      row.apiName !== row.label ? el("span", { class: "api", text: row.apiName }) : null),
    needsLook(row),
    el("td", { text: row.type }),
    el("td", { class: row.active === "Yes" ? "" : "quiet", text: row.active }),
    el("td", { class: "num", text: row.probability }),
    el("td", { text: row.category }),
    model.recordTypesUnread ? el("td", { class: "unread", text: NOT_CHECKED }) : row.cells.map((c) => el("td", { class: `cell ${c.state}`, text: c.text })),
    processCell(row, unread(row.processes)),
    el("td", { class: `num ${unread(row.open)}`, text: row.open }));
}

function drawTable() {
  const model = state.model;
  const only = $("#onlyFlagged").checked;
  const rows = shownRows(model, only);
  $("#downloaded").textContent = "";
  const unchecked = uncheckedWords(model, only);
  $("#uncheckedNote").textContent = unchecked;
  $("#uncheckedNote").hidden = !unchecked;
  if (!rows.length) {
    const text = model.failed.length ? "No problem was found in what could be read, but not everything could be checked." : "No stage needs a look.";
    $("#table").replaceChildren(el("p", { class: "empty small", text }));
    return;
  }
  const head = el("tr", {},
    el("th", { scope: "col", class: "stage", text: "Stage" }),
    el("th", { scope: "col", class: "look", text: "Needs a look" }),
    el("th", { scope: "col", text: "Open / won / lost" }),
    el("th", { scope: "col", text: "Active" }),
    el("th", { scope: "col", class: "num", text: "Probability" }),
    el("th", { scope: "col", text: "Forecast category" }),
    model.recordTypesUnread ? el("th", { scope: "col", text: "Record types" }) : model.columns.map(recordTypeHead),
    el("th", { scope: "col", class: "processes", text: "Sales processes" }),
    el("th", { scope: "col", class: "num count" }, headText(() => OPEN_HEADER)));
  $("#table").replaceChildren(el("table", {}, el("thead", {}, head), el("tbody", {}, rows.map((r) => stageRow(model, r)))));
}

function draw(model) {
  state.model = model;
  if (model.stagesUnreadable) {
    showError(model.failed.join(" "), model.raws.join("\n"));
    return;
  }
  $("#hero").dataset.tone = model.headline.tone;
  $("#headline").textContent = model.headline.text;
  $("#failedList").hidden = !model.failed.length;
  $("#failedList").replaceChildren(...model.failed.map((t) => el("li", { text: t })));
  const read = new Date(model.readAt).toLocaleString();
  $("#summaryLine").textContent = `${model.summary}. Read at ${read}${model.apiVersion ? ` (API version ${model.apiVersion})` : ""}.`;
  const words = recordTypeWords(model);
  $("#recordTypeHint").textContent = words;
  $("#recordTypeHint").hidden = !words;
  $("#notesPanel").hidden = !model.raws.length;
  $("#tech").textContent = model.raws.join("\n");
  $("#results").hidden = false;
  drawTable();
}

$("#onlyFlagged").addEventListener("change", () => { if (state.model) drawTable(); });

$("#csv").addEventListener("click", () => {
  if (!state.model) return;
  const options = { onlyFlagged: $("#onlyFlagged").checked };
  const url = URL.createObjectURL(new Blob([csvText(state.model, options)], { type: "text/csv;charset=utf-8" }));
  const a = el("a", { href: url, download: csvName(state.model, new Date(), options) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $("#downloaded").textContent = downloadedWords(state.model, options.onlyFlagged);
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
    document.title = `Opportunity stage map – ${d.name}`;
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
    const facts = await readStageMap(state.api, { progress: setProgress });
    draw(analyze(facts));
  } catch (e) {
    const w = errorWords(e, "Could not read the opportunity stages. If you have been away a while, reload the Salesforce tab and try again.");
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
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS.stagemap, version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
