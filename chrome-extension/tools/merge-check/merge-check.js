// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, useNewestVersion } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { errorWords, connectErrorWords, SessionLookupError, PlainError, copyWithFallback } from "../../shared/permission-logic.js";
import { el } from "../../shared/combo.js";
import { setDisabledReason } from "../../shared/button-reason.js";
import { showOrg as drawOrg, showDemoOrg } from "../../shared/org-line.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import { GROUPS, LAYOUT_EXPLAIN, LAYOUT_WORDS, MARK_WORDS, RULES_NOTE, accountsFrom, analyze, copyText, csvName, csvText, dateTimeText, groupNotCounted, nf, notCountedText, plural, recordStart, sameId, summaries, testedText } from "./merge-check-logic.js";
import { readMergeFacts } from "./merge-check-read.js";
import { DEMO_ORG, DEMO_SETS, demoFacts } from "./merge-check-demo.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const BROWSER_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const SHORT = 120; // longer text is folded, with a way to see all of it

const $ = (sel) => document.querySelector(sel);
const inputs = [$("#account1"), $("#account2"), $("#account3")];

let manifestVersion = "";
try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }

// Kept in memory for this page only.
const state = { api: null, orgName: "", facts: null, model: null, keepId: "", onlyLost: true, busy: false, run: 0, stop: false };

function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}
const setProgress = (t) => { $("#progress").textContent = t || ""; };

function showProblems(problems = {}) {
  inputs.forEach((input, i) => {
    const p = $(`#problem${i + 1}`);
    p.textContent = problems[i] || "";
    p.hidden = !problems[i];
    if (problems[i]) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  });
}

// ---------- the form ----------

for (const input of inputs) {
  input.addEventListener("input", () => { clearResult(); showError(""); showProblems(); updateButtons(); });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); run(); } });
}

function updateButtons() {
  setDisabledReason($("#show"), inputs.filter((i) => i.value.trim()).length >= 2 ? "" : "Enter at least two accounts first.");
  if (state.busy || !(DEMO || state.api)) $("#show").disabled = true; // busy or still connecting: no reason (the page says what is happening)
  $("#stop").hidden = !state.busy || DEMO;
}

function clearResult() {
  state.run++; // an answer still being read is dropped
  state.busy = false;
  state.facts = null;
  state.model = null;
  $("#rulesList").replaceChildren(); // a new read starts with every formula closed
  setProgress("");
  $("#results").hidden = true;
}

async function run() {
  if ($("#show").disabled) return;
  clearResult();
  showError("");
  const given = accountsFrom(inputs.map((i) => i.value));
  showProblems(given.problems);
  if (given.problems) {
    updateButtons();
    inputs[Number(Object.keys(given.problems)[0])].focus();
    return;
  }
  const token = state.run;
  state.busy = true;
  state.stop = false;
  updateButtons();
  try {
    setProgress("Reading the accounts…");
    const progress = (t) => { if (token === state.run && !state.stop) setProgress(t); };
    const facts = DEMO ? demoFacts(given.ids) : await readMergeFacts(state.api, { ids: given.ids }, { progress, shouldStop: () => state.stop || token !== state.run });
    if (token !== state.run) return;
    if (!facts) throw new PlainError("Those accounts are not in this demo. Choose a set under \"Things to try in this demo\".");
    state.facts = facts;
    state.keepId = facts.accounts[0].id;
    $("#filter").value = "";
    setFilter(true);
    drawKeep();
    redraw();
    $("#results").hidden = false;
  } catch (e) {
    if (token !== state.run) return;
    const w = errorWords(e, "Could not read these accounts. If you have been away a while, reload the Salesforce tab and try again.");
    showError(w.message, w.raw);
  } finally {
    if (token === state.run) { state.busy = false; setProgress(""); updateButtons(); }
  }
}

$("#show").addEventListener("click", run);
$("#stop").addEventListener("click", () => { state.stop = true; setProgress("Stopping…"); });

// ---------- the answer ----------

/** Built once per read, so choosing an account keeps the keyboard focus. */
function drawKeep() {
  $("#keepList").replaceChildren(...summaries(state.facts).map((s) => el("label", { class: "keep" },
    el("input", { type: "radio", name: "keep", value: s.id, autocomplete: "off", checked: sameId(s.id, state.keepId), onchange: () => { state.keepId = s.id; redraw(); } }),
    el("span", {},
      el("strong", { text: s.name }),
      el("span", { class: "sub", text: `Owner: ${s.owner || "name not available"}. Created ${s.created ? dateTimeText(s.created, BROWSER_TZ) : "date not available"}.` }),
      el("span", { class: "result", text: s.line })))));
}

function valueCell(cell) {
  const content = cell.text.length <= SHORT ? cell.text
    : el("details", {}, el("summary", { text: `${cell.text.slice(0, SHORT)}… (show all)` }), el("div", { class: "full", text: cell.text }));
  return el("td", { class: "value" }, cell.lost ? el("span", { class: "lost-tag", text: "Lost" }) : null, content);
}

function fieldTable(m, rows, withNotes) {
  return el("table", {},
    el("thead", {}, el("tr", {}, el("th", { scope: "col", text: "Field" }),
      m.accounts.map((a) => el("th", { scope: "col" }, a.name, a.kept ? el("span", { class: "kept-tag", text: "Kept" }) : null)))),
    el("tbody", {}, rows.map((r) => el("tr", {},
      el("td", { class: "item" }, r.label, el("span", { class: "api", text: r.name }),
        withNotes && r.keptEmpty ? el("span", { class: "empty-tag", text: "Kept account is empty" }) : null,
        r.layout ? el("span", { class: "layout-tag", text: LAYOUT_WORDS[r.layout] }) : null),
      r.cells.map(valueCell)))));
}

function drawFields() {
  const m = state.model;
  const words = $("#filter").value.trim().toLowerCase();
  const pool = state.onlyLost ? m.rows.filter((r) => r.lost) : m.rows;
  const rows = pool.filter((r) => !words || r.label.toLowerCase().includes(words) || r.name.toLowerCase().includes(words));
  const nothing = !pool.length ? (state.onlyLost ? `No value you can see ${m.partial ? "and that was read " : ""}would be lost.` : "No field that was read differs.") : "No field matches the filter.";
  $("#fieldTable").replaceChildren(rows.length ? fieldTable(m, rows, true) : el("p", { class: "empty small", text: nothing }));
  const marked = rows.some((r) => r.layout);
  $("#layoutExplain").hidden = !marked;
  $("#layoutExplain").textContent = marked ? LAYOUT_EXPLAIN : "";
}

function setFilter(onlyLost) {
  state.onlyLost = onlyLost;
  $("#onlyLost").setAttribute("aria-pressed", String(onlyLost));
  $("#allDiffer").setAttribute("aria-pressed", String(!onlyLost));
}
$("#onlyLost").addEventListener("click", () => { setFilter(true); drawFields(); });
$("#allDiffer").addEventListener("click", () => { setFilter(false); drawFields(); });
$("#filter").addEventListener("input", () => { if (state.model) drawFields(); });

function fieldExtras(m) {
  return [
    m.formulas.length ? el("details", {}, el("summary", { text: `Worked out again after the merge (${m.formulas.length} formula ${plural(m.formulas.length, "field", "fields")})` }), el("div", { class: "tablewrap" }, fieldTable(m, m.formulas, false))) : null,
    m.encrypted.length ? el("p", { text: `Encrypted text cannot be compared: ${m.encrypted.map((f) => f.label).join(", ")}.` }) : null,
    el("p", { class: "hint", text: "Not compared, because Salesforce fills them in: the record Id, the last modified, viewed and activity dates, and other system fields." }),
  ].filter(Boolean);
}

function drawRules(m) {
  $("#rulesPanel").hidden = !m.rules.length;
  $("#rulesNote").textContent = m.rules.length ? RULES_NOTE : "";
  // Formulas the person opened stay open when the list is drawn again for another kept account.
  const open = new Set([...$("#rulesList").querySelectorAll("details[open]")].map((d) => d.getAttribute("data-rule")));
  $("#rulesList").replaceChildren(...m.rules.map((r) => el("li", { class: `rule ${r.mark}` },
    el("div", { class: "rule-head" }, el("strong", { text: r.name }), el("span", { class: "chip", text: MARK_WORDS[r.mark] })),
    r.message ? el("div", { text: `Message: ${r.message}` }) : null,
    el("div", { text: `Why: ${r.why}` }),
    r.formula ? el("details", { "data-rule": r.id, open: open.has(r.id) }, el("summary", { text: "Formula" }), el("div", { class: "formula", text: r.formula })) : null)));
}

function relatedTable(m, lines) {
  const dups = m.accounts.slice(1);
  return el("div", { class: "tablewrap" }, el("table", {},
    el("thead", {}, el("tr", {}, el("th", { scope: "col", text: "Kind" }),
      dups.map((a) => el("th", { scope: "col", class: "num", text: a.name })),
      el("th", { scope: "col", class: "num", text: "Total" }), el("th", { scope: "col", text: "What happens" }), el("th", { scope: "col", text: "Tested?" }))),
    el("tbody", {}, lines.map((l) => el("tr", {},
      el("td", { class: "kind", text: l.label }),
      dups.map((a) => el("td", { class: "num", text: nf(l.per.find((p) => sameId(p.accountId, a.id))?.n || 0) })),
      el("td", { class: "num", text: nf(l.total) }), el("td", { text: l.what }), el("td", { class: "tested", text: testedText(l) }))))));
}

function drawRelated(m) {
  const out = [];
  for (const g of GROUPS) {
    const lines = m.lines.filter((l) => l.group === g.id);
    if (lines.length) out.push(el("h3", { text: g.title }), relatedTable(m, lines));
  }
  if (!m.lines.length) out.push(el("p", { class: "empty small", text: "No related record was found on the duplicates in what was read." }));
  if (m.notCounted.length) {
    const { listed, folded } = groupNotCounted(m.notCounted);
    out.push(el("h3", { text: "Could not be counted" }));
    if (listed.length) out.push(el("ul", {}, listed.map((n) => el("li", { class: "warn-text", text: notCountedText(n) }))));
    if (folded.length) out.push(el("details", {}, el("summary", { class: "warn-text", text: `Not reached because you pressed Stop (${folded.length} kinds)` }), el("ul", {}, folded.map((n) => el("li", { text: n.what })))));
  }
  out.push(...m.off.map((t) => el("p", { class: "hint", text: t })));
  if (m.zeros.length) out.push(el("details", {}, el("summary", { text: `None on the duplicates (${m.zeros.length} ${plural(m.zeros.length, "kind", "kinds")})` }), el("ul", {}, m.zeros.map((t) => el("li", { text: t })))));
  $("#relatedList").replaceChildren(...out);
}

/** Draw everything again for the account to keep. Nothing is read. Only the headline is announced to a screen reader. */
function redraw() {
  if (!state.facts) return;
  const m = (state.model = analyze(state.facts, state.keepId, { timeZone: BROWSER_TZ }));
  $("#hero").dataset.tone = m.headline.tone;
  if ($("#headline").textContent !== m.headline.text) $("#headline").textContent = m.headline.text;
  $("#refusedPanel").hidden = !m.blockers.length;
  $("#refusedList").replaceChildren(...m.blockers.map((t) => el("li", { text: t })));
  $("#checkList").replaceChildren(...m.checks.map((t) => el("li", { text: t })));
  drawRules(m);
  drawFields();
  $("#createdLine").textContent = m.createdLine;
  $("#fieldExtra").replaceChildren(...fieldExtras(m));
  drawRelated(m);
  $("#gapList").replaceChildren(...m.gaps.map((t) => el("li", { text: t })));
  $("#notChecked").replaceChildren(...m.notChecked.map((t) => el("li", { text: t })));
  $("#skipped").hidden = !m.skipped.length;
  $("#skippedTitle").textContent = `Not counted on purpose (${m.skipped.length})`;
  $("#skippedList").replaceChildren(...m.skipped.map((s) => el("li", { text: `${s.object}.${s.field}: ${s.why}` })));
  $("#copied").textContent = "";
  $("#copyFallback").hidden = true;
  $("#readAt").textContent = `Read at ${dateTimeText(m.readAt, BROWSER_TZ)}${m.apiVersion ? ` (API version ${m.apiVersion})` : ""}`;
  $("#notesPanel").hidden = !m.raws.length;
  $("#tech").textContent = m.raws.join("\n");
}

$("#copy").addEventListener("click", async () => {
  if (!state.model) return;
  const text = copyText(state.model, { orgName: state.orgName, timeZone: BROWSER_TZ });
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
  const url = URL.createObjectURL(new Blob([csvText(state.model)], { type: "text/csv;charset=utf-8" }));
  const a = el("a", { href: url, download: csvName(state.model, new Date()) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $("#copied").textContent = `Downloaded${state.model.partial ? "; the file says what could not be checked" : ""}.`;
});

// ---------- connecting ----------

function hideOrgParts() {
  document.querySelectorAll(".org-only").forEach((n) => (n.hidden = true));
}

function fill(ids) {
  inputs.forEach((input, i) => (input.value = ids[i] || ""));
  showProblems();
  updateButtons();
}

async function connect() {
  if (DEMO) {
    state.orgName = DEMO_ORG.name;
    showDemoOrg($("#org"));
    $("#demoHints").hidden = false;
    $("#demoHintTitle").textContent = `Things to try in this demo (${DEMO_SETS.length})`;
    $("#demoHintList").replaceChildren(...DEMO_SETS.map((s) => el("li", {}, s.text,
      el("button", { type: "button", class: "link", onclick: () => { clearResult(); showError(""); fill(s.ids); run(); }, text: s.button }))));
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
    state.orgName = org.name || (DEV ? "" : session.apiHost);
    document.title = `What happens if I merge these accounts? – ${d.name}`;
    return true;
  } catch (e) {
    state.api = null;
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    hideOrgParts();
    const w = connectErrorWords(e, HOST);
    $("#panelAccounts").hidden = true;
    $("main").prepend($("#error"));
    showError(w.message, w.raw);
    return false;
  }
}

/** `?accounts=id,id,id` fills all and runs. `?record=` (the record open in the tab) fills the first and waits for the second. */
function start() {
  const list = (params.get("accounts") || "").split(",").map((s) => s.trim()).filter(Boolean);
  const record = params.get("record") || "";
  if (list.length) {
    fill(list.slice(0, 3));
    if (list.length > 3) showError(`Only 3 accounts can be merged at once. The first 3 of ${list.length} were filled in.`);
    else run();
  } else if (record) {
    fill([record]);
    const { problem, focus } = recordStart(record);
    if (problem) showProblems({ 0: problem });
    inputs[focus].focus();
  } else if (DEMO) {
    fill(DEMO_SETS[0].ids);
    run();
  } else {
    updateButtons();
    inputs[0].focus();
  }
}

updateButtons();
connect().then((ok) => { if (ok) start(); }).catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS.mergecheck, version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
