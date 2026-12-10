// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { listPsgs, takeSnapshot, validateSnapshot } from "./compare-groups-read.js";
import { toCsv } from "../../shared/csv.js";
import { compareSnapshots, toRows, shownRows, showCounts, narrowOptions, narrowKind, tabCount, showLabel, areaSummary, powerfulAccess, extraOf, cellInfo, mutedIntro, reportModel, summaryInfo, statusText, groupStatus, tabDiffText, changeClearsResults, sameGroupOnBothSides, SAME_GROUP_NOTE, connectFailureText, SECTION_TITLES, SECTION_HELP, FLAG_LABELS, HIGH_RISK_DOES, NARROW_WORDS, SHOW_MODES, PART_SETS, PART_SETS_HELP, PART_MUTED } from "./compare-groups-logic.js";
import { buildReport, reportFileText, REPORT_CSS } from "./compare-groups-report.js";
import { matchPsgs } from "../../shared/pick.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const MAX_ROWS = 2000; // rows drawn per list; downloads have everything
const RISKS_SHOWN = 5; // powerful items shown per group before "Show more"
const SEARCH_DELAY = 120; // ms to wait after typing before the lists redraw
const REPORT_BIG = 3000; // a report with more differences than this warns before the print view is built
const OPEN_BELOW = 60; // a grouped list with this many rows or fewer starts expanded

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
  api: null,
  org: null,
  psgs: [],
  sides: { a: { psgId: "", snapshot: null, fileName: null }, b: { psgId: "", snapshot: null, fileName: null } },
  result: null,
  tab: "overview",
  show: "diff", // which rows a list shows (kept when switching tabs); see filterRows in compare-groups-logic.js
  narrow: "", // the list's own narrowing: object, type or right (reset when switching tabs)
  powerful: false, // "Powerful only" (reset when switching tabs)
  showApi: false,
  search: "", // kept when switching tabs
  allRisks: { a: false, b: false }, // per group: all system permission lines shown?
  fieldMode: "auto", // grouped Fields list: auto (by length), all open, all closed
  toggled: new Set(), // objects the user flipped from that default
  sort: {}, // per list: { col, dir } where dir is "asc" or "desc"; no entry = the default order
};
let searchTimer = 0; // the pending redraw after typing in the search box (cancelled when the results go away)

const nameOf = (side) => {
  const s = state.result?.[side] || state.sides[side].snapshot;
  return s ? s.psg.label || s.psg.developerName : side.toUpperCase();
};

/** Show a plain message in the error box. Raw text (from Salesforce, a file, the browser) goes in a folded "Technical details". */
function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw && raw !== msg) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}

/** Show a failure: messages already in plain words (marked `plain`, or a 401 from sfconn.js) as they are, anything else under a plain sentence. */
function showFailure(e) {
  if (e?.plain) showError(e.message);
  else if (e?.status === 401) showError(e.message, e.detail);
  else showError("Something went wrong while reading from the org. Try again. If it keeps happening, check that your user can see permission sets in Setup.", e?.message);
}

// compare-groups-read.js reports these texts before each step; the page turns them into "Step n of 5".
const STEPS = [
  ["Reading the group", "reading the group"],
  ["Reading component permission sets", "reading the permission sets inside it"],
  ["Reading permissions", "reading its permissions"],
  ["Checking what muting takes away", "checking what muting takes away"],
  ["Putting it together", "comparing the two groups"],
];

/** Show or hide the progress area. `fraction` is 0..1 for the bar. */
function setProgress(text, fraction = 0) {
  $("#progressBox").hidden = !text;
  $("#progress").textContent = text || "";
  $("#pfill").style.width = `${Math.round(Math.max(0.04, Math.min(1, fraction)) * 100)}%`;
}

// ---------- connecting ----------

function orgKind(o) {
  if (o.isSandbox) return ["Sandbox", "sbx"]; // "sbx" is only the CSS class
  if (/developer|trial/i.test(o.edition || "")) return [o.edition, "sbx"]; // e.g. "Developer Edition"
  return ["Production", "prod"];
}

function showOrg(o, host, via) {
  const [kind, cls] = orgKind(o);
  $("#org").replaceChildren(...[
    el("strong", { text: o.name || o.id }), " ",
    el("span", { class: `badge ${cls}`, text: kind }),
    via ? el("span", { class: "badge demo", text: via }) : null,
    host ? el("span", { class: "host", text: host }) : null
  ].filter(Boolean));
  document.title = `Compare permission set groups – ${o.name || host}`;
}

async function connect() {
  if (DEMO) {
    $("#org").replaceChildren(el("span", { class: "badge demo", text: "Demo" }), " Made-up sample groups, no org connected");
    await loadDemo();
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
      $("#org").textContent = "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab, or compare two saved group files.";
      $$(".org-only").forEach((n) => (n.hidden = true));
      $(".files").open = true;
      return;
    }
    state.api = new SfApi(session);
    state.org = await readOrg(state.api, DEV ? "local dev server" : session.apiHost);
    showOrg(state.org, DEV ? "" : session.apiHost, DEV ? "Local dev server" : null);
  } catch (e) {
    $("#org").textContent = "Not connected";
    showError(connectFailureText("connect", e), e.message);
    return;
  }
  try {
    state.psgs = await listPsgs(state.api);
    if (!state.psgs.length) showError("This org has no permission set groups, or your user cannot see them.");
    combos.a.skipOpen = true;
    $("#input-a").focus();
  } catch (e) {
    if (e?.status === 401) $("#org").textContent = "Not connected";
    showError(connectFailureText("list", e), e.message);
  }
}

async function loadDemo() {
  const snaps = {};
  for (const side of ["a", "b"]) {
    const res = await fetch(`../../samples/sample_${side}.json`);
    snaps[side] = validateSnapshot(await res.json());
  }
  // The demo list lets the search box be tried; every pick loads one of the two samples.
  state.psgs = [snaps.a, snaps.b].map((s) => ({ id: s.psg.id, developerName: s.psg.developerName, label: s.psg.label, status: s.psg.status, demo: s }));
  for (const side of ["a", "b"]) pick(side, state.psgs[side === "a" ? 0 : 1], { quiet: true });
  await runCompare();
}

// ---------- group search box (one input, list opens under it) ----------

const combos = {};

function setupCombo(side) {
  const root = $(`.picker[data-side="${side}"]`);
  const input = $(".psg-input", root);
  const list = $(".psg-list", root);
  const c = (combos[side] = { input, list, items: [], active: -1 });

  c.open = () => {
    const chosen = state.psgs.find((p) => p.id === state.sides[side].psgId);
    // Text still equal to the chosen group: show the full list so another one can be picked.
    const text = chosen && input.value === chosen.label ? "" : input.value;
    const { items, total } = matchPsgs(state.psgs, text);
    c.items = items;
    c.active = items.length ? 0 : -1;
    const lis = items.map((p, i) => el("li", {
      role: "option", id: `${side}-opt-${i}`, "aria-selected": String(i === c.active),
      onmousedown: (e) => { e.preventDefault(); pick(side, p); },
      onmousemove: () => highlight(side, i),
    }, el("span", { class: "nm", text: p.label }),
       p.status !== "Updated" ? el("span", { class: "st", text: "Not up to date" }) : null,
       el("span", { class: "dev", text: p.developerName })));
    if (!items.length) lis.push(el("li", { class: "none", text: state.psgs.length ? "No group matches that name." : "No groups loaded yet." }));
    if (total > items.length) lis.push(el("li", { class: "none", text: `${total - items.length} more. Keep typing to narrow the list.` }));
    list.replaceChildren(...lis);
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    if (c.active >= 0) input.setAttribute("aria-activedescendant", `${side}-opt-0`);
  };
  c.close = () => {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };

  input.addEventListener("focus", () => {
    input.select();
    if (c.skipOpen) { c.skipOpen = false; return; } // automatic focus on load: leave the list closed
    c.open();
  });
  input.addEventListener("click", () => { if (list.hidden) c.open(); });
  input.addEventListener("input", c.open);
  input.addEventListener("blur", () => {
    c.close();
    // Leaving the box without picking puts the chosen group's name back.
    const chosen = state.psgs.find((p) => p.id === state.sides[side].psgId);
    input.value = chosen ? chosen.label : "";
  });
  input.addEventListener("keydown", (e) => {
    if (list.hidden && (e.key === "ArrowDown" || e.key === "ArrowUp")) { c.open(); e.preventDefault(); return; }
    if (e.key === "ArrowDown") { highlight(side, Math.min(c.active + 1, c.items.length - 1)); e.preventDefault(); }
    else if (e.key === "ArrowUp") { highlight(side, Math.max(c.active - 1, 0)); e.preventDefault(); }
    else if (e.key === "Enter" && !list.hidden && c.active >= 0) { pick(side, c.items[c.active]); e.preventDefault(); }
    else if (e.key === "Escape") c.close();
  });
}

function highlight(side, i) {
  const c = combos[side];
  if (i < 0) return;
  c.active = i;
  $$("li[role=option]", c.list).forEach((li, j) => li.setAttribute("aria-selected", String(j === i)));
  const li = document.getElementById(`${side}-opt-${i}`);
  if (li) { li.scrollIntoView({ block: "nearest" }); c.input.setAttribute("aria-activedescendant", li.id); }
}

/** Any change to either side clears the shown results, so nothing stale is visible or exportable. */
function clearResults() {
  clearTimeout(searchTimer);
  state.result = null;
  state.tab = "overview";
  state.allRisks = { a: false, b: false };
  state.toggled = new Set();
  state.sort = {};
  resetFilters();
  $("#results").hidden = true;
  $("#warnAlert").hidden = true;
  $("#notesPanel").hidden = true;
  $("#notes").replaceChildren();
  $("#extraTable").replaceChildren();
  $("#riskGroups").replaceChildren();
  $("#verdict").textContent = "";
  $("#verdictNote").textContent = "";
}

/** Run `change` on one side; clear the results if it really changed that side. */
function changeSide(side, change) {
  const before = { ...state.sides[side] };
  change();
  if (changeClearsResults(!!state.result, before, state.sides[side])) clearResults();
}

function pick(side, p, { quiet = false } = {}) {
  const s = state.sides[side];
  const before = { ...s };
  s.psgId = p.id;
  s.groupName = p.developerName || p.label || "";
  s.snapshot = p.demo || null; // a new pick means a fresh read (demo: the sample)
  s.fileName = null;
  if (changeClearsResults(!!state.result, before, s)) clearResults();
  showError("");
  $(`.snap[data-side="${side}"]`).value = "";
  combos[side].input.value = p.label;
  combos[side].close();
  renderChosen(side);
  updateCompareButton();
  if (quiet) return;
  // Move on to the next empty box, or to Compare.
  if (side === "a" && !state.sides.b.psgId && !state.sides.b.fileName) combos.b.input.focus();
  else if (!$("#compare").disabled) $("#compare").focus();
}

function renderChosen(side) {
  const s = state.sides[side];
  const box = $(`.picker[data-side="${side}"] .chosen`);
  if (s.fileName && s.snapshot) {
    const o = s.snapshot.org;
    box.replaceChildren(
      "From saved group file: ", el("strong", { text: s.snapshot.psg.label }),
      el("div", { class: "sub", text: `${o ? o.name || o.id : "unknown org"} · saved ${s.snapshot.takenAt?.slice(0, 10) || "?"}` }),
      el("button", { class: "link", text: "Remove saved group file", onclick: () => clearSide(side) })
    );
  } else if (s.psgId) {
    const p = state.psgs.find((x) => x.id === s.psgId);
    box.replaceChildren(p && p.status !== "Updated" ? el("span", { class: "warn-text", text: groupStatus(p.status) }) : "");
  } else {
    box.replaceChildren();
  }
}

function clearSide(side) {
  changeSide(side, () => Object.assign(state.sides[side], { snapshot: null, fileName: null, psgId: "", groupName: "" }));
  showError("");
  $(`.snap[data-side="${side}"]`).value = "";
  combos[side].input.value = "";
  renderChosen(side);
  updateCompareButton();
}

function updateCompareButton() {
  const ready = ["a", "b"].every((k) => state.sides[k].snapshot || state.sides[k].psgId);
  $("#compare").disabled = !ready;
  $("#compareHint").hidden = ready;
}

for (const side of ["a", "b"]) setupCombo(side);

for (const input of $$(".snap")) {
  input.addEventListener("change", async (e) => {
    const side = input.dataset.side;
    const file = e.target.files[0];
    if (!file) return;
    try {
      const snap = validateSnapshot(JSON.parse(await file.text()));
      changeSide(side, () => Object.assign(state.sides[side], { snapshot: snap, fileName: file.name, psgId: "", groupName: "" }));
      combos[side].input.value = "";
      showError("");
    } catch (err) {
      showError(`${file.name} is not a group file saved by this tool. Pick a file made with Download → Save … to a file.`, err.message);
      input.value = "";
    }
    renderChosen(side);
    updateCompareButton();
  });
}

// ---------- comparing ----------

/** The org and group API name each side points at, before anything is read. */
function sideIdentity(side) {
  const s = state.sides[side];
  if (s.fileName && s.snapshot) return { org: s.snapshot.org, developerName: s.snapshot.psg.developerName, live: false };
  return { org: state.org, developerName: s.groupName, live: true };
}

function sameGroupPicked() {
  return sameGroupOnBothSides(sideIdentity("a"), sideIdentity("b"));
}

async function runCompare() {
  showError("");
  $("#compare").disabled = true;
  try {
    if (sameGroupPicked()) {
      clearResults();
      setProgress("");
      showError(SAME_GROUP_NOTE);
      return;
    }
    // Read both groups at the same time, again on every Compare, so the result reflects the org now.
    const reading = ["a", "b"].filter((side) => !(state.sides[side].fileName || DEMO));
    const at = Object.fromEntries(reading.map((side) => [side, 0])); // step each group is on (0 = not started)
    const show = () => {
      const n = Math.max(1, Math.min(...Object.values(at)));
      const done = Object.values(at).reduce((x, y) => x + Math.max(0, y - 1), 0) / (reading.length * STEPS.length);
      setProgress(`Step ${Math.min(n, STEPS.length)} of ${STEPS.length}: ${STEPS[Math.min(n, STEPS.length) - 1][1]}…`, done);
    };
    if (reading.length) { setProgress("Starting…", 0); }
    await Promise.all(reading.map(async (side) => {
      const s = state.sides[side];
      if (!s.psgId) throw Object.assign(new Error("Choose both groups first."), { plain: true });
      s.snapshot = await takeSnapshot(state.api, s.psgId, {
        org: state.org,
        progress: (t) => {
          const i = STEPS.findIndex(([text]) => text === t);
          if (i >= 0) at[side] = i + 1;
          show();
        },
      });
      at[side] = STEPS.length + 1;
    }));
    state.result = compareSnapshots(state.sides.a.snapshot, state.sides.b.snapshot);
    state.tab = "overview";
    resetFilters();
    state.allRisks = { a: false, b: false };
    state.fieldMode = "auto";
    state.toggled = new Set();
    state.sort = {};
    if (reading.length) {
      // Show the last step with a full bar for a moment before the result replaces it.
      setProgress(`Step ${STEPS.length} of ${STEPS.length}: ${STEPS[STEPS.length - 1][1]}…`, 1);
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    setProgress("");
    renderResult();
  } catch (e) {
    setProgress("");
    showFailure(e);
  } finally {
    updateCompareButton();
  }
}

$("#compare").addEventListener("click", runCompare);

// ---------- results ----------

const TAB_ORDER = ["overview", "userPermissions", "objectPermissions", "fieldPermissions", "setupAccess", "tabs", "components"];

const num = (n) => n.toLocaleString("en-US");

function who(side) {
  const s = state.result[side];
  const a = s.assignments;
  return [
    el("div", { class: "who-name", text: s.psg.label || s.psg.developerName }),
    el("div", { class: "who-sub", text: a ? `${a.active} active user${a.active === 1 ? "" : "s"} assigned` : "" }),
  ];
}

/** The filters the lists and the CSV share. */
const filters = () => ({ show: state.show, search: state.search, narrow: state.narrow, powerful: state.powerful });

function resetFilters() {
  state.show = "diff";
  state.search = "";
  state.narrow = "";
  state.powerful = false;
  $("#search").value = "";
}

function renderResult() {
  const r = state.result;
  $("#results").hidden = false;
  $("#whoA").replaceChildren(...who("a"));
  $("#whoB").replaceChildren(...who("b"));
  const verdict = r.highlights.find((h) => h.kind === "verdict");
  $("#verdict").textContent = verdict?.text || "";
  $("#verdict").className = `verdict ${verdict?.level || ""}`;
  $("#verdictNote").textContent = verdict?.detail || "";
  $("#saveA").textContent = `Save ${r.a.psg.label || "first group"} to a file`;
  $("#saveB").textContent = `Save ${r.b.psg.label || "second group"} to a file`;

  renderExtra();
  renderRisks();

  const notes = r.highlights.filter((h) => h.kind === "note");
  $("#notesPanel").hidden = !notes.length;
  $("#notesTitle").textContent = `Notes (${notes.length})`;
  $("#warnAlert").hidden = !notes.some((h) => h.level === "warn");
  $("#notes").replaceChildren(...notes.map((h) => el("li", { class: h.level, text: h.text })));

  renderTabs();
  renderTable();
  $("#results").scrollIntoView({ behavior: "smooth", block: "start" });
}

/** "What each group has extra": Area | first group | second group. Each side's box opens that list, filtered to exactly those rows. */
function renderExtra() {
  const A = nameOf("a");
  const B = nameOf("b");
  const head = el("tr", {}, el("th", { scope: "col", text: "Area" }),
    el("th", { scope: "col", class: "who-a" }, el("span", { class: "dot a" }), A),
    el("th", { scope: "col", class: "who-b" }, el("span", { class: "dot b" }), B));
  const areas = areaSummary(state.result);
  const firstInside = areas.findIndex((x) => !x.counted);
  const rows = areas.map((area, index) => {
    const open = (side) => goTo(area.key, { show: side, narrow: area.narrow });
    const areaCell = el("th", { scope: "row", class: "area" },
      el("div", { class: "area-name", text: area.title }),
      el("div", { class: "sub", title: `${A} ${num(area.totals.a)}, ${B} ${num(area.totals.b)}`, text: `${num(area.totals.a)} vs ${num(area.totals.b)}` }),
      area.same ? el("div", { class: "same", text: "✓ Same in both" }) : null,
      area.neither ? el("button", {
        class: "link neither", "aria-label": `${area.title}: ${num(area.neither)} set up differently. Show them`,
        text: `${num(area.neither)} set up differently`, onclick: () => goTo(area.key, { show: "neither", narrow: area.narrow }),
      }) : null,
      area.counted ? null : el("div", { class: "sub", text: "Not counted in the sentence above." }));
    const cell = (side) => {
      const c = area[side];
      const name = side === "a" ? A : B;
      const info = cellInfo(area, side, name);
      const who = el("span", { class: `extra-who who-${side}`, text: name });
      const removed = area.part === "muted"; // removed by muting: those people have less, so no side colour
      const tone = removed ? "lost" : side;
      if (!c.count) return el("td", { class: `extra ${tone} none` }, who, el("span", { class: "quiet", text: info.empty }));
      return el("td", { class: `extra ${tone}` }, el("button", {
        class: "extra-btn", "aria-label": info.label, onclick: () => open(side),
      }, who, el("b", { class: "extra-n", text: info.headline }),
      el("span", { class: "extra-list" }, c.items.map((i) => el("span", { class: `extra-item${i.powerful ? " power" : ""}`, text: i.text }))),
      c.more ? el("span", { class: "extra-more", text: `and ${num(c.more)} more` }) : null));
    };
    return el("tr", { class: area.counted ? "" : `inside${index === firstInside ? " first" : ""}` }, areaCell, cell("a"), cell("b"));
  });
  $("#extraTable").replaceChildren(el("table", { class: "extra-table" }, el("thead", {}, head), el("tbody", {}, rows)));
}

/** "Powerful access that only one group has": a block per group that has some, then one quiet line for the rest. */
function renderRisks() {
  const p = powerfulAccess(state.result);
  const blocks = ["a", "b"].map((side) => {
    const g = p[side];
    if (!g.items.length) return null;
    const open = state.allRisks[side];
    const shown = open ? g.items : g.items.slice(0, RISKS_SHOWN);
    const hidden = g.items.length - RISKS_SHOWN;
    const items = shown.map((i) => el("li", {},
      el("b", { text: i.name }), " ", i.does,
      i.link ? [" ", el("button", {
        class: "link", text: "Show these objects", "aria-label": `Show the ${num(i.count)} ${i.count === 1 ? "object" : "objects"} in the Objects list`,
        onclick: () => goTo("objectPermissions", i.link),
      })] : null));
    return el("section", { class: "risk-group" },
      el("h3", { class: `risk-head who-${side}`, text: `Only ${g.name} has:` }),
      el("ul", { class: "risks" }, ...items),
      hidden > 0 ? el("button", {
        class: "link more-risks", "data-side": side,
        text: open ? "Show fewer" : `Show ${num(hidden)} more`,
        onclick: () => {
          state.allRisks[side] = !open;
          renderRisks();
          $$("button.more-risks").find((b) => b.dataset.side === side)?.focus();
        },
      }) : null);
  });
  $("#riskGroups").replaceChildren(...[...blocks, p.quiet ? el("p", { class: "quiet-line", text: p.quiet }) : null].filter(Boolean));
}

/** Open a list from the panels above it: only the given rows, nothing else narrowed, and scroll to it. */
function goTo(k, { show, narrow = "" }) {
  state.tab = k;
  state.show = show;
  state.search = "";
  state.narrow = narrow;
  state.powerful = false;
  state.fieldMode = "auto";
  state.toggled = new Set();
  $("#search").value = "";
  renderTabs();
  renderTable();
  $("#detail").scrollIntoView({ behavior: "smooth", block: "start" });
}

/** Switch tab by hand: the search and the Show choice stay, the narrowing and "Powerful only" start again. */
function openTab(k) {
  state.tab = k;
  state.narrow = "";
  state.powerful = false;
  state.fieldMode = "auto";
  state.toggled = new Set();
  renderTabs();
  renderTable();
}

function renderTabs() {
  const r = state.result;
  const searching = !!state.search.trim();
  $("#tabs").replaceChildren(...TAB_ORDER.map((k) => {
    const n = k === "overview" ? 0 : tabCount(r, k, { show: state.show, search: state.search });
    const word = searching ? `${num(n)} ${n === 1 ? "match" : "matches"}` : `${num(n)} ${n === 1 ? "difference" : "differences"}`;
    return el("button", { role: "tab", "aria-selected": String(state.tab === k), "aria-label": k === "overview" ? null : `${SECTION_TITLES[k]}, ${word}`, onclick: () => openTab(k) },
      SECTION_TITLES[k], k === "overview" ? null : el("span", { class: `n${n ? "" : " zero"}`, title: word, text: String(n) }));
  }));
  $("#help").textContent = SECTION_HELP[state.tab] || "";
}

/** The Show choice, the narrow select and "Powerful only" for the open tab; Summary has the search only. */
function renderControls() {
  const k = state.tab;
  const plain = k === "overview";
  $("#showWrap").hidden = plain;
  $("#powerWrap").hidden = plain || !(k === "userPermissions" || k === "objectPermissions");
  const kind = plain ? null : narrowKind(k);
  const rows = state.result.sections[k];
  if (!plain) {
    const counts = showCounts(rows, k, { search: state.search, narrow: state.narrow, powerful: state.powerful });
    const modes = [...SHOW_MODES, ...(counts.neither || state.show === "neither" ? ["neither"] : [])];
    $("#showSel").replaceChildren(...modes.map((m) => el("option", { value: m, text: `${showLabel(m, k, nameOf("a"), nameOf("b"))} (${num(counts[m])})` })));
    $("#showSel").value = state.show;
  }
  const opts = kind ? narrowOptions(rows, k, { show: state.show, search: state.search, powerful: state.powerful, narrow: state.narrow }) : [];
  $("#narrowWrap").hidden = !kind || (!opts.length && !state.narrow);
  if (kind) {
    $("#narrowLabel").textContent = NARROW_WORDS[kind][0];
    $("#narrowSel").replaceChildren(el("option", { value: "", text: NARROW_WORDS[kind][1] }), ...opts.map((o) => el("option", { value: o.value, text: `${o.label} (${num(o.count)})` })));
    $("#narrowSel").value = state.narrow;
  }
  $("#powerOnly").checked = state.powerful;
}

// ---------- the list ----------

const YES = "✓";
const NO = "—";
const NONE = "No access";

function statusChip(r) {
  if (r.status === "same") return el("span", { class: "chip same", text: "Same" });
  const tabText = tabDiffText(r, nameOf("a"), nameOf("b"));
  if (tabText) return el("span", { class: "chip d", text: tabText });
  if (r.status === "differ" && r.more) {
    return el("span", { class: `chip d more-${r.more}`, text: `Different: ${nameOf(r.more)} has more` });
  }
  const cls = { onlyA: "a", onlyB: "b", differ: "d" }[r.status];
  return el("span", { class: `chip ${cls}`, text: statusText(r.status, nameOf("a"), nameOf("b")) });
}

function itemCell(r) {
  return el("td", { class: "item" },
    el("span", { text: r.label }),
    r.highRisk ? el("span", { class: "risk-tag", text: "Powerful" }) : null,
    r.highRisk && HIGH_RISK_DOES[r.key] ? el("div", { class: "does", text: HIGH_RISK_DOES[r.key] }) : null,
    state.showApi && r.key ? el("div", { class: "api", text: r.key }) : null);
}

/** Summary tab first cell: the row name and, for a row that differs, a label (who has more, or "Different"; none on Name, API name and Description). The label is real text set apart by a space; it lines up at the right and wraps under the name when narrow. */
function summaryItemCell(r) {
  const { text, side } = summaryInfo(r, nameOf("a"), nameOf("b"));
  if (!text) return el("td", { class: "item", text: r.label });
  return el("td", { class: "item" },
    el("div", { class: "sumitem" }, el("span", { text: r.label }), " ", el("span", { class: `chip d${side ? ` more-${side}` : ""}`, text })));
}

/**
 * One value cell. `sub` is secondary text such as "needs Salesforce license". `none` is the text for "not in this group": "—" for yes/no columns,
 * "No access" where rights or settings are shown. `mark` ({ side, tint, extra, bold }) tints the cell of the group that has extra
 * (never the only sign: the Difference column says it too) and, for Objects and Fields, prints the extra rights in bold.
 */
function access(v, sub = "", none = NO, mark = null) {
  const extra = sub ? el("span", { class: "sub", text: ` · ${sub}` }) : null;
  const tint = mark?.tint ? ` x-${mark.side}` : "";
  const bold = (text) => (mark?.tint && mark.bold ? el("span", { class: `xr xr-${mark.side}`, text }) : text);
  if (v === null || v === false || v === undefined || (Array.isArray(v) && !v.length) || v === "No access") {
    return el("td", { class: `no${tint}`, text: none });
  }
  if (v === true) return el("td", { class: `yes${tint}`, text: YES });
  if (Array.isArray(v)) {
    const parts = v.flatMap((f, i) => {
      const word = FLAG_LABELS[f] || f;
      const isExtra = mark?.tint && (mark.extra || []).includes(f);
      return [i ? ", " : null, isExtra ? el("span", { class: `xr xr-${mark.side}`, text: word }) : word];
    });
    return el("td", { class: tint.trim() }, ...parts);
  }
  return el("td", { class: `${/^Removed|removed$/.test(v) ? "removed" : ""}${tint}`.trim() }, bold(String(v)), extra);
}

/** The `mark` for one side of a row: tinted when `extraOf` says that group has extra. */
function markOf(r, side, bold = false) {
  // Removed by muting: those people have less, so the row is not tinted as "has extra".
  return { side, tint: r.part !== "muted" && extraOf(state.tab, r)[side], extra: side === "a" ? r.aExtra : r.bExtra, bold };
}

function diffCell(r) {
  const parts = [];
  const words = (list) => list.map((f) => FLAG_LABELS[f] || f).join(", ");
  if (r.aExtra?.length) parts.push(el("div", { class: "extra-a", text: `Only ${nameOf("a")}: ${words(r.aExtra)}` }));
  if (r.bExtra?.length) parts.push(el("div", { class: "extra-b", text: `Only ${nameOf("b")}: ${words(r.bExtra)}` }));
  return el("td", { class: "diff" }, parts.length ? parts : statusChip(r));
}

const diffTd = (r) => el("td", { class: "diff" }, statusChip(r));
const blank = (v) => (v === "" || v === null || v === undefined ? "—" : String(v));

/** Column heads ({ id, node }; no id = not sortable) and a row builder for the list on screen. `part` is "sets" or "muted" for What's inside. */
function columns(part) {
  const A = nameOf("a");
  const B = nameOf("b");
  const h = (id, node) => ({ id, node });
  const dotA = () => el("span", {}, el("span", { class: "dot a" }), A);
  const dotB = () => el("span", {}, el("span", { class: "dot b" }), B);
  const headA = h("a", dotA());
  const headB = h("b", dotB());
  const diff = h("diff", "Difference");
  const legacy = state.result.mutedLegacy;
  switch (state.tab) {
    case "overview":
      return { head: [h(null, ""), h(null, dotA()), h(null, dotB())], row: (r) => [summaryItemCell(r), el("td", { text: blank(r.a) }), el("td", { text: blank(r.b) })] };
    case "objectPermissions":
      return { head: [h("item", "Object"), headA, headB, diff], row: (r) => [itemCell(r), access(r.a, "", NONE, markOf(r, "a")), access(r.b, "", NONE, markOf(r, "b")), diffCell(r)] };
    case "fieldPermissions": // grouped under object headers, so no Object column
      return { head: [h("item", "Field"), headA, headB, diff], row: (r) => [itemCell(r), access(r.a, "", NONE, markOf(r, "a", true)), access(r.b, "", NONE, markOf(r, "b", true)), diffTd(r)] };
    case "setupAccess":
      return { head: [h("type", "Type"), h("item", "Name"), headA, headB, diff], row: (r) => [el("td", { class: "grp", text: r.group }), itemCell(r), access(r.a, "", NO, markOf(r, "a")), access(r.b, "", NO, markOf(r, "b")), diffTd(r)] };
    case "components":
      if (part === "muted") {
        const may = (side) => (legacy[side] ? "not confirmed, older saved file" : "");
        return { part, head: [h("type", "Type"), h("item", "Name"), headA, headB, diff], row: (r) => [el("td", { class: "grp", text: r.kind }), itemCell(r), access(r.a, may("a"), NO, markOf(r, "a")), access(r.b, may("b"), NO, markOf(r, "b")), diffTd(r)] };
      }
      return { part, head: [h("type", "Type"), h("item", "Permission set"), headA, headB, diff], row: (r) => [el("td", { class: "grp", text: r.group }), itemCell(r), access(r.a, r.aSub, NO, markOf(r, "a")), access(r.b, r.bSub, NO, markOf(r, "b")), diffTd(r)] };
    default:
      return state.tab === "tabs"
        ? { head: [h("item", "Tab"), headA, headB, diff], row: (r) => [itemCell(r), access(r.a, "", NONE, markOf(r, "a")), access(r.b, "", NONE, markOf(r, "b")), diffTd(r)] }
        : { head: [h("item", "Permission"), headA, headB, diff], row: (r) => [itemCell(r), access(r.a, "", NO, markOf(r, "a")), access(r.b, "", NO, markOf(r, "b")), diffTd(r)] };
  }
}

/** Header row. Sortable heads are buttons: click for A to Z, click again for Z to A. */
function headRow(spec) {
  const cur = state.sort[state.tab];
  return el("tr", {}, spec.head.map((c) => {
    if (!c.id) return el("th", {}, c.node);
    const on = cur && cur.col === c.id;
    const key = `${spec.part || ""}:${c.id}`;
    return el("th", { "aria-sort": on ? (cur.dir === "desc" ? "descending" : "ascending") : "none" },
      el("button", {
        class: "sorthead", "data-key": key,
        title: on && cur.dir === "asc" ? "Sorted A to Z. Click to sort Z to A" : "Click to sort A to Z",
        onclick: () => {
          state.sort[state.tab] = { col: c.id, dir: on && cur.dir === "asc" ? "desc" : "asc" };
          renderTable();
          $$("button.sorthead").find((b) => b.dataset.key === key)?.focus();
        },
      }, c.node, on
        ? el("span", { class: "sortarrow", "aria-hidden": "true", text: cur.dir === "desc" ? "▼" : "▲" })
        // Not sorted yet: always show small up and down triangles so the heading looks sortable.
        : el("span", { class: "sortarrow neutral", "aria-hidden": "true" },
          el("span", { text: "▲" }), el("span", { text: "▼" }))));
  }));
}

/** Rows of the open list as shown: the filters and the sort applied (the same rows the "This list" CSV holds). */
function visibleRows() {
  return shownRows(state.result.sections[state.tab], state.tab, filters(), state.sort[state.tab], nameOf("a"), nameOf("b"));
}

/** Is any filter on that changes what the list shows, other than the default "All differences"? */
function filtersOn() {
  return !!(state.search.trim() || state.narrow || state.powerful || (state.tab !== "overview" && state.show !== "diff" && state.show !== "all"));
}

function clearFilters() {
  resetFilters();
  renderTabs();
  renderTable();
}

/** Which filters are on, in words, for an empty list. */
function filterWords() {
  const bits = [];
  if (state.tab !== "overview") bits.push(`Show: ${showLabel(state.show, state.tab, nameOf("a"), nameOf("b"))}`);
  if (state.search.trim()) bits.push(`search “${state.search.trim()}”`);
  const kind = narrowKind(state.tab);
  if (state.narrow && kind) {
    const o = narrowOptions(state.result.sections[state.tab], state.tab, filters()).find((x) => x.value === state.narrow);
    bits.push(`${NARROW_WORDS[kind][0]}: ${o ? o.label : state.narrow}`);
  }
  if (state.powerful) bits.push("Powerful only");
  return bits;
}

/** What to say when a list is empty: which filters are on, and a way to clear them. */
function emptyNode(total) {
  const only = state.tab !== "overview" && state.show === "diff" && !state.search.trim() && !state.narrow && !state.powerful;
  if (only && total) return el("div", { class: "empty" }, `No differences: all ${num(total)} items are the same in both groups. Choose “Everything” under Show to see them.`);
  if (!total) return el("div", { class: "empty", text: "Nothing here." });
  return el("div", { class: "empty" }, `Nothing to show with these filters (${filterWords().join("; ")}). `, el("button", { class: "link", text: "Clear filters", onclick: clearFilters }));
}

function plainTable(spec, rows) {
  const body = rows.slice(0, MAX_ROWS).map((r) => el("tr", { class: r.part === "muted" ? `${r.status} muted` : r.status }, spec.row(r)));
  const parts = [el("table", {}, el("thead", {}, headRow(spec)), el("tbody", {}, body))];
  if (rows.length > MAX_ROWS) {
    parts.push(el("div", { class: "more", text: `Showing the first ${MAX_ROWS.toLocaleString("en-US")} of ${rows.length.toLocaleString("en-US")}. Search to narrow the list, or download it to see everything.` }));
  }
  return parts;
}

/** Fields: one collapsible block per object, with a count of differences in its header. */
function groupedTable(spec, rows) {
  const groups = [];
  for (const r of rows) {
    const name = r.group || "Other";
    if (!groups.length || groups.at(-1).name !== name) groups.push({ name, rows: [] });
    groups.at(-1).rows.push(r);
  }
  // Searching opens every object so matches are visible; otherwise the default depends on length.
  const base = state.search.trim() ? true : state.fieldMode === "all" ? true : state.fieldMode === "none" ? false : rows.length <= OPEN_BELOW;
  let budget = MAX_ROWS;
  let cut = false;
  const num = (n) => n.toLocaleString("en-US");
  const bodies = groups.map((g) => {
    const open = base !== state.toggled.has(g.name);
    const diffs = g.rows.filter((x) => x.status !== "same").length;
    const d = `${num(diffs)} ${diffs === 1 ? "difference" : "differences"}`;
    const text = !diffs ? `${g.name} — ${num(g.rows.length)} ${g.rows.length === 1 ? "field" : "fields"}, all the same`
      : state.show === "diff" ? `${g.name} — ${d}` : `${g.name} — ${d} (of ${num(g.rows.length)} ${g.rows.length === 1 ? "field" : "fields"})`;
    const head = el("tr", { class: "objhead" }, el("td", { colspan: spec.head.length },
      el("button", {
        class: "grouphead", "aria-expanded": String(open), title: open ? "Collapse" : "Expand",
        onclick: () => { const y = window.scrollY; state.toggled.has(g.name) ? state.toggled.delete(g.name) : state.toggled.add(g.name); renderTable(); window.scrollTo(0, y); },
      }, el("span", { class: "arrow", text: open ? "▾" : "▸" }), text)));
    const shown = open ? g.rows.slice(0, Math.max(0, budget)) : [];
    budget -= shown.length;
    if (open && shown.length < g.rows.length) cut = true;
    return el("tbody", {}, head, shown.map((r) => el("tr", { class: r.status }, spec.row(r))));
  });
  const parts = [el("table", { class: "grouped" }, el("thead", {}, headRow(spec)), bodies)];
  if (cut) parts.push(el("div", { class: "more", text: `Showing the first ${num(MAX_ROWS)} rows. Collapse some objects, search, or download the list to see everything.` }));
  return parts;
}

function renderTable() {
  const wrap = $("#table");
  const all = state.result.sections[state.tab];
  $("#listTools").hidden = true;
  renderControls();
  const shown = visibleRows();
  $("#showing").textContent = `Showing ${num(shown.length)} of ${num(all.length)}`;
  $("#clearFilters").hidden = !filtersOn();
  $("#filterLine").hidden = state.tab === "overview" && !state.search.trim();
  if (state.tab === "components") {
    const sets = all.filter((r) => r.part === "sets");
    const muted = all.filter((r) => r.part === "muted");
    const part = (title, intro, list, which) => {
      const rows = shown.filter((r) => r.part === which);
      return [
        el("h3", { class: "parttitle", text: title }),
        intro ? el("p", { class: "hint", text: intro }) : null,
        ...(rows.length ? plainTable(columns(which), rows) : [el("div", { class: "empty small" }, list.length ? "Nothing here with the filters on." : "Nothing here.")]),
      ].filter(Boolean);
    };
    const intro = mutedIntro(state.result, nameOf("a"), nameOf("b"));
    wrap.replaceChildren(...part(PART_SETS, PART_SETS_HELP, sets, "sets"), ...(muted.length ? part(PART_MUTED, intro, muted, "muted") : []));
    return;
  }
  const rows = shown;
  if (!rows.length) {
    wrap.replaceChildren(emptyNode(all.length));
    return;
  }
  if (state.tab === "fieldPermissions") {
    $("#listTools").hidden = false;
    wrap.replaceChildren(...groupedTable(columns(), rows));
  } else {
    wrap.replaceChildren(...plainTable(columns(), rows));
  }
}

$("#expandAll").addEventListener("click", () => { state.fieldMode = "all"; state.toggled = new Set(); renderTable(); });
$("#collapseAll").addEventListener("click", () => { state.fieldMode = "none"; state.toggled = new Set(); renderTable(); });
$("#search").addEventListener("input", (e) => {
  state.search = e.target.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { if (state.result) { renderTabs(); renderTable(); } }, SEARCH_DELAY); // wait for a pause in typing
});
$("#showApi").addEventListener("change", (e) => { state.showApi = e.target.checked; renderTable(); });
$("#showSel").addEventListener("change", (e) => { state.show = e.target.value; renderTabs(); renderTable(); });
$("#narrowSel").addEventListener("change", (e) => { state.narrow = e.target.value; renderTable(); });
$("#powerOnly").addEventListener("change", (e) => { state.powerful = e.target.checked; renderTable(); });
$("#clearFilters").addEventListener("click", clearFilters);

// ---------- menus ----------

// Two menus (Export report, Download) are <details> elements. Opening one closes the other, a click outside closes both,
// and Escape closes the open one and puts focus back on its button.
const menus = () => $$("details.menu");

function closeMenus({ except = null, focus = false } = {}) {
  for (const m of menus()) {
    if (m === except || !m.open) continue;
    m.open = false;
    if (focus) $("summary", m).focus();
  }
}

for (const m of menus()) m.addEventListener("toggle", () => { if (m.open) closeMenus({ except: m }); });
document.addEventListener("click", (e) => { if (!e.target.closest("details.menu")) closeMenus(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && menus().some((m) => m.open)) { closeMenus({ focus: true }); e.preventDefault(); } });

// ---------- downloads ----------

function download(name, text, type) {
  // Close the menu and give focus back to its button first: the temporary link's own click would reach the document
  // handler above, which closes the menus without focus, and a menu that is already closed is skipped.
  closeMenus({ focus: true });
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const safe = (s) => String(s || "").replace(/[^\w.-]+/g, "_").slice(0, 60);
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");

function baseName() {
  const { a, b } = state.result;
  return `compare_${safe(a.psg.developerName)}_vs_${safe(b.psg.developerName)}_${stamp()}`;
}

// "This list" is exactly what is on screen (the Show choice, search, narrowing and sort applied; collapsed objects included).
$("#csvTab").addEventListener("click", () => download(`${baseName()}_${safe(SECTION_TITLES[state.tab])}.csv`,
  toCsv(toRows(state.result, state.tab, { ...filters(), sort: state.sort[state.tab] })), "text/csv"));
$("#csvDiff").addEventListener("click", () => download(`${baseName()}_differences.csv`, toCsv(toRows(state.result, null, { show: "diff", summary: false })), "text/csv"));
$("#csvAll").addEventListener("click", () => download(`${baseName()}_everything.csv`, toCsv(toRows(state.result)), "text/csv"));
for (const side of ["a", "b"]) {
  $(`#save${side.toUpperCase()}`).addEventListener("click", () => {
    const s = state.result[side];
    download(`psg_${safe(s.psg.developerName)}_${safe(s.org?.name)}_${stamp()}.json`, JSON.stringify(s, null, 2), "application/json");
  });
}

// ---------- the report ----------

/** What the report says: the whole comparison (never the page's filters), with dates in this browser's time zone. */
function currentReportModel() {
  let timeZone = "UTC";
  try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { /* keep UTC */ }
  return reportModel(state.result, { now: new Date(), timeZone, fromFile: { a: !!state.sides.a.fileName, b: !!state.sides.b.fileName } });
}

/** Print or save as PDF: the report is built into a box on this page, only that box prints, and it is taken away afterwards. */
async function printReport() {
  closeMenus({ focus: true });
  const host = $("#reportHost");
  const note = $("#reportNote");
  const title = document.title;
  const model = currentReportModel();
  if (model.differences > REPORT_BIG) {
    // A made-up pair with 4,200 differences took about 5 seconds to turn into a PDF, so say so before starting.
    note.textContent = `This report has ${num(model.differences)} differences, so the print view can take several seconds to appear.`;
    note.hidden = false;
    await new Promise((resolve) => setTimeout(resolve, 60)); // let the line show first
  }
  let style = $("#reportStyle");
  if (!style) { style = el("style", { id: "reportStyle" }); style.textContent = REPORT_CSS; document.head.append(style); }
  host.replaceChildren(buildReport(document, model));
  const done = () => {
    window.removeEventListener("afterprint", done);
    host.replaceChildren();
    note.hidden = true;
    document.body.classList.remove("print-report");
    document.title = title;
    if (document.activeElement === document.body || !document.activeElement) $("summary", $(".report-menu")).focus(); // back on the button, as after Escape
  };
  window.addEventListener("afterprint", done);
  document.title = baseName(); // the name the print dialog suggests for the PDF
  document.body.classList.add("print-report");
  window.print();
}

/** The report as one web page file to send or keep. */
function saveReportFile() {
  const doc = document.implementation.createHTMLDocument("");
  download(`${baseName()}.html`, reportFileText(doc, currentReportModel()), "text/html");
}

$("#reportPrint").addEventListener("click", printReport);
$("#reportHtml").addEventListener("click", saveReportFile);

connect();
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  let manifestVersion = "";
  try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", {
    href: issueUrl({ kind, tool: FEEDBACK_TOOLS.psg, version }), target: "_blank", rel: "noopener noreferrer", text,
  });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
