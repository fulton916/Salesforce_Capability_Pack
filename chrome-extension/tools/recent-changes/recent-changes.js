// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { searchUsers } from "../../shared/users-read.js";
import { matchUsers, pastedUserId } from "../../shared/users-logic.js";
import { readChanges, plainProblem } from "./recent-changes-read.js";
import {
  PERIODS, DEFAULT_PERIOD, LIMITS, UNKNOWN_WHO_TEXT, periodBounds, timeZoneName, formatLocal, filterComponents, parseWords, groupComponents, typeCounts,
  coverage, coverageLine, statusLine, emptyText, whyNotTickable, tickable, key, packageXml, packageFileName, tickedComponents, setTicks, allTicked,
  csvText, csvFileName, ticketText, notCovered, tickSummary,
} from "./recent-changes-logic.js";
import { demoRead, DEMO_USERS, DEMO_ORG } from "./recent-changes-demo.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const TZ = timeZoneName();
const PAGE_ROWS = 100;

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

// Kept in memory for this page only. Nothing is stored.
const state = {
  api: null, orgName: "", reading: false, control: null,
  result: null, // { components, kinds, apiVersion, ... } of the last search
  asked: null, // what that search was for: { periodDetail, person }
  person: null, // the person picked in the box: { id, name, username, email }
  ticked: new Set(), // keys of the ticked components
  filter: { type: "", words: [], showInstalled: false },
  shownRows: [], // what the lists show now (after the filters)
  drawn: new Map(), // group id -> rows drawn
  views: [], // the drawn groups: { group, box, cbs }
};

function showError(msg, raw, boxSel = "#error") {
  const box = $(boxSel);
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}

const NOT_CONNECTED = "Not connected to a Salesforce org. Open this page from a Salesforce tab to look up people.";
const nf = (n) => Number(n).toLocaleString("en-US");

// ---------- the period ----------

function setupPeriod() {
  $("#period").replaceChildren(...PERIODS.map((p) => el("option", { value: p.value, text: p.label, selected: p.value === DEFAULT_PERIOD })));
  $("#period").disabled = false;
  const today = new Date();
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  $("#dateTo").value = iso(today);
  const wk = new Date(today.getTime() - 6 * 86400000);
  $("#dateFrom").value = iso(wk);
  const sync = () => {
    const dates = $("#period").value === "dates";
    $("#datesBox").hidden = !dates;
    $("#datesBox2").hidden = !dates;
  };
  $("#period").addEventListener("change", sync);
  sync();
  $("#periodNote").textContent = `Times are shown and chosen in your time zone: ${TZ}.`;
}

const periodNow = () => periodBounds($("#period").value, new Date(), { from: $("#dateFrom").value, to: $("#dateTo").value }, TZ);

// ---------- the search ----------

function setBusy(on) {
  state.reading = on;
  $("#stop").hidden = !on;
  $("#stop").disabled = false;
  $("#read").disabled = on || (!state.api && !DEMO);
}

/** Forget the last search: its lists, ticks, problem box and any copy messages, so nothing old stays under a new message. */
function clearResults() {
  state.result = null;
  state.asked = null;
  state.ticked = new Set();
  state.shownRows = [];
  state.drawn = new Map();
  state.views = [];
  $("#results").hidden = true;
  $("#problemBox").hidden = true;
  $("#problemList").replaceChildren();
  $("#groups").replaceChildren();
  clearCopyMessages();
}

function clearCopyMessages() {
  $("#copyFallback").hidden = true;
  $("#copyText").value = "";
  $("#copied").textContent = "";
}

async function runSearch() {
  if (state.reading || (!state.api && !DEMO)) return;
  const bounds = periodNow();
  if (!bounds.ok) { clearResults(); $("#progress").textContent = ""; showError(bounds.error); return; }
  showError("");
  clearCopyMessages();
  const control = { cancel: false };
  state.control = control;
  setBusy(true);
  $("#progress").textContent = "Reading...";
  const person = state.person;
  try {
    let result;
    if (DEMO) {
      await new Promise((r) => setTimeout(r, 500));
      result = demoRead(new Date(), { fromMs: bounds.fromMs, toMs: bounds.toMs, personName: person?.name || "" });
    } else {
      result = await readChanges(state.api, {
        fromMs: bounds.fromMs, toMs: bounds.toMs, userId: person?.id || "", control,
        onProgress: (p) => { $("#progress").textContent = `Read ${p.done} of ${p.total} kinds of component (${p.label})...`; },
      });
    }
    if (state.control !== control) return;
    state.result = result;
    state.asked = { periodDetail: bounds.detail, person: person ? { ...person } : null };
    state.ticked = new Set();
    state.drawn = new Map();
    state.filter = { type: "", words: parseWords($("#textFilter").value), showInstalled: $("#showInstalled").checked };
    $("#progress").textContent = result.cancelled ? "Stopped. What was read before you pressed Stop is listed below." : "";
    $("#periodNote").textContent = `${bounds.detail}${person ? `. Changed last by ${person.name || person.id}.` : "."}`;
    $("#results").hidden = false;
    render();
  } catch (e) {
    const p = plainProblem(e);
    showError(p.message, p.raw);
    $("#progress").textContent = "";
  } finally {
    if (state.control === control) setBusy(false);
  }
}

// ---------- drawing ----------

function visibleAndCounts() {
  const all = state.result.components;
  const base = filterComponents(all, { words: state.filter.words, showInstalled: state.filter.showInstalled });
  const shown = state.filter.type ? base.filter((c) => c.type === state.filter.type) : base;
  return { all, base, shown };
}

function render() {
  if (!state.result) return;
  const { all, base, shown } = visibleAndCounts();
  state.shownRows = shown;
  const cov = coverage(state.result.kinds);
  const installedHidden = state.filter.showInstalled ? 0 : all.filter((c) => c.installed).length;

  // problems first: a kind that was not read, a note, an unreadable version list
  const notes = state.result.kinds.filter((k) => k.note).map((k) => `${k.label}: ${k.note}`);
  const problems = cov.problems.map((p) => ({ text: `${p.label}: ${p.text}`, raw: state.result.kinds.find((k) => k.id === p.id)?.raw || "" }));
  if (state.result.versionListFailed) notes.push(`This page could not ask Salesforce which API versions it offers, so it read at version ${state.result.apiVersion}. Components of objects newer than that may be missing, and the package.xml names that version. Reload the page and search again.`);
  if (state.result.cancelled) problems.push({ text: "The search was stopped, so some kinds were not read or were read in part.", raw: "" });
  $("#problemBox").hidden = !problems.length && !notes.length;
  $("#problemLine").textContent = problems.length ? coverageLine(cov) : "Read, with these notes:";
  $("#problemList").replaceChildren(
    ...problems.map((p) => el("li", {}, p.text, p.raw ? el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: p.raw })) : false)),
    ...notes.map((n) => el("li", { text: n })),
  );
  $("#coverageLine").textContent = cov.complete ? coverageLine(cov) : "";
  $("#canLine").textContent = tickSummary(shown).text;

  // the kind filter, counted without the kind choice itself
  const counts = typeCounts(base);
  const kindsWith = state.result.kinds.filter((k) => counts.get(k.id));
  const sel = $("#typeFilter");
  sel.replaceChildren(el("option", { value: "", text: `All kinds (${nf(base.length)})` }), ...kindsWith.map((k) => el("option", { value: k.id, text: `${k.label} (${nf(counts.get(k.id))})` })));
  if (state.filter.type && !counts.get(state.filter.type)) state.filter.type = "";
  sel.value = state.filter.type;

  const lab = installedHidden ? ` (${nf(installedHidden)} left out)` : all.some((c) => c.installed) ? ` (${nf(all.filter((c) => c.installed).length)})` : "";
  $("#installedText").textContent = `Show components from installed packages${lab}`;
  $("#status").textContent = statusLine({ shown: shown.length, found: base.length, installedHidden, cov, ticked: state.ticked.size });

  const filtered = state.filter.words.length > 0 || !!state.filter.type;
  $("#empty").hidden = shown.length > 0;
  $("#empty").textContent = shown.length ? "" : emptyText({ cov, person: !!state.asked?.person, filtered, installedHidden });

  drawGroups(shown);

  $("#notCoveredList").replaceChildren(...notCovered().map((n) => el("li", {}, el("b", { text: n.label }), `: ${n.why}`)));
  for (const id of ["csv", "copyList"]) $(`#${id}`).disabled = false;
  $("#tickShown").disabled = !shown.some(tickable);
  updateTicks(); // sets Copy and Download package.xml: off until something is ticked
}

function drawGroups(rows) {
  const groups = groupComponents(rows, { person: !!state.asked?.person });
  const host = $("#groups");
  state.views = [];
  host.replaceChildren(...groups.map((g) => drawGroup(g, groups.length === 1 || (!g.apart && (rows.length <= 300 || g.unknownWho || groups.indexOf(g) < 3)))));
}

function drawGroup(g, open) {
  const cbAll = el("input", { type: "checkbox", "aria-label": `Tick every component under ${g.label} that can be ticked` });
  const anyTickable = g.rows.some(tickable);
  cbAll.disabled = !anyTickable;
  cbAll.addEventListener("click", (e) => e.stopPropagation());
  cbAll.addEventListener("change", () => { state.ticked = setTicks(state.ticked, g.rows, cbAll.checked); syncRowBoxes(); updateTicks(); });
  const tickWord = el("label", { class: "gtick", onclick: (e) => e.stopPropagation() }, cbAll, ` Tick all ${nf(g.rows.filter(tickable).length)}`);
  const body = el("div");
  const rowsBox = el("tbody");
  const more = el("p", { class: "more" });
  const moreBtn = el("button", { type: "button", text: "" });
  more.append(moreBtn);
  const view = { group: g, cbAll, rowsBox, boxes: new Map() };
  const drawMore = () => {
    const have = state.drawn.get(g.id) || 0;
    const to = Math.min(g.rows.length, have + PAGE_ROWS);
    for (let i = have; i < to; i++) rowsBox.append(drawRow(g.rows[i], view));
    state.drawn.set(g.id, to);
    more.hidden = to >= g.rows.length;
    moreBtn.textContent = `Show ${Math.min(PAGE_ROWS, g.rows.length - to)} more (${nf(to)} of ${nf(g.rows.length)} shown)`;
  };
  moreBtn.addEventListener("click", () => { drawMore(); syncRowBoxes(); });
  state.drawn.set(g.id, 0);
  const target = Math.min(PAGE_ROWS, g.rows.length);
  while ((state.drawn.get(g.id) || 0) < target) drawMore();
  const table = el("table", { class: "comps" },
    el("thead", {}, el("tr", {}, el("th", { text: "Tick", scope: "col" }), el("th", { text: "Component", scope: "col" }), el("th", { text: "Object", scope: "col" }), el("th", { text: "Changed last by", scope: "col" }), el("th", { text: `Changed (${TZ})`, scope: "col" }))),
    rowsBox);
  if (g.unknownWho) body.append(el("p", { class: "gnote", text: UNKNOWN_WHO_TEXT }));
  if (g.note) {
    // a command inside the note is shown as a code element built with el() (no backquotes)
    const at = g.noteCommand ? g.note.indexOf(g.noteCommand) : -1;
    if (at < 0) body.append(el("p", { class: "gnote", text: g.note }));
    else body.append(el("p", { class: "gnote" }, g.note.slice(0, at), el("code", { text: g.noteCommand }), g.note.slice(at + g.noteCommand.length)));
  }
  body.append(el("div", { class: "tablewrap" }, table), more);
  state.views.push(view);
  return el("details", { class: `group${g.unknownWho ? " unknown" : ""}`, open: open ? true : false },
    el("summary", {}, el("span", { class: "gname", text: g.label }), el("span", { class: "gcount", text: `${nf(g.rows.length)} ${g.rows.length === 1 ? "component" : "components"}` }), tickWord),
    body);
}

function drawRow(c, view) {
  const why = whyNotTickable(c);
  const cb = el("input", { type: "checkbox", "aria-label": `Tick ${c.label}`, disabled: why ? true : false });
  if (!why) cb.addEventListener("change", () => { state.ticked = setTicks(state.ticked, [c], cb.checked); updateTicks(); });
  view.boxes.set(key(c), cb);
  const who = c.whoKnown ? c.who || "Not recorded" : "Not recorded by Salesforce";
  const first = el("td", { "data-label": "Component" },
    el("strong", { text: c.label }),
    c.installed ? el("span", { class: "tagpkg", text: "Installed package" }) : null,
    c.versions > 1 ? el("span", { class: "tagpkg", text: `${c.versions} versions changed` }) : null,
    c.name && c.name !== c.label ? el("span", { class: "api", text: c.name }) : null,
    c.member ? el("span", { class: "member", text: `package.xml: ${c.meta}: ${c.member}` }) : null,
    why ? el("span", { class: "why", text: `Cannot be ticked: ${why}` }) : null,
    !why && c.warn ? el("span", { class: "why warn", text: c.warn }) : null);
  return el("tr", { class: why ? "cannot" : "" },
    el("td", { "data-label": "Tick" }, cb), first,
    el("td", { "data-label": "Object", text: c.object }),
    el("td", { "data-label": "Changed last by", text: who }),
    el("td", { class: "when", "data-label": "Changed", text: formatLocal(c.ms, TZ) }));
}

/** Tick boxes follow the ticked set (after "Tick all", "Untick everything", or drawing more rows). */
function syncRowBoxes() {
  for (const v of state.views) for (const [k, cb] of v.boxes) cb.checked = state.ticked.has(k);
}

/** Everything that depends on the ticks: group boxes, the count, the package.xml text and the buttons. */
function updateTicks() {
  for (const v of state.views) {
    v.cbAll.checked = allTicked(v.group.rows, state.ticked);
    for (const [k, cb] of v.boxes) cb.checked = state.ticked.has(k);
  }
  const ticked = state.result ? tickedComponents(state.result.components, state.ticked) : [];
  const shownKeys = new Set(state.shownRows.map(key));
  const hidden = ticked.filter((c) => !shownKeys.has(key(c))).length;
  const xml = packageXml(ticked, state.result?.apiVersion || "");
  $("#tickLine").textContent = ticked.length
    ? `${nf(ticked.length)} ticked${hidden ? ` (${nf(hidden)} of them hidden by the filters; they are still in the package.xml)` : ""}. The package.xml has ${nf(xml.members)} ${xml.members === 1 ? "name" : "names"} of ${nf(xml.types)} ${xml.types === 1 ? "kind" : "kinds"}, for API version ${state.result.apiVersion}.`
    : "Nothing ticked yet. Tick components to put them in a package.xml.";
  $("#xmlSummary").textContent = ticked.length ? `The package.xml (${nf(xml.members)} ${xml.members === 1 ? "name" : "names"})` : "The package.xml (nothing ticked yet)";
  $("#xmlText").value = ticked.length ? xml.text : "";
  $("#copyXml").disabled = !ticked.length;
  $("#downloadXml").disabled = !ticked.length;
  $("#untickAll").disabled = !ticked.length;
  if (state.result) {
    const { all, base } = visibleAndCounts();
    $("#status").textContent = statusLine({ shown: state.shownRows.length, found: base.length, installedHidden: state.filter.showInstalled ? 0 : all.filter((c) => c.installed).length, cov: coverage(state.result.kinds), ticked: ticked.length });
  }
}

// ---------- copy and download ----------

async function copyText(text, okMessage) {
  let copied = false;
  try { await navigator.clipboard.writeText(text); copied = true; } catch { copied = false; }
  $("#copyFallback").hidden = copied;
  if (copied) { $("#copied").textContent = okMessage; setTimeout(() => { $("#copied").textContent = ""; }, 2500); }
  else { $("#copyText").value = text; $("#copyText").select(); $("#copied").textContent = ""; }
}

function download(name, text, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const tickedNow = () => tickedComponents(state.result.components, state.ticked);

$("#copyXml").addEventListener("click", () => copyText(packageXml(tickedNow(), state.result.apiVersion).text, "package.xml copied"));
$("#downloadXml").addEventListener("click", () => download(packageFileName(), packageXml(tickedNow(), state.result.apiVersion).text, "application/xml"));
$("#csv").addEventListener("click", () => download(csvFileName(), csvText(state.shownRows, { tz: TZ, person: !!state.asked?.person }), "text/csv;charset=utf-8"));
$("#copyList").addEventListener("click", () => copyText(ticketText({ components: state.shownRows, periodDetail: state.asked.periodDetail, personName: state.asked.person?.name || "", cov: coverage(state.result.kinds), tz: TZ, orgName: state.orgName }), "List copied"));
$("#tickShown").addEventListener("click", () => { state.ticked = setTicks(state.ticked, state.shownRows, true); updateTicks(); });
$("#untickAll").addEventListener("click", () => { state.ticked = new Set(); updateTicks(); });

// ---------- filters ----------

$("#typeFilter").addEventListener("change", () => { state.filter.type = $("#typeFilter").value; state.drawn = new Map(); render(); });
let wordTimer = null;
$("#textFilter").addEventListener("input", () => {
  clearTimeout(wordTimer);
  wordTimer = setTimeout(() => { state.filter.words = parseWords($("#textFilter").value); state.drawn = new Map(); if (state.result) render(); }, 150);
});
$("#showInstalled").addEventListener("change", () => { state.filter.showInstalled = $("#showInstalled").checked; state.drawn = new Map(); if (state.result) render(); });
$("#read").addEventListener("click", runSearch);
$("#stop").addEventListener("click", () => { if (state.control) state.control.cancel = true; $("#stop").disabled = true; $("#progress").textContent = "Stopping..."; });

// ---------- the person picker ----------

{
  const input = $("#personInput");
  const list = $("#personList");
  let seq = 0;
  let timer = null;
  let items = [];
  let active = -1;
  const words = (p) => p.name || p.username || p.email || p.id;
  const message = (m) => { items = []; active = -1; list.replaceChildren(el("li", { class: "none", text: m })); list.hidden = false; input.setAttribute("aria-expanded", "true"); };
  const close = () => { clearTimeout(timer); seq++; list.hidden = true; input.setAttribute("aria-expanded", "false"); };
  const restore = () => { input.value = state.person ? words(state.person) : ""; };
  const choose = (u) => { state.person = { id: u.id, name: u.name || "", username: u.username || "", email: u.email || "" }; restore(); close(); };
  const mark = (i) => { active = i; [...list.querySelectorAll("li[role=option]")].forEach((li, j) => li.setAttribute("aria-selected", String(j === i))); };
  async function search() {
    const text = input.value.trim();
    const mine = ++seq;
    if (text.length < (DEMO ? 1 : 2)) { message("Type at least 2 letters."); return; }
    if (!DEMO && !state.api) { message(NOT_CONNECTED); return; } // no org: say so and send no read
    message("Searching...");
    try {
      const r = DEMO ? matchUsers(DEMO_USERS, text, 50, { emailAndId: true }) : await searchUsers(state.api, text, 50, { emailAndId: true });
      if (mine !== seq) return;
      showError("", "", "#personError");
      items = r.users.slice();
      const pasted = pastedUserId(text);
      if (pasted && !items.some((u) => u.id.slice(0, 15) === pasted.slice(0, 15))) items.push({ id: pasted, name: "", username: "", email: "", idOnly: true });
      active = items.length ? 0 : -1;
      const lis = items.map((u, i) => el("li", { role: "option", "aria-selected": String(i === 0), onmousedown: (e) => { e.preventDefault(); choose(u); }, onmousemove: () => mark(i) },
        el("span", { class: "nm", text: u.idOnly ? `Use this Id as the person: ${u.id}` : u.name }),
        u.idOnly || u.isActive ? null : el("span", { class: "tag-inactive", text: "Inactive" }),
        el("span", { class: "dev plain", text: u.idOnly ? "No user with this Id was found, but components can still carry it" : [u.username, u.email && u.email !== u.username ? u.email : ""].filter(Boolean).join(" · ") })));
      if (!lis.length) lis.push(el("li", { class: "none", text: "No user found. Try a different part of the name, username or email, or paste a user Id." }));
      if (r.more) lis.push(el("li", { class: "none", text: "Showing the first matches. Keep typing to narrow the list." }));
      list.replaceChildren(...lis);
      list.hidden = false;
    } catch (e) {
      if (mine !== seq) return;
      message("The search did not work.");
      const p = plainProblem(e);
      showError(p.message, p.raw, "#personError");
    }
  }
  input.addEventListener("input", () => {
    clearTimeout(timer);
    if (!input.value.trim()) { close(); state.person = null; return; } // emptying the box removes the person
    if (!DEMO && !state.api) { message(NOT_CONNECTED); return; }
    message("Searching...");
    timer = setTimeout(search, DEMO ? 0 : 300);
  });
  input.addEventListener("blur", () => { close(); restore(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" && items.length) { mark(Math.min(active + 1, items.length - 1)); e.preventDefault(); }
    else if (e.key === "ArrowUp" && items.length) { mark(Math.max(active - 1, 0)); e.preventDefault(); }
    else if (e.key === "Enter" && !list.hidden && active >= 0) { choose(items[active]); e.preventDefault(); }
    else if (e.key === "Enter" && list.hidden) runSearch();
    else if (e.key === "Escape") { close(); restore(); }
  });
}

// ---------- connecting ----------

const DEMO_HINTS = [
  "The list holds every name trap: a field on an object whose API name is not its label, layouts with brackets and an ampersand, profiles whose package.xml name is not their label (System Administrator is Admin), a flow with three changed versions as one row, email templates with their folder, a global and an object quick action.",
  "Tick a few rows and open \"The package.xml\": it holds exactly those names, with the API version. Rows that cannot be ticked say why.",
  "Choose \"Changed last by\" Priya Shah and find again: Lightning pages move to their own group, \"changed in this period, by whom is not known\".",
  "Two kinds of component could not be read completely in this demo (named credentials and remote site settings). The page says so instead of saying nothing changed.",
  "Installed-package components are left out until you tick \"Show components from installed packages\".",
];

async function start() {
  setupPeriod();
  $("#limitList").replaceChildren(...LIMITS.map((t) => el("li", { text: t })), el("li", { text: "Permission sets that Salesforce makes itself (one for each profile, and the combined set of each permission set group) are not components and are not listed." }));
  if (DEMO) {
    state.orgName = DEMO_ORG.name;
    $("#org").replaceChildren(el("span", { class: "badge demo", text: "DEMO" }), " Made-up org, no org connected");
    $("#demoHints").hidden = false;
    $("#demoHintList").replaceChildren(...DEMO_HINTS.map((h) => el("li", { text: h })));
    $("#read").disabled = false;
    return;
  }
  let session;
  try {
    if (DEV) {
      session = { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf` };
    } else if (HOST && typeof chrome !== "undefined" && chrome.cookies) {
      $("#org").textContent = `Connecting to ${HOST}...`;
      session = await findSession(HOST, chrome.cookies);
    } else {
      $("#org").textContent = "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab.";
      $("#read").disabled = true;
      return;
    }
  } catch (e) {
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    $("#read").disabled = true;
    showError(e?.status === 401 || /session/i.test(e?.message || "") ? e.message : "Could not connect to the org. If you have been away a while, reload the Salesforce tab and try again.", e?.message);
    return;
  }
  state.api = new SfApi(session);
  $("#read").disabled = false; // Find stays off until the page is connected
  const host = DEV ? (HOST || "") : (HOST || session.apiHost);
  $("#org").textContent = DEV ? "Local dev server" : host;
  try {
    const org = await readOrg(state.api, host);
    state.orgName = org.name || host;
    $("#org").replaceChildren(el("strong", { text: org.name || host }), " ", el("span", { class: `badge ${org.isSandbox ? "sbx" : "prod"}`, text: org.isSandbox ? "Sandbox" : "Production" }));
  } catch { /* the header keeps the host */ }
}

start().catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", {
    href: issueUrl({ kind, tool: FEEDBACK_TOOLS.recent, version }), target: "_blank", rel: "noopener noreferrer", text,
  });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
