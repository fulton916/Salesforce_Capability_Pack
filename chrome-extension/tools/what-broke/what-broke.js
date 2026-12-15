// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, isSalesforceHost } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { toCsv } from "../../shared/csv.js";
import { showOrg, showDemoOrg } from "../../shared/org-line.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import {
  PERIODS, DEFAULT_PERIOD, MAX_GROUPS_SHOWN, timeZoneName, periodBounds, answerLines, sectionHeadline, sectionTone, toneLabel, groupWhen,
  summaryText, sectionCsv, sectionNotes, pageNotes, csvFileName, csvButtonNote, versionInfo, readAtText, nf,
} from "./what-broke-logic.js";
import { runSections } from "./what-broke-read.js";
import { createConnector } from "./what-broke-connect.js";
import { SECTIONS } from "./what-broke-sections.js";
import { demoApi, DEMO_KINDS, DEMO_HINTS } from "./what-broke-demo.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const TZ = timeZoneName();
// The host the "Open in Setup" links go to: only a Salesforce host from ?host=. No links in the demo.
const LINK_HOST = !DEMO && HOST && isSalesforceHost(HOST) ? HOST : null;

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
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}

let manifestVersion = "";
try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }

// Kept in memory for this page only.
const state = {
  orgName: "", orgKnown: false, bounds: null, readAt: null, run: 0, reading: false,
  version: null, // what the read of the API version list found: null (no reading), {pending: true} or {failed, login, version}
  states: new Map(), // section id -> {status, result?, problem?}
  open: new Set(), // details the person opened, so a redraw keeps them open
  shown: new Map(), // section id -> how many lines are drawn
  demoKind: DEMO ? (DEMO_KINDS.some((k) => k.value === params.get("demo")) ? params.get("demo") : "failures") : "",
};

function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}

// ---------- drawing ----------

function remember(key, details) {
  details.addEventListener("toggle", () => { if (details.open) state.open.add(key); else state.open.delete(key); });
  details.open = state.open.has(key);
  return details;
}

function groupItem(g) {
  return el("li", {},
    el("div", { class: "gtitle", text: g.title }),
    groupWhen(g, TZ) ? el("div", { class: "gwhen", text: groupWhen(g, TZ) }) : null,
    el("dl", { class: "facts" }, g.lines.map(([k, v]) => [el("dt", { text: k }), el("dd", { text: String(v) })])));
}

function drawGroups(section, groups) {
  const limit = state.shown.get(section.id) || MAX_GROUPS_SHOWN;
  const list = el("ul", { class: "groups" }, groups.slice(0, limit).map(groupItem));
  const more = groups.length > limit
    ? el("button", { type: "button", text: `Show all ${nf(groups.length)} lines`, onclick: () => { state.shown.set(section.id, groups.length); drawSection(section); } })
    : null;
  return [list, more];
}

function drawSection(section) {
  const st = state.states.get(section.id) || { status: "pending" };
  const vi = vinfo();
  const tone = sectionTone(st, vi);
  const r = st.status === "ok" ? st.result : null;
  let node = document.getElementById(`sec-${section.id}`);
  if (!node) {
    node = el("section", { class: "panel wb", id: `sec-${section.id}`, "aria-labelledby": `h-${section.id}` });
    $("#sections").append(node);
  }
  node.dataset.tone = tone;
  node.dataset.kind = section.kind === "attention" ? "attention" : "failed";
  node.setAttribute("aria-busy", String(tone === "pending"));
  const body = [];
  body.push(el("div", { class: "wb-head" },
    el("h2", { id: `h-${section.id}`, text: section.title }),
    el("span", { class: "tone", text: toneLabel(section, tone, st) }),
    r ? el("span", { class: "count", text: `${nf(r.things)} ${r.things === 1 ? section.noun[0] : section.noun[1]}` }) : null));
  body.push(el("p", { class: "wb-headline", text: sectionHeadline(section, st, vi) }));
  if (st.status === "unreadable" || st.status === "login") {
    // The words and the colour say "not checked": this is never shown as clean.
    body.push(el("div", { class: "wb-problem" }, st.problem?.raw ? el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: st.problem.raw })) : null));
  }
  if (r) {
    for (const c of pageNotes(st)) body.push(el("p", { class: "cap", text: c }));
    for (const c of r.caveats || []) body.push(el("p", { class: "hint", text: c }));
    if (!r.groups.length && tone !== "partial") body.push(el("p", { class: "wb-checked", text: section.checked }));
    if (r.groups.length) {
      const d = remember(`${section.id}:details`, el("details", { class: "fold" }, el("summary", { text: `Show the details (${nf(r.groups.length)} ${r.groups.length === 1 ? "line" : "lines"})` })));
      d.append(...drawGroups(section, r.groups).filter(Boolean));
      if (r.info.length) d.append(el("ul", { class: "notes" }, r.info.map((t) => el("li", { text: t }))));
      body.push(d);
    }
  } else if (st.status === "unreadable" || st.status === "login") {
    body.push(el("p", { class: "wb-checked", text: `What we tried to check: ${section.checked.replace(/^We checked /, "")}` }));
  }
  if (section.cannotSee?.length) {
    const d = remember(`${section.id}:cannot`, el("details", { class: "fold" }, el("summary", { text: "What this cannot see" })));
    d.append(el("ul", { class: "notes" }, section.cannotSee.map((t) => el("li", { text: t }))));
    body.push(d);
  }
  const actions = [];
  if (LINK_HOST && section.setupPath) actions.push(el("a", { href: `https://${LINK_HOST}${section.setupPath}`, target: "_blank", rel: "noopener noreferrer", text: section.setupLabel }));
  const extra = extraNotes();
  const hasFile = !!(r && (r.csvRows.length || sectionNotes(st, extra).length));
  actions.push(el("button", { type: "button", text: "Download CSV for Excel", disabled: !hasFile, onclick: () => downloadCsv(section) }));
  const partial = hasFile ? csvButtonNote(st, extra) : "";
  if (partial) actions.push(el("span", { class: "hint warn-text csv-note", text: partial }));
  body.push(el("div", { class: "wb-actions" }, actions));
  node.replaceChildren(...body);
}

/** What holds for every section and every file: the page used the default API version. */
function vinfo() {
  return versionInfo(SECTIONS, state.states, state.version);
}

function extraNotes() {
  const { note } = vinfo();
  return note ? [note] : [];
}

function drawVersionNote() {
  const { note } = vinfo();
  const box = $("#versionNote");
  box.textContent = note;
  box.hidden = !note;
}

/** The answer: up to three short lines. While a read runs the first line says it is reading, never "Not read yet.". */
function drawAnswer() {
  const lines = state.bounds ? answerLines(SECTIONS, state.states, state.bounds, vinfo()) : [];
  const out = [];
  if (state.reading) out.push(el("p", { class: "reading", text: "Reading your org..." }));
  if (!lines.length && !state.reading) out.push(el("p", { text: "Not read yet." }));
  for (const l of lines) out.push(el("p", { text: l }));
  $("#answer").replaceChildren(...out);
}

function drawAll() {
  for (const s of SECTIONS) drawSection(s);
  drawVersionNote();
  drawAnswer();
}

// ---------- the read ----------

function currentBounds() {
  return periodBounds($("#period").value, new Date(), $("#customFrom").value, TZ);
}

/** The start is not usable: show why, and take the old reading off the screen (it was for another period). Any reading
 * still arriving is dropped. */
function clearReading(message, raw = "", readAtLine = "Nothing is read yet. Choose a start, or another period.") {
  state.run++;
  state.reading = false;
  state.bounds = null;
  state.readAt = null;
  state.version = null;
  state.states = new Map();
  state.shown = new Map();
  $("#periodLine").textContent = "";
  $("#readAt").textContent = readAtLine;
  $("#sections").replaceChildren();
  $("#sections").removeAttribute("aria-busy");
  $("#copy").disabled = true;
  $("#copyFallback").hidden = true;
  showError(message, raw);
  drawVersionNote();
  drawAnswer();
}

async function refresh() {
  const bounds = currentBounds();
  if (!bounds.ok) { clearReading(bounds.error); return; }
  showError("");
  $("#copy").disabled = false;
  const token = ++state.run;
  state.bounds = bounds;
  state.reading = true;
  state.states = new Map(SECTIONS.map((s) => [s.id, { status: "pending" }]));
  state.shown = new Map();
  state.version = { pending: true };
  $("#periodLine").textContent = bounds.detail;
  $("#readAt").textContent = "Reading...";
  $("#sections").setAttribute("aria-busy", "true");
  drawAll();
  // A new connection for every reading: the page may have been open for a day, so the login is found again, and nothing
  // about an earlier reading (a lost login, a failed version list) is carried over.
  const got = DEMO ? { api: demoApi(state.demoKind, new Date(), { delayMs: 250 }) } : await connector.next();
  if (token !== state.run) return; // a newer reading took over while connecting
  if (got.problem) { clearReading(got.problem.message, got.problem.raw, "Nothing is read yet."); return; }
  if (!state.orgKnown && !DEMO) await showOrgName(got.api);
  if (token !== state.run) return;
  await runSections(got.api, SECTIONS, bounds, {
    isCurrent: () => token === state.run,
    onVersion: ({ failed, login, version }) => {
      // versionInfo decides what is said (and keeps a lost login from being said a third time when a section also lost it).
      state.version = { failed, login, version };
      drawAll();
    },
    onUpdate: (id, st) => {
      state.states.set(id, st);
      drawAll(); // a section that lost its login changes what is said about the version list
    },
  });
  if (token !== state.run) return; // a newer reading took over
  state.reading = false;
  state.readAt = Date.now();
  $("#sections").removeAttribute("aria-busy");
  drawReadAt();
  // A lost login is said once in the answer and in each section it hit (with its technical details), not again in a box.
  drawAnswer();
}

/** The "Read at" line; after midnight it asks for a new reading, because "since yesterday" moved on. */
function drawReadAt() {
  if (state.reading || !state.readAt) return;
  $("#readAt").textContent = readAtText(state.readAt, Date.now(), TZ);
}
setInterval(drawReadAt, 60 * 1000);
document.addEventListener("visibilitychange", drawReadAt);

// ---------- copy and download ----------

async function copyNow() {
  const text = summaryText(SECTIONS, state.states, state.bounds || { phrase: "in this period", from: Date.now() }, { org: state.orgName, readAt: state.readAt, tz: TZ, version: state.version });
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch { ok = false; }
  $("#copyFallback").hidden = ok;
  if (!ok) { $("#copyText").value = text; $("#copyText").focus(); $("#copyText").select(); }
  $("#copied").textContent = ok ? "Copied." : "";
  if (ok) setTimeout(() => { $("#copied").textContent = ""; }, 3000);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

function downloadCsv(section) {
  const st = state.states.get(section.id);
  const rows = sectionCsv(section, st, extraNotes());
  const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: "text/csv" }));
  const a = el("a", { href: url, download: csvFileName(section, st, stamp(), extraNotes()) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- controls ----------

$("#period").replaceChildren(...PERIODS.map((p) => el("option", { value: p.value, text: p.label })));
$("#period").value = DEFAULT_PERIOD;
$("#period").addEventListener("change", () => {
  const custom = $("#period").value === "custom";
  $("#customBox").hidden = !custom;
  if (custom && !$("#customFrom").value) {
    const d = new Date(Date.now() - 24 * 3600 * 1000);
    const p = (n) => String(n).padStart(2, "0");
    $("#customFrom").value = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  refresh();
});
$("#customFrom").addEventListener("change", refresh);
$("#refresh").addEventListener("click", refresh);
$("#copy").addEventListener("click", copyNow);

// ---------- connecting ----------

async function start() {
  if (DEMO) {
    state.orgName = "Made-up demo org";
    showDemoOrg($("#org"));
    $("#demoHints").hidden = false;
    $("#demoKind").replaceChildren(...DEMO_KINDS.map((k) => el("option", { value: k.value, text: k.label })));
    $("#demoKind").value = state.demoKind;
    $("#demoKind").addEventListener("change", () => { state.demoKind = $("#demoKind").value; refresh(); });
    $("#demoTrySummary").textContent = `Things to try in this demo (${DEMO_HINTS.length})`;
    $("#demoHintList").replaceChildren(...DEMO_HINTS.map((h) => el("li", { text: h })));
    return true;
  }
  if (DEV) { showOrg($("#org"), { org: null, host: HOST || "", dev: true }); return true; }
  if (HOST && typeof chrome !== "undefined" && chrome.cookies) { showOrg($("#org"), { org: null, host: HOST, dev: false }); return true; }
  $("#org").textContent = "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab.";
  $("#refresh").disabled = true;
  $("#copy").disabled = true;
  return false;
}

// The session is found again for every reading (see what-broke-connect.js), so Refresh works after a lost login or a
// failed first connection. Refresh stays usable in both cases.
const connector = createConnector({
  dev: DEV, host: HOST || "", cookies: typeof chrome !== "undefined" ? chrome.cookies : null, findSession,
  makeApi: (session) => new SfApi(session),
  devSession: { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf` },
});

/** The org's name and kind in the header, once it could be read. A failure keeps the host and is tried again at the next Refresh. */
async function showOrgName(api) {
  const host = HOST || "";
  try {
    const org = await readOrg(api, host);
    state.orgName = org.name || host;
    state.orgKnown = true;
    showOrg($("#org"), { org, host, dev: DEV });
  } catch { /* the header keeps the host; the sections report their own problems */ }
}

drawAll();
start().then((ok) => { if (ok) refresh(); }).catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", {
    href: issueUrl({ kind, tool: FEEDBACK_TOOLS.broke, version }), target: "_blank", rel: "noopener noreferrer", text,
  });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
