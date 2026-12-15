// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { readEacRaw } from "../../shared/eac-read.js";
import { readPastedUsers, readEacPermissionAssignments } from "./eac-read.js";
import {
  ACTION_LIST, ACTIONS, CONFIG_ID_HELP, CONFIG_ID_BAD, CHANGE_WARNING, NO_UNDO_ADD, AFTER_STEP, INSPECTOR_UNVERIFIED, READ_ONLY_NOTE,
  NOT_VERIFIED_NOTE, MOVE_ORDER_NOTE, MOVE_UNDO_NOTE, PROFILE_ASSIGNMENT_NOTE, GIVE_BACK_NOTE,
  validConfigId, configIdFault, inspectorSteps, parsePasted, matchPasted, knownConfigs, entryFromRow, entryFromUser, entryFromRecord, entryKey,
  FLAGS_UNREAD_NOTE, planChange, planUserCount, planRemovalCount, involvedPermissions, permissionWarning, permissionRowFrom, skipGroups, skipHelp, previewSummary,
  outputFor, changeFileName, copyWithFallback, duplicatesText,
} from "./eac-changes.js";
import {
  buildEacRows, eacCounts, filterEacRows, filterNoConfig, groupByConfig, eacCsvRows, noConfigCsvRows, eacSummaryLine, scopeCounts, showFileWord, profileNote,
  assignedText, flagText, syncCell, NO_CONFIG_TITLE, INACTIVE_TEXT, EAC_OFF_TEXT, EMPTY_CONFIG_NOTE, missingProfiles, missingSentence, holdNoConfig, downloadNote, groupGapNote, atLeast,
  ALL_CONFIGS, configChoices, keepConfig, showChoices, showFor, scopeLine, NO_CONFIG_NEEDS_ALL_TEXT, toCsv,
} from "../../shared/eac-logic.js";
import { showOrg, showDemoOrg } from "../../shared/org-line.js";
import { startLiveReload } from "../../shared/livereload.js";
import { createAdder } from "./eac-add.js";
import { holdBack, applyAccess, anywayLabel, accessLine, NO_ACCESS_KNOWN_TEXT, NO_ACCESS_MARK, withNoAccessMark, ACCESS_UNKNOWN_TEXT, HELD_TEXT, OFFERED_TEXT, AGAIN_TEXT } from "./eac-add-logic.js";
import { createDemoEacOrg, demoRawFrom, DEMO_HINTS } from "./eac-demo-org.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const CHANGES = DEMO && params.has("changes"); // the demo with the made-up org behind "Add these people from here" (the dev server then also turns the switch on)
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

const state = {
  api: null, demoOrg: null,
  eac: { rows: [], profileAssignments: [], profileRows: [], noConfig: null, noConfigWhy: "", sel: new Map(), plan: null, notFound: [], demoUsers: [], demoPermissions: [], accessNote: "", note: "", unread: false, config: ALL_CONFIGS, show: "all", search: "", showApi: false, loaded: false, limits: new Map(),
    accessIds: null, statusesRead: true }, // accessIds: Set of 15 character Ids of people with Einstein Activity Capture access, null when that list could not be read; statusesRead: false when the connection statuses could not be read
};

/** Plain wording for a failure. A 401 already has plain wording from sfconn.js. */
const plainError = (e, fallback) => (e?.status === 401 ? e.message : fallback);
const rawOf = (e, fallback) => (e?.status === 401 ? "" : e?.message || String(e || fallback));

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el("a", { href: url, download: name });
  const inMenu = $$(".menu").find((m) => m.contains(document.activeElement)); // a menu that closes must not take the focus with it
  document.body.append(a);
  a.click(); // (the click on this link also closes every menu, see below)
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $$(".menu").forEach((m) => { m.open = false; });
  inMenu?.querySelector("summary")?.focus();
}
document.addEventListener("click", (e) => { if (!e.target.closest(".menu")) $$(".menu").forEach((m) => { m.open = false; }); });

const safe = (s) => String(s || "").replace(/[^\w.-]+/g, "_").slice(0, 60);
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");

// ---------- connecting ----------

async function connect() {
  if (DEMO) {
    showDemoOrg($("#org"));
    if (CHANGES) { $("#eacDemoHints").hidden = false; $("#eacDemoTrySummary").textContent = `Things to try in this demo (${DEMO_HINTS.length})`; $("#eacDemoHintList").replaceChildren(...DEMO_HINTS.map((h) => el("li", { text: h }))); }
    return;
  }
  let session = null;
  try {
    if (DEV) {
      // The dev server holds the org login; the page never sees a session id.
      session = { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf` };
    } else if (HOST && typeof chrome !== "undefined" && chrome.cookies) {
      $("#org").textContent = `Connecting to ${HOST}…`;
      session = await findSession(HOST, chrome.cookies);
    } else {
      $("#org").textContent = "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab.";
      $$(".org-only").forEach((n) => (n.hidden = true));
      return;
    }
  } catch (e) {
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    const box = $("#eacError");
    box.hidden = false;
    box.replaceChildren(plainError(e, "Could not connect to the org. If you have been away a while, reload the Salesforce tab and try again."));
    if (rawOf(e)) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: rawOf(e) })));
    return;
  }
  state.api = new SfApi(session);
  const host = DEV ? (HOST || "") : (HOST || session.apiHost);
  $("#org").textContent = DEV ? "Local dev server" : host;
  try {
    const org = await readOrg(state.api, host);
    const shown = showOrg($("#org"), { org, host: DEV ? "" : host, dev: DEV });
    document.title = `Einstein Activity Capture (email and calendar) – ${shown.name || host}`;
  } catch { /* the header keeps the host */ }
}

// ---------- who is in each email and calendar configuration (Einstein Activity Capture) ----------

const eac = state.eac;
const EAC_PAGE = 200; // members drawn per configuration at first; "Show more" adds this many; downloads have everything
const NO_CONFIG_KEY = "\u0000noConfig";

/** Shown when the lists of who is in which configuration could not be read whole: nothing is drawn rather than a list that might be short. */
const UNREAD_LISTS_TEXT = "Who is in which configuration could not be read completely (Salesforce's answer was short or broken), so nothing is shown: a list that might be missing people would look complete. Press Read the users to try again.";
/** In the preview of a change, when part of the page's data could not be read (the note under the counts says which). */
const UNREAD_PREVIEW_TEXT = "Part of the data on this page could not be read (see the note under the counts), so this list may include people who are in a configuration already, and may leave others out. Check it before you load or save anything.";

async function loadEacRaw() {
  if (DEMO) {
    let raw = await (await fetch("../../samples/eac_all_demo.json")).json();
    if (CHANGES) { // a made-up org in memory holds the assignments, so "Add these people from here" and the reading again afterwards run the real code on it
      state.demoOrg ||= createDemoEacOrg(raw);
      state.api = state.demoOrg.api;
      raw = demoRawFrom(raw, state.demoOrg);
    }
    eac.demoUsers = raw.users || [];
    eac.demoPermissions = raw.permissionAssignments || [];
    return raw;
  }
  return readEacRaw(state.api, { strict: true, progress: (t) => { $("#eacProgress").textContent = t; } }); // strict: a partial answer is an error here, never a shorter list
}

/** What the page keeps of who has access and whether the connection statuses were read (from one read of the org). */
/** The "in no configuration" list is kept only when the users of every assigned profile were read (else people of such a profile would be listed in it by mistake). */
const keptNoConfig = (built) => { const k = holdNoConfig(built); return { noConfig: k.noConfig, noConfigWhy: k.why }; };
const accessFrom = (raw) => ({ accessIds: Array.isArray(raw.accessUserIds) ? new Set(raw.accessUserIds.map((i) => String(i).slice(0, 15))) : null, statusesRead: raw.statusesRead !== false });

async function showEveryone() {
  adder.retireResult(); // the person pulls the data again: a result of an earlier save is not the present state any more
  $("#eacError").hidden = true;
  const hadFocus = document.activeElement === $("#eacLoad"); // a button that is switched off while it reads drops the focus: it goes back to it afterwards
  $("#eacLoad").disabled = true;
  $("#eacProgress").textContent = "Reading…";
  try {
    const raw = await loadEacRaw();
    const built = buildEacRows(raw);
    eac.config = keepConfig(built.rows, eac.config); // Read again keeps the chosen configuration if it is still there
    Object.assign(eac, {
      rows: built.rows, profileAssignments: built.profileAssignments, profileRows: built.profileRows, ...keptNoConfig(built),
      accessNote: raw.accessNote || "", loaded: true, note: raw.partial || "", unread: raw.unread === true, limits: new Map(), ...accessFrom(raw),
    });
    // A fresh read: the old picks may no longer be true, so start the change again.
    eac.sel = new Map(); eac.notFound = []; eac.plan = null;
    adder.drop(); // an old preview is never saved after new data was read
    adder.pulledAgain(); // people sent earlier stay held back; they can be offered again now, but only on a tick (see the preview)
    $("#eacPreviewBox").hidden = true; $("#eacPasteResult").replaceChildren(); $("#eacPasteStatus").textContent = "";
    renderEac();
  } catch (e) {
    $("#eacResult").hidden = true;
    const box = $("#eacError");
    box.replaceChildren(e?.featureOff ? EAC_OFF_TEXT : e?.incomplete ? UNREAD_LISTS_TEXT : plainError(e, "Einstein Activity Capture could not be read. Your user may not have permission to see it. Ask an admin to check."));
    if (!e?.featureOff && rawOf(e)) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: rawOf(e) })));
    box.hidden = false;
  } finally {
    $("#eacLoad").disabled = false;
    $("#eacLoad").textContent = eac.loaded ? "Read again" : "Read the users";
    $("#eacProgress").textContent = "";
    if (hadFocus && (!document.activeElement || document.activeElement === document.body)) $("#eacLoad").focus();
  }
}

// The one place that decides which Show choice counts: "no configuration" is not allowed with one configuration chosen.
const effShow = () => showFor(eac.show, eac.config);
const eacShown = () => filterEacRows(eac.rows, { show: effShow(), search: eac.search, config: eac.config });
// The no-configuration list is not tied to a configuration: it is only part of what is shown with All configurations.
const noConfigShown = () => (eac.config ? [] : filterNoConfig(eac.noConfig, { search: eac.search }));
const slug = (s) => safe(s).toLowerCase();
const num = (n) => n.toLocaleString("en-US");

function countList(title, items, text) {
  return el("div", {}, el("h3", { text: title }), el("ul", {}, items.map((i) => el("li", {}, el("span", { class: "n", text: i.atLeast ? `at least ${i.count}` : String(i.count) }), ` ${text(i)}`))));
}
/** Profiles whose users could not be read, for the chosen configuration (all of them without one): every count that depends on them is a lower bound. */
const gapNames = (config = eac.config) => missingProfiles(eac.profileAssignments, config);

/** Everything that depends on the chosen configuration, except the change controls (a preview stays when the configuration changes). */
function renderEacSummary() {
  $("#eacResult").hidden = false;
  drawConfigChoices();
  const c = eacCounts(eac.rows, { config: eac.config });
  const missing = gapNames(), lower = missing.length > 0;
  $("#eacConfigNote").textContent = EMPTY_CONFIG_NOTE;
  $("#eacSummary").textContent = eac.rows.length ? eacSummaryLine(c, { statusesRead: eac.statusesRead, missing })
    : lower ? `No one could be listed. ${missingSentence(missing)}` : "No one has an email and calendar connection or assignment.";
  const extra = [
    `${atLeast(c.inactive, lower)} inactive ${c.inactive === 1 ? "user" : "users"} still assigned`,
    eac.statusesRead ? `${atLeast(c.nothingSynced, lower)} connected with nothing synced yet` : "",
    eac.config ? "" : eac.noConfig ? `${num(eac.noConfig.length)} with access but in no configuration` : eac.noConfigWhy ? "People with access but in no configuration are not counted: the users of a profile could not be read" : "",
  ].filter(Boolean).map((t) => t[0].toUpperCase() + t.slice(1)); // "at least 3 ..." starts a sentence
  $("#eacExtra").textContent = `${extra.join(". ")}.`;
  $("#eacCountsTitle").textContent = eac.config ? `Counts for \u201c${eac.config}\u201d by status` : "Counts by configuration and status";
  $("#eacCounts").replaceChildren(
    eac.config ? null : countList("By configuration", c.byConfig.map((i) => ({ ...i, atLeast: gapNames(i.name).length > 0 })), (i) => `${i.name}${i.notConnected && eac.statusesRead ? ` (${i.atLeast ? "at least " : ""}${i.notConnected} not connected)` : ""}`),
    eac.statusesRead ? countList("By status", c.byStatus.map((i) => ({ ...i, atLeast: lower })), (i) => i.text) : null,
  );
  const note = [profileNote(eac.profileAssignments), eac.accessNote, eac.note].filter(Boolean).join(" ");
  $("#eacNote").hidden = !note;
  $("#eacNote").className = eac.unread ? "eac-warn" : "help"; // a part that could not be read is a warning, not a hint
  $("#eacNote").textContent = note;
  $("#eacCsvNoConfig").hidden = !eac.noConfig?.length; // always everyone with access in no configuration, whatever configuration is chosen
}

/** Beside the Download menu: files that miss people (or have nothing to give) do not pass for the whole list. The files' columns say nothing about it. */
function drawDownloadNote() {
  const unavailable = effShow() === "noConfig" && !eac.noConfig;
  const text = downloadNote({ all: gapNames(""), shown: unavailable ? [] : gapNames(), shownUnavailable: unavailable });
  const box = $("#eacDownloadNote");
  box.hidden = !text;
  box.textContent = text;
  $("#eacCsvShown").disabled = unavailable;
}

function renderEac() {
  renderEacSummary();
  renderChangeControls();
  renderEacGroups();
}

/** A tick box for one picked row. It changes the selection in place (no redraw), and a shown preview is dropped. */
function pickBox(entry) {
  return el("input", {
    type: "checkbox", "aria-label": `Pick ${entry.name}`, checked: eac.sel.has(entryKey(entry)),
    onchange: (ev) => { if (ev.target.checked) addSel(entry); else eac.sel.delete(entryKey(entry)); selectionChanged(); },
  });
}
const addSel = (entry) => { eac.sel.set(entryKey(entry), entry); selectionChanged(); };

/** An address as text nodes with a line-break point (<wbr>) after each "@" and ".", built with the DOM (never parsed as HTML), so it breaks at sensible places and not one letter per line. */
function breakable(text) {
  const out = [];
  String(text ?? "").split(/(?<=[@.])/).forEach((part) => { out.push(document.createTextNode(part), document.createElement("wbr")); });
  out.pop();
  return out;
}

/** Username, and the email on a second muted line only when it differs, in one cell. */
function whoCell(u, label) {
  const same = !u.email || u.email === u.username;
  return el("td", { class: "eac-who", "data-label": label }, el("div", {},
    el("div", {}, breakable(u.username)),
    same ? null : el("div", { class: "how" }, breakable(u.email))));
}

function syncLines(r) {
  const parts = [["Contacts", syncCell(r, r.contactsSynced)], ["Events", syncCell(r, r.eventsSynced)]].filter(([, v]) => v);
  return parts.length ? el("div", {}, parts.map(([k, v]) => el("div", { text: `${k}: ${v}` }))) : null;
}

function memberTable(rows, limit) {
  const head = ["", "Name", "Username and email", "Active", "How assigned", "Connection status", "Synced"];
  // each cell carries its column's name (data-label): on a narrow screen a row is one block and the name is drawn in front of each value
  const body = rows.slice(0, limit).map((r) => el("tr", {},
    el("td", { class: "eac-pick" }, pickBox(entryFromRow(r))),
    el("td", { class: "item", "data-label": head[1], text: r.name }),
    whoCell(r, head[2]),
    el("td", { "data-label": head[3] }, r.isActive ? "Yes" : el("span", { class: "eac-bad", text: INACTIVE_TEXT })),
    el("td", { "data-label": head[4], text: assignedText(r) }),
    el("td", { "data-label": head[5] },
      el("span", { class: r.connected ? "eac-ok" : "eac-bad", text: r.statusText }),
      r.nothingSynced ? el("div", { class: "eac-flag", text: flagText({ isActive: true, nothingSynced: true }) }) : null,
      r.recommendedTitle ? el("div", { class: "how", text: r.recommendedTitle }) : null,
      eac.showApi && r.hasRow ? el("div", { class: "api", text: r.status || "(blank)" }) : null),
    el("td", { "data-label": head[6] }, syncLines(r))));
  return el("div", { class: "tablewrap" }, el("table", {}, el("thead", {}, el("tr", {}, head.map((h) => el("th", {}, h)))), el("tbody", {}, body)));
}

function moreButton(key, total, limit) {
  if (total <= limit) return null;
  return el("div", { class: "more" },
    `Showing ${num(limit)} of ${num(total)}. `,
    el("button", { "data-focus-key": `more:${key}`, onclick: () => { eac.limits.set(key, limit + EAC_PAGE); renderEacGroups(); }, text: `Show ${EAC_PAGE} more` }),
    " Or search to narrow the list, or download it to get everyone.");
}

function configSection(group, total) {
  const limit = eac.limits.get(group.name) || EAC_PAGE;
  const csvRows = eac.rows.filter((r) => r.configuration === group.name);
  const missing = gapNames(group.name);
  return el("div", { class: "eac-group" },
    el("div", { class: "eac-group-head" },
      el("h3", { text: group.name, tabindex: "-1", "data-focus-key": `head:${group.name}` }),
      el("span", { class: "count", text: `${missing.length ? "at least " : ""}${num(total)} ${total === 1 ? "member" : "members"}${group.rows.length !== total ? `, ${num(group.rows.length)} shown` : ""}` }),
      el("button", { text: `Select all ${num(group.rows.length)} shown`, "data-focus-key": `select:${group.name}`, onclick: () => { for (const r of group.rows) addSel(entryFromRow(r)); renderEacGroups(); } }),
      el("button", { text: "This configuration (CSV for Excel)", onclick: () => download(`email_calendar_${slug(group.name)}_${stamp()}.csv`, toCsv(eacCsvRows(csvRows)), "text/csv") })),
    missing.length ? el("p", { class: "help eac-warn-text eac-gap", text: groupGapNote(missing) }) : null,
    memberTable(group.rows, limit),
    moreButton(group.name, group.rows.length, limit));
}

function noConfigSection(list) {
  const limit = eac.limits.get(NO_CONFIG_KEY) || EAC_PAGE;
  const head = ["", "Name", "Username and email", "Active"];
  const body = list.slice(0, limit).map((u) => el("tr", {}, el("td", { class: "eac-pick" }, pickBox(entryFromUser(u))), el("td", { class: "item", "data-label": head[1], text: u.name }), whoCell(u, head[2]), el("td", { "data-label": head[3], text: u.isActive ? "Yes" : "No" })));
  const total = eac.noConfig.length;
  return el("div", { class: "eac-group" },
    el("div", { class: "eac-group-head" },
      el("h3", { text: NO_CONFIG_TITLE, tabindex: "-1", "data-focus-key": `head:${NO_CONFIG_KEY}` }),
      el("span", { class: "count", text: `${num(total)} ${total === 1 ? "user" : "users"}${list.length !== total ? `, ${num(list.length)} shown` : ""}` }),
      el("button", { text: `Select all ${num(list.length)} shown`, "data-focus-key": `select:${NO_CONFIG_KEY}`, onclick: () => { for (const u of list) addSel(entryFromUser(u)); renderEacGroups(); } }),
      el("button", { text: "These users (CSV for Excel)", onclick: () => download(`email_calendar_no_configuration_${stamp()}.csv`, toCsv(noConfigCsvRows(eac.noConfig)), "text/csv") })),
    el("div", { class: "tablewrap" }, el("table", {}, el("thead", {}, el("tr", {}, head.map((h) => el("th", {}, h)))), el("tbody", {}, body))),
    moreButton(NO_CONFIG_KEY, list.length, limit));
}

/** Draw the Configuration and Show choices: the no-configuration list needs All configurations. */
function drawConfigChoices() {
  const sel = $("#eacConfig");
  sel.replaceChildren(...configChoices(eac.rows, new Set(eac.rows.map((r) => r.configuration).filter((n) => gapNames(n).length))).map((c) => el("option", { value: c.value, text: c.label })));
  sel.value = eac.config;
  drawShowChoices();
}

function drawShowChoices() {
  const sel = $("#eacShow");
  sel.replaceChildren(...showChoices(eac.config).map((c) => el("option", { value: c.value, text: c.label, disabled: c.disabled })));
  sel.value = effShow();
}

/** What the list, the counts and the CSV "What is shown now" cover, in one plain line. */
function drawScope() {
  const { shown, total } = scopeCounts(eac.rows, eac.noConfig, { config: eac.config, show: effShow(), search: eac.search });
  drawDownloadNote(); // what is shown decides which files are complete
  $("#eacScope").textContent = scopeLine({ config: eac.config, show: effShow(), search: eac.search, shown, total, missing: gapNames(), unavailable: !eac.noConfig });
}

function renderEacGroups() {
  drawScope();
  const show = effShow();
  const parts = [];
  if (show === "noConfig") {
    const list = noConfigShown();
    if (!eac.noConfig) parts.push(el("div", { class: "empty", text: eac.noConfigWhy || eac.accessNote || "Who has Einstein Activity Capture access could not be read." }));
    else if (!eac.noConfig.length) parts.push(el("div", { class: "empty", text: "Everyone with Einstein Activity Capture access is in a configuration." }));
    else if (!list.length) parts.push(el("div", { class: "empty", text: "Nothing matches your search." }));
    else parts.push(noConfigSection(list));
  } else {
    const totals = new Map(groupByConfig(eac.rows).map((g) => [g.name, g.rows.length]));
    for (const g of groupByConfig(eacShown())) parts.push(configSection(g, totals.get(g.name)));
    if (show === "all" && !eac.config && eac.noConfig?.length && noConfigShown().length) parts.push(noConfigSection(noConfigShown()));
    if (!parts.length) {
      parts.push(el("div", { class: "empty", text: !eac.rows.length ? "Nothing to show." : eac.search ? "Nothing matches your search."
        : show === "notConnected" ? (eac.config ? "Everyone in this configuration is connected." : "Everyone is connected.") : show === "inactive" ? "No inactive user is still assigned." : "Nothing to show here." }));
    }
  }
  // A button in the lists that redraws them (Select all, Show more) must not leave the focus on the page's body: it goes to the same button in the new
  // lists, or to the heading of that list when the button is gone (Show more after the last page).
  const had = document.activeElement?.closest?.("#eacGroups") ? document.activeElement.getAttribute("data-focus-key") : null;
  $("#eacGroups").replaceChildren(...parts);
  if (had && (!document.activeElement || document.activeElement === document.body)) {
    const group = had.slice(had.indexOf(":") + 1), at = (k) => $$("#eacGroups [data-focus-key]").find((n) => n.getAttribute("data-focus-key") === k);
    (at(had) || at(`select:${group}`) || at(`head:${group}`) || $("#eacGroups [data-focus-key]"))?.focus();
  }
}

$("#eacLoad").addEventListener("click", showEveryone);
$("#eacShow").addEventListener("change", (e) => {
  eac.show = showFor(e.target.value, eac.config);
  e.target.value = eac.show;
  eac.limits = new Map();
  renderEacGroups();
});
$("#eacConfig").addEventListener("change", (e) => {
  eac.config = e.target.value;
  const note = $("#eacScopeNote");
  note.hidden = true;
  if (showFor(eac.show, eac.config) !== eac.show) {
    eac.show = showFor(eac.show, eac.config);
    note.textContent = NO_CONFIG_NEEDS_ALL_TEXT;
    note.hidden = false;
  }
  eac.limits = new Map();
  renderEacSummary();
  renderEacGroups();
});
$("#eacSearch").addEventListener("input", (e) => { eac.search = e.target.value; eac.limits = new Map(); renderEacGroups(); });
$("#eacShowApi").addEventListener("change", (e) => { eac.showApi = e.target.checked; renderEacGroups(); });
$("#eacCsvShown").addEventListener("click", () => {
  const show = effShow();
  if (show === "noConfig") download(`email_calendar_no_configuration_${stamp()}.csv`, toCsv(noConfigCsvRows(noConfigShown())), "text/csv");
  else download(`email_calendar_${eac.config ? `${slug(eac.config)}_` : ""}${showFileWord(show)}_${stamp()}.csv`, toCsv(eacCsvRows(eacShown())), "text/csv");
});
$("#eacCsvAll").addEventListener("click", () => download(`email_calendar_everyone_${stamp()}.csv`, toCsv(eacCsvRows(eac.rows)), "text/csv"));
$("#eacCsvNoConfig").addEventListener("click", () => download(`email_calendar_no_configuration_${stamp()}.csv`, toCsv(noConfigCsvRows(eac.noConfig || [])), "text/csv"));

// ---------- prepare a change (text to load with Salesforce Inspector or Data Loader; this page never writes) ----------

const TYPED = "__typed";

/** While a save runs, the picks and the buttons that would change what is being saved cannot be used. */
function lockPage(on) {
  for (const id of ["eacLoad", "eacPreview", "eacAction", "eacTarget", "eacTargetId", "eacSelShown", "eacSelClear", "eacPasteGo", "eacPaste"]) $(`#${id}`).disabled = on;
  $("#eacGroups").inert = on;
}

/** After a save: the page's own lists are read again (the picks stay). Resolves to the assignment rows now in the org, or null when they could not be read completely. */
async function refreshAfterAdd() {
  try {
    const raw = await loadEacRaw();
    const built = buildEacRows(raw);
    eac.config = keepConfig(built.rows, eac.config);
    Object.assign(eac, { rows: built.rows, profileAssignments: built.profileAssignments, profileRows: built.profileRows, ...keptNoConfig(built), accessNote: raw.accessNote || "", loaded: true, note: raw.partial || "", unread: raw.unread === true, limits: new Map(), ...accessFrom(raw) });
    renderEacSummary();
    drawTargetChoices();
    renderEacGroups();
    return raw.partial ? null : raw.assignments || []; // a part that could not be read must never look like "nobody is in it"
  } catch { return null; } finally { $("#eacProgress").textContent = ""; } // the progress of this read is over, also when it failed
}

const adder = createAdder({
  el, $, download, lockPage,
  getApi: () => state.api,
  describeObject: () => (DEMO ? state.api.get(`/services/data/v${state.api.apiVersion}/sobjects/UserEmailCalendarSync/describe/`) : state.api.describe("UserEmailCalendarSync")),
  refresh: refreshAfterAdd,
  previewAgain: () => runPreview(),
});

function selectionChanged() {
  eac.plan = null;
  adder.drop(); // another list, configuration or kind of change: an old preview can no longer be saved
  adder.setOfferAgain(false); // the tick "add these people again" is for one preview, not for the next pick
  adder.setAnyway(false); // the same for "add these people anyway" (no access found): picks, configuration or data changed
  adder.retireResult(); // a result of an earlier save is about that moment, not about what is picked now
  $("#eacPreviewBox").hidden = true;
  const n = eac.sel.size;
  $("#eacSelCount").textContent = `${num(n)} ${n === 1 ? "row" : "rows"} picked`;
}

const chosenAction = () => $("#eacAction").value;
const chosenTarget = () => ($("#eacTarget").value === TYPED ? $("#eacTargetId").value.trim() : $("#eacTarget").value);

function renderTargetHelp() {
  const typed = $("#eacTarget").value === TYPED;
  $("#eacTargetId").hidden = !typed;
  const box = $("#eacTargetHelp");
  box.replaceChildren();
  if (!ACTIONS[chosenAction()]?.needsTarget) return;
  if (typed) {
    box.append(CONFIG_ID_HELP);
    const t = $("#eacTargetId").value.trim();
    if (t && configIdFault(t)) box.append(el("div", { class: "eac-bad-text", text: configIdFault(t) }));
  } else {
    box.append("Configurations with no users are not in this list. To use one, choose “A configuration Id I type” and paste its Id.");
  }
}

/** Profile assignments cannot be removed here: for Remove and Move, list them with the way to change them in Setup. */
function renderProfileList() {
  const box = $("#eacProfileList");
  const show = chosenAction() !== "add" && eac.profileRows.length > 0;
  box.hidden = !show;
  box.replaceChildren();
  if (!show) return;
  box.append(el("h4", { text: "Profile assignments" }),
    el("p", { class: "help", text: `${PROFILE_ASSIGNMENT_NOTE} These profiles are assigned to a configuration:` }),
    el("ul", { class: "eac-names" }, eac.profileRows.map((p) => el("li", {
      text: `Profile ${p.profileName} in ${p.configuration}${p.members !== null ? ` (${num(p.members)} ${p.members === 1 ? "user" : "users"})` : ""}`,
    }))));
}

/** Rebuild the action and configuration lists after a read. Keeps what was chosen when it is still there. */
function drawTargetChoices() {
  const known = knownConfigs(eac.rows, eac.profileRows);
  const keep = $("#eacTarget").value;
  $("#eacTarget").replaceChildren(
    el("option", { value: "", text: "Pick a configuration…" }),
    ...known.map((c) => el("option", { value: c.id, text: `${c.name} (${num(c.count)} ${c.count === 1 ? "user" : "users"})` })),
    el("option", { value: TYPED, text: "A configuration Id I type…" }));
  if ([...$("#eacTarget").options].some((o) => o.value === keep)) $("#eacTarget").value = keep;
}

function renderChangeControls() {
  $("#eacChangeNote").textContent = READ_ONLY_NOTE;
  drawTargetChoices();
  $("#eacTargetWrap").hidden = !ACTIONS[chosenAction()]?.needsTarget;
  renderTargetHelp();
  renderProfileList();
  selectionChanged();
}

function onActionChange() {
  $("#eacTargetWrap").hidden = !ACTIONS[chosenAction()]?.needsTarget;
  renderTargetHelp();
  renderProfileList();
  selectionChanged();
}

async function findPasted() {
  const { tokens, tooMany } = parsePasted($("#eacPaste").value);
  const status = $("#eacPasteStatus");
  const out = $("#eacPasteResult");
  out.replaceChildren();
  if (!tokens.length) { status.textContent = "Paste at least one username or email first."; return; }
  const hadFocus = document.activeElement === $("#eacPasteGo");
  $("#eacPasteGo").disabled = true;
  status.textContent = "Looking them up…";
  try {
    const users = DEMO
      ? eac.demoUsers.filter((u) => tokens.some((t) => [u.Username, u.Email].some((v) => String(v || "").toLowerCase() === t.toLowerCase())))
      : await readPastedUsers(state.api, tokens);
    const m = matchPasted(tokens, users);
    for (const f of m.found) eac.sel.set(entryKey(entryFromRecord(f.user)), entryFromRecord(f.user));
    eac.notFound = m.notFound;
    selectionChanged();
    renderEacGroups();
    status.textContent = "";
    // Element.append prints a null argument as the word "null", so only real nodes go in.
    out.append(...[
      el("p", { text: `${num(m.found.length)} of ${num(tokens.length)} found and picked.${tooMany ? " Only the first 500 lines were used." : ""}` }),
      m.notFound.length ? el("div", {}, el("strong", { text: `Not found (${num(m.notFound.length)})` }), el("ul", { class: "eac-names" }, m.notFound.map((t) => el("li", { text: t })))) : null,
      m.ambiguous.length ? el("div", {}, el("strong", { text: "Matches more than one user, so none was picked. Paste the username instead" }),
        el("ul", { class: "eac-names" }, m.ambiguous.map((x) => el("li", { text: `${x.token} (${x.count} users)` })))) : null,
    ].filter(Boolean));
  } catch (e) {
    status.textContent = "";
    out.append(el("p", { class: "eac-bad-text", text: e?.incomplete ? "The names could not be looked up completely, so nobody was picked and nobody is said to be missing. Try again." : plainError(e, "The names could not be looked up. Your user may not have permission to read users.") }));
  } finally {
    $("#eacPasteGo").disabled = false;
    // the button was switched off while it looked, which drops the focus: it goes to the line that says what was found (it is read out from there), else back to the button
    if (hadFocus && (!document.activeElement || document.activeElement === document.body)) {
      const line = out.firstElementChild;
      if (line) { line.setAttribute("tabindex", "-1"); line.focus(); } else $("#eacPasteGo").focus();
    }
  }
}

/** The text to copy by hand when the browser does not allow copying. Set through .value, never as HTML. */
function fallbackBox(text) {
  const ta = el("textarea", { rows: "8", readonly: true, "aria-label": "Text to copy", spellcheck: "false" });
  ta.value = text;
  return el("div", { class: "eac-fallback" },
    el("p", { class: "eac-bad-text", text: "Your browser did not allow copying. Select all and copy the text below." }),
    ta,
    el("button", { text: "Select all and copy", onclick: () => { ta.focus(); ta.select(); try { document.execCommand("copy"); } catch { /* the text stays selected for Ctrl+C */ } } }));
}

async function copyOut(text, label, holder, status) {
  holder.replaceChildren();
  const r = await copyWithFallback(text, navigator.clipboard);
  if (r.copied) status.textContent = `Copied ${label}. Now paste it in Salesforce Inspector.`;
  else { status.textContent = ""; holder.append(fallbackBox(text)); }
}

function nameList(items) {
  return el("ul", { class: "eac-names" }, items.map((i) => el("li", { text: i })));
}

/** One table to load: copy, download, and its own steps in Salesforce Inspector. */
let addMounted = false; // set when this preview has an Add list with "Add these people from here" under it
function renderLoad(plan, load, part) {
  const status = el("span", { role: "status" });
  const holder = el("div", {});
  const n = load.rows.length;
  const out = el("div", { class: "eac-out" },
    el("button", { class: plan.action === "add" ? "" : "primary", text: `Copy for Salesforce Inspector: ${load.label}`, onclick: () => copyOut(load.text, "text", holder, status) }),
    el("button", { text: `Download CSV (Data Loader): ${load.label}`, onclick: () => download(changeFileName(plan.action, stamp(), part), load.csv, "text/csv") }),
    status);
  const addHost = plan.action === "add" && load.key === "add" ? el("div", { class: "eac-add-host" }) : null; // Move's last step also adds, but only Add can be done from here
  if (addHost) { addMounted = true; adder.mount(plan, addHost, out); }
  return el("div", { class: "eac-load" },
    el("h5", { text: `${load.label} (${num(n)} ${n === 1 ? "row" : "rows"})` }),
    out, addHost,
    holder,
    el("ol", { class: "eac-steps" }, inspectorSteps(load).map((t) => el("li", { text: t }))));
}

function renderSteps(plan, steps, prefix) {
  const out = [];
  for (const s of steps) {
    out.push(el("h4", { text: s.title }));
    if (s.note) out.push(el("p", { class: "help", text: s.note }));
    if (!s.loads.length) { out.push(el("p", { class: "help", text: "Nothing to load in this step." })); continue; }
    for (const l of s.loads) out.push(renderLoad(plan, l, `${prefix}${l.key}`));
  }
  return out;
}

function renderPreview(plan) {
  addMounted = false;
  renderPreviewBox(plan);
  if (!addMounted) adder.drop(); // no Add list under this preview: nothing of an earlier one is kept
}

function renderPreviewBox(plan) {
  const box = $("#eacPreviewBox");
  box.hidden = false;
  box.replaceChildren();
  box.className = "eac-preview";
  if (plan.error) { box.append(el("p", { class: "eac-bad-text", text: plan.error })); return; }
  const parts = [el("h4", { text: "Preview" }), el("p", { class: "eac-summary", text: previewSummary(plan) })];
  if (eac.unread) parts.push(el("div", { class: "eac-warn", text: UNREAD_PREVIEW_TEXT }));
  if (plan.action === "add" && plan.accessUnknown) parts.push(el("div", { class: "eac-warn", text: ACCESS_UNKNOWN_TEXT }));
  if (plan.action !== "add") parts.push(el("div", { class: "eac-warn", text: CHANGE_WARNING }), el("p", { class: "help", text: NOT_VERIFIED_NOTE }));
  const users = [...plan.items].sort((x, y) => x.name.localeCompare(y.name));
  if (users.length) {
    parts.push(el("h4", { text: `${num(planUserCount(plan))} ${planUserCount(plan) === 1 ? "user" : "users"} will be changed${plan.action === "add" ? "" : `, ${num(planRemovalCount(plan))} permission ${planRemovalCount(plan) === 1 ? "assignment" : "assignments"} deleted`}` }),
      nameList(users.map((i) => {
        const n = i.removals?.length || 0;
        const how = n > 1 ? ` (${n} assignments, and they lose Einstein Activity Capture only when all are deleted)` : "";
        const line = `${i.name}${i.fromName ? ` (now in ${i.fromName})` : ""}${how}${i.note ? ` ${i.note}` : ""}${i.flagNotes?.length ? ` Check: ${i.flagNotes.join(" ")}` : ""}`;
        return i.noAccess ? withNoAccessMark(line) : line;
      })));
  }
  const involved = involvedPermissions(plan);
  if (involved.length) {
    parts.push(el("h4", { text: "Permission sets and groups involved" }),
      el("ul", { class: "eac-names" }, involved.map((p) => el("li", {},
        el("strong", { text: p.label }),
        ` (${p.kind === "group" ? "permission set group" : "permission set"}${p.apiName ? `, ${p.apiName}` : ""}): ${num(p.users)} ${p.users === 1 ? "user" : "users"}. `,
        el("span", { class: "eac-warn-text", text: permissionWarning(p.kind) }),
        ...p.notes.map((t) => el("div", { class: "eac-warn-text", text: t }))))));
  }
  if (plan.flagsUnread && involved.length) {
    parts.push(el("div", { class: "eac-warn", text: FLAGS_UNREAD_NOTE }));
    if (plan.flagsRaw) parts.push(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: plan.flagsRaw })));
  }
  if (plan.held?.length) {
    parts.push(el("p", { class: "eac-warn", text: plan.heldBack ? HELD_TEXT(plan.held.length, adder.canOfferAgain()) : OFFERED_TEXT(plan.held.length) }), nameList(plan.held.map((h) => h.name)));
    if (adder.canOfferAgain()) {
      const tick = el("input", { type: "checkbox", id: "eacHeldAgain" });
      tick.checked = adder.offeredAgain();
      tick.addEventListener("change", async () => { adder.setOfferAgain(tick.checked); await runPreview(); $("#eacHeldAgain")?.focus(); });
      parts.push(el("label", { class: "check eac-held-again", for: "eacHeldAgain" }, tick, ` ${AGAIN_TEXT}`));
    }
  }
  if (plan.action === "move" && users.length) parts.push(el("p", { class: "help", text: MOVE_ORDER_NOTE }));
  for (const g of skipGroups(plan)) {
    parts.push(el("div", { class: "eac-skip" }, el("h4", { text: `${g.title} (${num(g.entries.length)})` }), el("p", { class: "help", text: skipHelp(plan.action, g.code) }),
      nameList(g.entries.map((e) => (e.detail ? `${e.name} (${e.detail})` : e.name)))));
  }
  if (plan.noAccess?.length) {
    const n = plan.noAccess.length;
    const tick = el("input", { type: "checkbox", id: "eacAddAnyway" });
    tick.checked = adder.offeredAnyway();
    tick.setAttribute("aria-describedby", "eacAddAnywayHelp");
    tick.addEventListener("change", async () => { adder.setAnyway(tick.checked); await runPreview(); $("#eacAddAnyway")?.focus(); });
    parts.push(el("p", { class: "help", id: "eacAddAnywayHelp", text: NO_ACCESS_KNOWN_TEXT }), el("label", { class: "check eac-anyway", for: "eacAddAnyway" }, tick, ` ${anywayLabel(n)}`));
  }
  if (plan.notFound.length) parts.push(el("div", { class: "eac-skip" }, el("h4", { text: `Not found (${num(plan.notFound.length)})` }), el("p", { class: "help", text: "These pasted names matched no user." }), nameList(plan.notFound)));
  if (duplicatesText(plan)) parts.push(el("p", { class: "help", text: duplicatesText(plan) }));
  box.append(...parts);

  plan.previewed = true; // only now may any text be built
  let out = null;
  try { out = outputFor(plan); } catch (e) { box.append(el("p", { class: "eac-bad-text", text: e.message })); return; }
  if (!out) { box.append(el("p", { text: plan.heldBack && !plan.items.length ? "Nothing to load: everyone who is left was sent earlier in this visit (see above)." : plan.noAccess?.length && !plan.noAccessIn ? "Nothing to load: everyone who is left has no Einstein Activity Capture access (see above)." : "Nothing to load: every pick was skipped." })); return; }
  box.append(el("h4", { text: "Load it" }),
    el("p", { class: "help", text: `Steps in Salesforce Inspector. ${INSPECTOR_UNVERIFIED}` }),
    ...renderSteps(plan, out.steps, ""),
    el("p", { class: "help", text: AFTER_STEP }));
  if (out.undoSteps.length) {
    box.append(el("h4", { text: "Undo the Remove" }),
      el("p", { class: "help", text: `Two steps, in this order. ${GIVE_BACK_NOTE} Keep these texts until you have checked the result.` }),
      ...renderSteps(plan, out.undoSteps, "undo_"));
  } else if (plan.action === "move") {
    box.append(el("p", { class: "help", text: MOVE_UNDO_NOTE }));
  } else {
    box.append(el("p", { class: "help", text: NO_UNDO_ADD }));
  }
}

/** The permission assignments that give the picked users Einstein Activity Capture (read only; the demo reads its sample). */
async function readPermissions(userIds) {
  if (DEMO) {
    const ids = new Set(userIds.map((i) => String(i).slice(0, 15)));
    return eac.demoPermissions.filter((r) => ids.has(String(r.AssigneeId).slice(0, 15))).map(permissionRowFrom);
  }
  return readEacPermissionAssignments(state.api, userIds);
}

async function runPreview() {
  const action = chosenAction();
  const entries = [...eac.sel.values()];
  let permissions = null;
  if (ACTIONS[action]?.needsPermissions && entries.length) {
    const status = $("#eacPreviewStatus");
    $("#eacPreview").disabled = true;
    status.textContent = "Reading their permission assignments…";
    const hadFocus = document.activeElement === $("#eacPreview"); // a button that is switched off while it reads drops the focus: it goes back to it afterwards
    try {
      permissions = await readPermissions(entries.map((e) => e.userId));
    } catch (e) {
      const box = $("#eacPreviewBox");
      box.hidden = false;
      box.className = "eac-preview";
      box.replaceChildren(el("p", { class: "eac-bad-text", text: plainError(e, e?.raw !== undefined ? e.message : "The permission assignments could not be read.") }));
      if (rawOf(e)) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: e.raw || rawOf(e) })));
      return;
    } finally {
      status.textContent = "";
      $("#eacPreview").disabled = false;
      if (hadFocus && (!document.activeElement || document.activeElement === document.body)) $("#eacPreview").focus();
    }
  }
  const plan = planChange({ action, targetId: chosenTarget(), typedTarget: $("#eacTarget").value === TYPED, entries, rows: eac.rows, notFound: eac.notFound, permissions: permissions || (ACTIONS[action]?.needsPermissions ? [] : null) });
  if (!plan.error && !eac.sel.size) plan.error = "Pick at least one user first.";
  // people a save was already sent for in this visit are not offered again (they may be in the configuration already), unless pulled again and ticked
  if (action === "add" && !plan.error) {
    holdBack(plan, adder.isHeld, { again: adder.offeredAgain() });
    applyAccess(plan, eac.accessIds, { anyway: adder.offeredAnyway() }); // people with no Einstein Activity Capture access found are left out unless ticked; reasons that came first stay
  }
  eac.plan = plan;
  renderPreview(plan);
}

function selectEverythingShown() {
  const show = effShow();
  if (show === "noConfig") for (const u of noConfigShown()) eac.sel.set(entryKey(entryFromUser(u)), entryFromUser(u));
  else {
    for (const r of eacShown()) eac.sel.set(entryKey(entryFromRow(r)), entryFromRow(r));
    if (show === "all" && !eac.config) for (const u of noConfigShown()) eac.sel.set(entryKey(entryFromUser(u)), entryFromUser(u));
  }
  selectionChanged();
  renderEacGroups();
}

$("#eacAction").replaceChildren(...ACTION_LIST.map((x) => el("option", { value: x.value, text: x.label })));
$("#eacAction").addEventListener("change", onActionChange);
$("#eacTarget").addEventListener("change", () => { renderTargetHelp(); selectionChanged(); });
$("#eacTargetId").addEventListener("input", () => { renderTargetHelp(); selectionChanged(); });
$("#eacSelShown").addEventListener("click", selectEverythingShown);
$("#eacSelClear").addEventListener("click", () => { eac.sel = new Map(); selectionChanged(); renderEacGroups(); });
$("#eacPasteGo").addEventListener("click", findPasted);
$("#eacPreview").addEventListener("click", runPreview);
selectionChanged();

connect();
startLiveReload();
adder.init();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  let manifestVersion = "";
  try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", {
    href: issueUrl({ kind, tool: FEEDBACK_TOOLS.eac, version }), target: "_blank", rel: "noopener noreferrer", text,
  });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
