// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, isSalesforceHost, useNewestVersion } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { el } from "../../shared/combo.js";
import { createPermissionPicker } from "../../shared/permission-picker.js";
import { copyWithFallback, errorWords, SessionLookupError, connectErrorWords, setupUrl as sharedSetupUrl } from "../../shared/permission-logic.js";
import {
  analyzeOrg, summarize, filterPeople, profileChoices, sourceRows, howWords, personTags, csvText, csvName, apartItemWords, placeCaveat, CSV_NOTE, csvNotCompleteNote, copyText, whenStamp, factsFromOrgModel, QUICK_PICKS,
} from "./who-has-logic.js";
import { readOrgGrants } from "./who-has-read.js";
import { createVirtualList } from "./who-has-list.js";
import { showOrg, showDemoOrg } from "../../shared/org-line.js";
import { setDisabledReason } from "../../shared/button-reason.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
// The host the "Open in Setup" links go to: only a Salesforce host from ?host= (setupUrl checks it again). No links in demo mode.
const LINK_HOST = !DEMO && HOST && isSalesforceHost(HOST) ? HOST : null;
const ROW_HEIGHT = 84; // only a first guess for rows not yet drawn; drawn rows are measured
const CAVEAT_LINES = 2; // a row shows this many caveats; the copied text and the CSV have all of them
const HOW_LINES = 3; // a row shows this many places; "and N more" says the rest, and the CSV has all of them

const $ = (sel, root = document) => root.querySelector(sel);
const fmt = (n) => Number(n).toLocaleString("en-US");

let manifestVersion = "";
try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }

// Kept in memory for this page only.
const state = {
  api: null,
  model: null, // demo mode: the made-up org
  orgName: "",
  facts: null, // what was read for the shown answer (every level), so a new level needs no new read
  specBase: null, // the permission the facts belong to (without the level)
  result: null, // analyzeOrg of the facts at the chosen level
  shown: [], // the people the list shows (filters applied)
  busy: false,
  stop: false,
  run: 0,
};

function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}
const setProgress = (t) => { $("#progress").textContent = t || ""; };

// ---------- the permission boxes (shared with "Where does a user get this permission?") ----------

const picker = createPermissionPicker({
  $, demo: DEMO, model: () => state.model, api: () => state.api,
  onChange: () => { clearResult(); updateFind(); },
  onDirty: () => syncView(),
  onEnter: () => run(),
  onLevel: () => { if (state.facts && state.specBase) analyzeNow(); }, // same facts, a different level: no new read
  onError: (message, raw) => showError(message, raw),
  afterUseSystem: () => run(), // a quick pick or the note's button: look it up at once
});
const specNow = () => picker.specNow();

function updateFind() {
  const find = $("#find");
  const reason = !specNow() ? "Choose a permission first." : picker.isDirty() ? "Choose from the list, not typed text." : "";
  setDisabledReason(find, reason);
  if (!reason && state.busy) find.disabled = true;
  markQuick();
}

/** The quick button that matches the chosen system permission shows as selected; a typed-over or other choice clears it. */
function markQuick() {
  const chosen = picker.state.kind === "system" && !picker.combos.system.isDirty() ? picker.state.system?.api : null;
  for (const b of document.querySelectorAll("#quick button")) b.setAttribute("aria-pressed", String(!!chosen && b.dataset.api === chosen));
}

/** Show the answer only while the boxes match it; Find waits too. Nothing is read again: the facts stay. */
function syncView() {
  $("#results").hidden = !state.result || picker.isDirty();
  $("#objectNote").hidden = !picker.noteVisible();
  updateFind();
}

// ---------- reading ----------

function clearResult() {
  state.run++; // a read still going is told to stop and its answer is dropped
  state.busy = false;
  state.facts = null;
  state.specBase = null;
  state.result = null;
  setProgress("");
  $("#stop").hidden = true;
  $("#results").hidden = true;
}

async function run() {
  if ($("#find").disabled) return;
  const spec = specNow();
  const token = ++state.run;
  state.busy = true;
  state.stop = false;
  updateFind();
  showError("");
  $("#results").hidden = true;
  $("#stop").hidden = false;
  try {
    setProgress("Reading…");
    const progress = (t) => { if (token === state.run) setProgress(t); };
    const facts = DEMO ? factsFromOrgModel(state.model, spec) : await readOrgGrants(state.api, spec, { progress, shouldStop: () => state.stop || token !== state.run });
    if (token !== state.run) return; // another permission was picked meanwhile
    state.facts = facts;
    state.specBase = spec;
    resetFilters();
    analyzeNow();
  } catch (e) {
    if (token !== state.run) return;
    const w = errorWords(e, "Could not read who has this permission. If you have been away a while, reload the Salesforce tab and try again.");
    showError(w.message, w.raw);
  } finally {
    if (token === state.run) { state.busy = false; setProgress(""); $("#stop").hidden = true; updateFind(); }
  }
}

$("#find").addEventListener("click", run);
$("#stop").addEventListener("click", () => { state.stop = true; setProgress("Stopping…"); });

// ---------- the answer ----------

const filters = () => ({
  includeInactive: $("#includeInactive").checked, text: $("#filterText").value, profile: $("#filterProfile").value, source: $("#filterSource").value, outside: $("#filterOutside").checked,
});
function resetFilters() {
  $("#filterText").value = "";
  $("#filterOutside").checked = false;
}

/** A link to Setup for one named thing: null (no link at all) unless the host and the Id look right. Opens in a new tab. */
function setupLink(s) {
  const href = LINK_HOST && s && !s.unnamed ? sharedSetupUrl(LINK_HOST, s.kind, s.id, { groupId: s.groupId }) : null;
  const words = { profile: "profile", set: "permission set", group: "permission set group" }[s?.kind] || "";
  return href ? el("a", { class: "setup-link", href, target: "_blank", rel: "noopener noreferrer", "aria-label": `Open in Setup: ${words} ${s.label}`, text: "Open in Setup" }) : null;
}

function analyzeNow() {
  const spec = { ...state.specBase, level: picker.state.kind === "system" ? undefined : picker.state.level };
  state.result = analyzeOrg(state.facts, spec);
  renderAll();
}

function renderAll() {
  const r = state.result;
  $("#results").hidden = picker.isDirty();
  $("#copied").textContent = "";
  $("#copyFallback").hidden = true;
  renderSummary();
  renderChoices();
  renderPeople();
  renderSources();
  renderApart();
  $("#notesTitle").textContent = `Notes (${r.notes.length})`;
  $("#notes").replaceChildren(...r.notes.map((n) => el("li", { text: n })));
  const raws = r.problems.map((p) => p.raw).filter(Boolean);
  $("#techPanel").hidden = !raws.length;
  $("#tech").textContent = raws.join("\n");
}

function renderSummary() {
  const sum = summarize(state.result, { includeInactive: $("#includeInactive").checked });
  const h = $("#headline");
  h.textContent = sum.headline;
  h.className = `headline ${sum.answer}`;
  const d = $("#detail");
  d.hidden = !sum.detail;
  d.textContent = sum.detail;
  const reasons = $("#reasons");
  reasons.hidden = !sum.reasons.length;
  reasons.replaceChildren(...sum.reasons.map((t) => el("li", { text: t })));
  const caveats = $("#caveats");
  caveats.hidden = !sum.caveats.length;
  caveats.replaceChildren(...sum.caveats.map((t) => el("li", { text: t })));
  const warn = $("#csvWarn");
  warn.hidden = !sum.uncertain;
  warn.textContent = sum.uncertain ? csvNotCompleteNote(state.result) : "";
}

/** The profile and source choices of the filters (the chosen one stays when it is still there). */
function renderChoices() {
  const r = state.result;
  const inc = $("#includeInactive").checked;
  const keep = (sel, values) => { const v = sel.value; sel.replaceChildren(...values); sel.value = [...sel.options].some((o) => o.value === v) ? v : ""; };
  keep($("#filterProfile"), [el("option", { value: "", text: "Any profile" }), ...profileChoices(r, { includeInactive: inc }).map((p) => el("option", { value: p.name, text: `${p.name || "(no profile)"} (${fmt(p.n)})` }))]);
  keep($("#filterSource"), [el("option", { value: "", text: "Any place" }), ...sourceRows(r, { includeInactive: inc }).map((s) => el("option", { value: s.key, text: `${s.kindWord}: ${s.label} (${fmt(s.count)})` }))]);
}

$("#csvNote").textContent = CSV_NOTE;
const list = createVirtualList({
  container: $("#peopleList"), rowHeight: ROW_HEIGHT, label: "People",
  renderRow: (p) => {
    const lines = p.sources.slice(0, HOW_LINES).map((s) => el("p", { class: "how", text: howWords(s) }));
    const rest = p.sources.length - HOW_LINES;
    return el("div", { class: "prow", title: p.sources.length > HOW_LINES ? p.sources.map((s) => howWords(s)).join("\n") : null },
      el("div", { class: "who" },
        el("span", { class: "nm", text: p.name }),
        ...personTags(p).map((t) => el("span", { class: "tag-inactive tag-person", text: t })),
        el("span", { class: "sub", text: [p.username, p.profile].filter(Boolean).join(" · ") })),
      lines,
      ...(p.caveats || []).slice(0, CAVEAT_LINES).map((k) => el("p", { class: "caveat", text: k.text })),
      p.caveats && p.caveats.length > CAVEAT_LINES ? el("p", { class: "caveat", text: `and ${p.caveats.length - CAVEAT_LINES} more ${p.caveats.length - CAVEAT_LINES === 1 ? "caveat" : "caveats"} (see the copied text)` }) : null,
      rest > 0 ? el("p", { class: "more", text: `and ${rest} more ${rest === 1 ? "place" : "places"}` }) : null);
  },
});

function renderPeople() {
  state.shown = filterPeople(state.result, filters());
  const total = filterPeople(state.result, { includeInactive: $("#includeInactive").checked }).length;
  $("#shownCount").textContent = state.shown.length === total ? `${fmt(total)} ${total === 1 ? "person" : "people"}.` : `Showing ${fmt(state.shown.length)} of ${fmt(total)} people.`;
  list.setItems(state.shown);
}

function renderSources() {
  const rows = sourceRows(state.result, { includeInactive: $("#includeInactive").checked });
  $("#sourceList").className = "src";
  $("#sourceList").replaceChildren(...rows.map((s) => {
    const link = setupLink(s);
    const note = s.how === "covers"
      ? `It does not list this permission itself, but includes ${s.reasons.map((x) => `"${x}"`).join(" and ")}.`
      : s.kind === "group" ? (s.via.length ? `Given by the permission ${s.via.length === 1 ? "set" : "sets"} inside it: ${s.via.map((v) => `"${v.label}"`).join(", ")}.` : "The group gives it; which permission set inside could not be told.") : "";
    return el("li", {},
      el("span", { class: "title", text: `${s.kindWord}: ${s.label}` }),
      s.apiName ? el("span", { class: "api", text: s.apiName }) : null,
      el("span", { class: "count", text: `${fmt(s.count)} ${s.count === 1 ? "user" : "users"}${s.nonPeople ? ` (${fmt(s.nonPeople)} not ${s.nonPeople === 1 ? "a person" : "people"})` : ""}` }),
      note ? el("p", { class: "note", text: note }) : null,
      placeCaveat(s) ? el("p", { class: "caveat", text: `Caveat: ${placeCaveat(s)}.` }) : null,
      link ? el("span", {}, link) : null);
  }));
  if (!rows.length) $("#sourceList").replaceChildren(el("li", {}, el("span", { class: "count", text: "No profile, permission set or group was found that gives it to anyone." })));
}

function renderApart() {
  const inc = $("#includeInactive").checked;
  $("#apart").replaceChildren(...state.result.apart.map((a) => el("section", { class: `panel apart-panel ${a.key}` },
    el("h2", { text: a.title }),
    el("p", { class: "hint", text: a.hint }),
    el("ul", { class: "src" }, a.items.map((s) => {
      const link = setupLink(s);
      return el("li", {},
        el("span", { class: "title", text: `${s.kindWord}: ${s.label}` }),
        s.apiName ? el("span", { class: "api", text: s.apiName }) : null,
        el("span", { class: "count", text: `${apartItemWords(s, inc)}${s.names.length ? `, for example ${s.names.slice(0, 3).join(", ")}` : ""}` }),
        s.text ? el("p", { class: "note", text: s.text }) : null,
        s.recalc ? el("p", { class: "caveat", text: `Caveat: this group is being recalculated (status ${s.recalc}), so it may wrongly leave people out.` }) : null,
        link ? el("span", {}, link) : null);
    })))));
}

// ---------- filters, tabs, copy and download ----------

for (const id of ["#filterText", "#filterProfile", "#filterSource", "#filterOutside"]) {
  $(id).addEventListener(id === "#filterText" ? "input" : "change", () => { if (state.result) renderPeople(); });
}
$("#includeInactive").addEventListener("change", () => { if (state.result) { renderSummary(); renderChoices(); renderPeople(); renderSources(); renderApart(); } });

function showView(which) {
  const people = which === "people";
  $("#viewPeople").hidden = !people;
  $("#viewSources").hidden = people;
  $("#tabPeople").setAttribute("aria-selected", String(people));
  $("#tabSources").setAttribute("aria-selected", String(!people));
  if (people) list.redraw();
}
$("#tabPeople").addEventListener("click", () => showView("people"));
$("#tabSources").addEventListener("click", () => showView("sources"));

$("#copy").addEventListener("click", async () => {
  if (!state.result || picker.isDirty()) return;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const text = copyText(state.result, { orgName: state.orgName, when: whenStamp(new Date(), tz), timeZone: tz, includeInactive: $("#includeInactive").checked });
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
  if (!state.result || picker.isDirty()) return;
  const blob = new Blob([csvText(state.shown, { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone })], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: csvName(state.result.spec, { complete: !state.result.uncertain }) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $("#copied").textContent = `Downloaded ${fmt(state.shown.length)} ${state.shown.length === 1 ? "person" : "people"} (the filters apply)${state.result.uncertain ? "; the file is not complete" : ""}.`;
});

// ---------- connecting ----------

function showOrgLine(o, host, dev) {
  showOrg($("#org"), { org: o, host, dev });
  state.orgName = o.name || host || "";
  document.title = `Who has this permission? – ${o.name || host}`;
}

/** Hide everything that needs an org (the search boxes, Find). The plain error stays in view. */
function hideOrgParts() {
  document.querySelectorAll(".org-only").forEach((n) => (n.hidden = true));
}

/** The quick-pick buttons: only permissions this org has, with the org's own label. */
async function showQuickPicks() {
  let items = [];
  try { items = await picker.lists.system(); } catch { /* no buttons: the search box still works */ }
  const found = QUICK_PICKS.map((q) => items.find((i) => i.api === q.api)).filter(Boolean);
  $("#quickRow").hidden = !found.length;
  $("#quick").replaceChildren(...found.map((i) => el("button", { type: "button", text: i.label, "aria-pressed": "false", "data-api": i.api, onclick: () => picker.useSystem(i) })));
  markQuick();
}

/** Connect to the org. Returns true when the boxes can be used. */
async function connect() {
  if (DEMO) {
    state.model = await (await fetch("../../samples/who_has_demo.json")).json();
    state.orgName = state.model.org?.name || "Demo org";
    showDemoOrg($("#org"));
    $("#demoHints").hidden = false;
    $("#demoTrySummary").textContent = `Things to try in this demo (${state.model.hints.length})`;
    $("#demoHintList").replaceChildren(...state.model.hints.map((h) => el("li", { text: h })));
    await showQuickPicks();
    return true;
  }
  try {
    let session;
    if (DEV) {
      session = { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf` };
    } else if (HOST && typeof chrome !== "undefined" && chrome.cookies) {
      $("#org").textContent = `Connecting to ${HOST}…`;
      try { session = await findSession(HOST, chrome.cookies); } catch (e) { throw new SessionLookupError(e?.message || ""); } // its messages are plain words
    } else {
      $("#org").textContent = "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab.";
      hideOrgParts();
      return false;
    }
    state.api = new SfApi(session);
    await useNewestVersion(state.api); // this page asks for the org's newest API version (the shared default stays 67.0)
    const org = await readOrg(state.api, DEV ? "local dev server" : session.apiHost);
    showOrgLine(org, DEV ? "" : session.apiHost, DEV);
    showQuickPicks();
    return true;
  } catch (e) {
    state.api = null; // nothing may use a connection that did not come up
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    hideOrgParts();
    const w = connectErrorWords(e, HOST);
    $("#panelPermission").hidden = true;
    $("main").prepend($("#error"));
    showError(w.message, w.raw);
    return false;
  }
}

picker.showKind();
updateFind(); // the disabled button says why from the start
connect().then((ok) => { if (ok) picker.combos.system.focusQuietly(); }).catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", {
    href: issueUrl({ kind, tool: FEEDBACK_TOOLS.has, version }), target: "_blank", rel: "noopener noreferrer", text,
  });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
