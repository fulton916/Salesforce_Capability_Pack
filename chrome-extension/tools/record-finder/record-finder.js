// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, isSalesforceHost, useNewestVersion } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { errorWords, connectErrorWords, SessionLookupError } from "../../shared/permission-logic.js";
import { el, makeCombo } from "../../shared/combo.js";
import { showOrg as drawOrg, showDemoOrg } from "../../shared/org-line.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import {
  DATE_CHOICES, MAX_SHOWN, classifyError, createCollector, createdWords, defaultTicked, fieldsLine, filterObjects, planSearch, plural, recordUrl, resultWords,
} from "./record-finder-logic.js";
import { readObjects, readObjectInfo, runSearch } from "./record-finder-read.js";
import { DEMO_CASES, DEMO_TIPS, demoFetch } from "./record-finder-demo.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const LINK_HOST = !DEMO && HOST && isSalesforceHost(HOST) ? HOST : null;
const SLOW_MS = (DEMO && Number(params.get("slowms"))) || 10000; // when to say "still searching"

const $ = (sel) => document.querySelector(sel);

let manifestVersion = "";
try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }

// Kept in memory for this page only. `info` is the chosen object, `run` the newest search (only it may draw).
const state = { api: null, objects: [], info: null, wanted: "", ticked: new Set(), loadSeq: 0, run: null };

function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}

// ---------- the Search button ----------

function updateButton() {
  const searching = state.run?.status === "searching";
  let why = "";
  if (!state.objects.length) why = "";
  else if (!state.info) why = state.wanted ? "" : "Pick an object first.";
  else if (!state.info.fields.length) why = "Pick another object.";
  else if (!state.ticked.size) why = "Tick at least one field.";
  else if (!$("#text").value.trim()) why = "Type part of a value.";
  $("#search").disabled = searching || !state.info || !state.ticked.size || !$("#text").value.trim();
  $("#why").textContent = why;
  $("#stop").hidden = !searching;
}

// ---------- the object and its fields ----------

function fieldsNote(text, raw, warn) {
  const note = $("#fieldsNote");
  note.hidden = !text;
  note.className = warn ? "fields-note warn" : "fields-note";
  note.replaceChildren();
  if (!text) return;
  note.append(text);
  if (raw) note.append(el("details", {}, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}

function showFieldsLine() {
  $("#fieldLine").textContent = fieldsLine(state.info, state.ticked);
}

function drawFields() {
  const info = state.info;
  $("#fieldList").replaceChildren(...info.fields.map((f) => {
    const box = el("input", { type: "checkbox", value: f.name, onchange: () => {
      if (box.checked) state.ticked.add(f.name); else state.ticked.delete(f.name);
      clearAnswer();
      showFieldsLine();
    } });
    box.checked = state.ticked.has(f.name);
    return el("label", { class: "field-pick" }, box, el("span", {}, `${f.label}${f.formula ? " (formula)" : ""}`, el("span", { class: "api", text: f.name })));
  }));
  showFieldsLine();
}

function setTicked(names) {
  state.ticked = new Set(names);
  clearAnswer();
  drawFields();
}

function dropObject() {
  clearAnswer();
  state.info = null;
  state.wanted = "";
  state.loadSeq++;
  state.ticked = new Set();
  $("#fieldsBlock").hidden = true;
  $("#fieldList").replaceChildren();
  $("#fieldLine").textContent = "";
  $("#dateField").hidden = true;
  $("#date").value = "";
  fieldsNote("");
}

async function pickObject(object) {
  if (state.info?.name === object.name) return;
  dropObject();
  state.wanted = object.name;
  const mine = state.loadSeq;
  fieldsNote(`Reading the fields of ${object.label}…`);
  updateButton();
  let info;
  try {
    info = await readObjectInfo(state.api, object.name);
  } catch (e) {
    if (mine !== state.loadSeq) return;
    state.wanted = "";
    const w = errorWords(e, `The fields of ${object.label} could not be read, so it cannot be searched. Pick it again to retry.`);
    fieldsNote(w.message, w.raw, true);
    updateButton();
    return;
  }
  if (mine !== state.loadSeq) return;
  state.wanted = "";
  state.info = info;
  state.ticked = defaultTicked(info);
  $("#dateField").hidden = !info.canDate;
  if (!info.fields.length) {
    fieldsNote(`${info.label} has no text or phone fields that can be searched.`, "", true);
  } else {
    fieldsNote("");
    $("#fieldsBlock").hidden = false;
    $("#fieldFold").open = !state.ticked.size;
    drawFields();
  }
  updateButton();
}

const objectText = (o) => (state.objects.some((x) => x !== o && x.label === o.label) ? `${o.label} (${o.name})` : o.label);

const combo = makeCombo({
  input: $("#object"),
  list: $("#objectList"),
  search: (typed) => ({ rows: filterObjects(state.objects, typed), empty: "No object has that name." }),
  render: (o) => ({ main: o.label, small: o.name, mono: true }),
  text: objectText,
  onPick: (o) => {
    pickObject(o).catch((e) => showError("Something went wrong.", e?.message || String(e)));
    $("#text").focus();
  },
  onClear: () => { dropObject(); updateButton(); },
  onDirty: () => { if (combo.isDirty()) clearAnswer(); },
  onEnter: () => search(),
});

// ---------- the search ----------

/** Nothing of an earlier search may stay on the page once an input has changed. */
function clearAnswer() {
  if (state.run) {
    state.run.control.stop = true;
    clearTimeout(state.run.timer);
    state.run = null;
  }
  $("#results").hidden = true;
  $("#tableWrap").replaceChildren();
  updateButton();
}

function valueWords({ value, start, end }) {
  return el("span", { class: "value" }, value.slice(0, start), el("mark", { text: value.slice(start, end) }), value.slice(end));
}

function foundIn(matches) {
  if (!matches.length) return [el("p", { class: "found", text: "Salesforce matched this record; the page cannot show where." })];
  return matches.map((m) => {
    const twin = state.info.fields.some((f) => f.name !== m.field && f.label === m.label);
    return el("p", { class: "found" }, el("span", { class: "found-in", text: `${m.label}${twin ? ` (${m.field})` : ""}: ` }), valueWords(m));
  });
}

function resultTable(rows, info) {
  const named = info.nameField;
  return el("table", { class: "finder" },
    el("colgroup", {}, el("col", { class: "name" }), el("col", {}), info.hasCreated ? el("col", { class: "created" }) : null),
    el("thead", {}, el("tr", {},
      el("th", { scope: "col", text: named ? named.label : "Record Id" }),
      el("th", { scope: "col", text: "Found in" }),
      info.hasCreated ? el("th", { scope: "col", text: "Created" }) : null)),
    el("tbody", {}, rows.map((r) => {
      const href = LINK_HOST ? recordUrl(LINK_HOST, r.id) : null;
      const cls = named && r.record[named.name] ? "" : "id";
      return el("tr", {},
        el("th", { scope: "row" }, href ? el("a", { class: cls, href, target: "_blank", rel: "noopener noreferrer", text: r.title }) : el("span", { class: cls, text: r.title })),
        el("td", {}, foundIn(r.matches)),
        info.hasCreated ? el("td", { text: createdWords(r.record.CreatedDate) }) : null);
    })));
}

function drawRun(run) {
  if (state.run !== run) return;
  const size = run.collector.size;
  const searching = run.status === "searching";
  const words = resultWords(run.status, {
    size, label: run.info.label, text: run.plan.query.text, digits: run.plan.query.digits, fields: run.plan.fields.length,
    allFields: run.plan.fields.length === run.info.fields.length, canDate: run.info.canDate, date: run.date, progress: run.progress,
    hasPage: run.info.hasPage,
  });
  $("#results").hidden = false;
  $("#results").dataset.state = run.status !== "done" ? run.status : size > MAX_SHOWN ? "more" : size ? "done" : "none";
  if ($("#answer").textContent !== words.headline) $("#answer").textContent = words.headline;
  $("#answerNotes").replaceChildren(...words.notes.map((t) => el("p", { text: t })));

  const slow = searching && run.slow;
  $("#slow").hidden = !slow;
  $("#slow").textContent = slow ? `Still searching. Large objects can take up to 2 minutes. ${run.info.canDate && !run.date ? "To search less, press Stop, then choose “This year” under Created, or search this year only now." : "To search less, press Stop, then tick fewer fields or type a longer part of the value."}` : "";
  const thisYear = (slow || run.status === "timeout") && run.info.canDate && !run.date;
  $("#next").hidden = !thisYear;
  if (run.offered !== thisYear) { // drawn once: a button rebuilt under the mouse would lose the click
    run.offered = thisYear;
    $("#next").replaceChildren(...(thisYear ? [el("button", { type: "button", text: "Search records created this year", onclick: () => { $("#date").value = "year"; search(); } })] : []));
  }
  $("#techFold").hidden = !run.raw;
  $("#tech").textContent = run.raw || "";

  const rows = run.collector.rows(run.info.nameField?.name);
  const key = rows.map((r) => `${r.id}:${r.matches.length}`).join();
  $("#tableWrap").hidden = !rows.length;
  if (key !== run.drawn) {
    run.drawn = key;
    $("#tableWrap").replaceChildren(...(rows.length ? [resultTable(rows, run.info)] : []));
  }
  updateButton();
}

async function search() {
  const info = state.info;
  const typed = $("#text").value;
  if (!info || !typed.trim() || !state.ticked.size) return;
  clearAnswer();
  const date = info.canDate ? $("#date").value : "";
  const plan = planSearch({ info, typed, ticked: state.ticked, date, apiVersion: state.api.apiVersion });
  const run = { info, plan, date, collector: createCollector(plan), control: { stop: false }, status: "searching", progress: null, slow: false, raw: "", drawn: "", timer: 0 };
  state.run = run;
  run.timer = setTimeout(() => { run.slow = true; if (run.status === "searching") drawRun(run); }, SLOW_MS);
  drawRun(run);
  let out;
  try {
    out = await runSearch(state.api, plan, run.collector, { control: run.control, onPage: (p) => { run.progress = p; drawRun(run); } });
  } catch (error) {
    out = { status: "failed", error };
  }
  if (state.run !== run || run.control.stop) return;
  clearTimeout(run.timer);
  if (out.status === "complete") run.status = "done";
  else {
    const why = classifyError(out.error);
    run.status = why.kind;
    run.raw = why.raw;
  }
  drawRun(run);
}

function stop() {
  const run = state.run;
  if (!run || run.status !== "searching") return;
  run.control.stop = true; // nothing more is asked, and a late answer is dropped
  clearTimeout(run.timer);
  run.status = "stopped";
  drawRun(run);
  $("#search").focus(); // the Stop button is gone
}

$("#date").replaceChildren(...DATE_CHOICES.map((d) => el("option", { value: d.key, text: d.label })));
$("#date").value = "";
$("#search").addEventListener("click", () => search());
$("#text").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); search(); } });
$("#stop").addEventListener("click", stop);
$("#text").addEventListener("input", clearAnswer);
$("#date").addEventListener("change", clearAnswer);
$("#tickAll").addEventListener("click", () => { if (state.info) setTicked(state.info.fields.map((f) => f.name)); });
$("#tickDefault").addEventListener("click", () => { if (state.info) setTicked(defaultTicked(state.info)); });

// ---------- connecting ----------

function hideOrgParts() {
  document.querySelectorAll(".org-only").forEach((n) => (n.hidden = true));
}

async function connect() {
  if (DEMO) {
    const chosen = params.get("case") || "";
    const wait = Number(params.get("wait")) || undefined;
    state.api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", fetchImpl: demoFetch(chosen, { wait }) });
    showDemoOrg($("#org"));
    $("#demoHints").hidden = false;
    $("#demoHintTitle").textContent = `Things to try in this demo (${DEMO_TIPS.length + DEMO_CASES.length})`;
    $("#demoHintList").replaceChildren(
      ...DEMO_TIPS.map((t) => el("li", { text: t })),
      ...DEMO_CASES.map((c) => el("li", {}, c.id === chosen ? el("strong", { text: `${c.text} (shown)` }) : el("a", { href: `?demo=1${c.id ? `&case=${c.id}` : ""}`, text: c.text }))));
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
    document.title = `Record Finder – ${d.name}`;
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
    state.objects = await readObjects(state.api);
  } catch (e) {
    const w = errorWords(e, "The list of objects could not be read, so nothing can be searched. Reload the page to try again.");
    showError(w.message, w.raw);
    $("#object").placeholder = "Objects could not be read";
    return;
  }
  $("#object").disabled = false;
  $("#object").placeholder = "Account, Contact, Case…";
  $("#objectCount").textContent = `${state.objects.length.toLocaleString("en-US")} ${plural(state.objects.length, "object", "objects")}`;
  updateButton();
  combo.focusQuietly();
}

connect().then((ok) => { if (ok) return load(); }).catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS.recordfinder, version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
