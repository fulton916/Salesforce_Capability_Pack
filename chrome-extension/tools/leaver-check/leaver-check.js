// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, isSalesforceHost, useNewestVersion } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { searchUsers } from "../../shared/users-read.js";
import { matchUsers } from "../../shared/users-logic.js";
import { errorWords, connectErrorWords, SessionLookupError, copyWithFallback } from "../../shared/permission-logic.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import { analyze, copyText, csvText, csvName, linkUrl, GROUP_TITLES, plural } from "./leaver-check-logic.js";
import { readLeaverFacts } from "./leaver-check-read.js";
import { DEMO_USERS, DEMO_HINTS, DEMO_ORG, demoFacts } from "./leaver-check-demo.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const LINK_HOST = !DEMO && HOST && isSalesforceHost(HOST) ? HOST : null;
const DEBOUNCE_MS = 300;
const MIN_CHARS = 2;
const BROWSER_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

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
const state = { api: null, orgName: "", user: null, model: null, busy: false, run: 0, stop: false };

function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}
const setProgress = (t) => { $("#progress").textContent = t || ""; };

// ---------- the user search box ----------

const combo = { items: [], active: -1, seq: 0, timer: null, chosen: null };
const input = $("#userInput");
const list = $("#userList");
const optId = (i) => `userList-opt-${i}`;

function listMessage(msg) {
  combo.items = [];
  combo.active = -1;
  list.replaceChildren(el("li", { class: "none", text: msg }));
  list.hidden = false;
  input.setAttribute("aria-expanded", "true");
  input.removeAttribute("aria-activedescendant");
}
function closeList() {
  clearTimeout(combo.timer);
  combo.seq++;
  list.hidden = true;
  input.setAttribute("aria-expanded", "false");
  input.removeAttribute("aria-activedescendant");
}
function highlight(i) {
  if (i < 0 || i >= combo.items.length) return;
  combo.active = i;
  [...list.querySelectorAll("li[role=option]")].forEach((li, j) => li.setAttribute("aria-selected", String(j === i)));
  const li = document.getElementById(optId(i));
  if (li) { li.scrollIntoView({ block: "nearest" }); input.setAttribute("aria-activedescendant", li.id); }
}
function drawList(res) {
  combo.items = res.users;
  combo.active = res.users.length ? 0 : -1;
  const lis = res.users.map((u, i) => el("li", {
    role: "option", id: optId(i), "aria-selected": String(i === combo.active),
    onmousedown: (e) => { e.preventDefault(); choose(u); }, onmousemove: () => highlight(i),
  }, el("span", { class: "nm", text: u.name }), u.isActive ? null : el("span", { class: "tag-inactive", text: "Inactive" }),
  el("span", { class: "dev plain", text: [u.username, u.profile].filter(Boolean).join(" · ") })));
  if (!res.users.length) lis.push(el("li", { class: "none", text: "No user found. Try a different part of the name or username." }));
  if (res.more) lis.push(el("li", { class: "none", text: `Showing the first ${res.users.length}. Keep typing to narrow the list.` }));
  list.replaceChildren(...lis);
  list.hidden = false;
  input.setAttribute("aria-expanded", "true");
  if (combo.active >= 0) input.setAttribute("aria-activedescendant", optId(0));
}
function openList() {
  clearTimeout(combo.timer);
  const typed = (combo.chosen && input.value === combo.chosen.name ? "" : input.value).trim();
  const mine = ++combo.seq;
  if (!DEMO && typed.length < MIN_CHARS) { listMessage(`Type at least ${MIN_CHARS} letters.`); return; }
  const go = async () => {
    try {
      const r = DEMO ? matchUsers(DEMO_USERS, typed) : await searchUsers(state.api, typed);
      if (mine === combo.seq) drawList(r);
    } catch (e) {
      if (mine !== combo.seq) return;
      listMessage("The search did not work.");
      const w = errorWords(e, "The search did not work. If you have been away a while, reload the Salesforce tab and try again.");
      showError(w.message, w.raw);
    }
  };
  if (DEMO) go(); else { listMessage("Searching…"); combo.timer = setTimeout(go, DEBOUNCE_MS); }
}
function choose(u) {
  combo.chosen = u;
  input.value = u.name;
  closeList();
  state.user = u;
  clearResult();
  showError("");
  updateButtons();
}
const isDirty = () => !!combo.chosen && input.value !== combo.chosen.name;
input.addEventListener("focus", () => { input.select(); openList(); });
input.addEventListener("click", () => { if (list.hidden) openList(); });
input.addEventListener("input", () => { openList(); syncView(); });
input.addEventListener("blur", () => {
  closeList();
  if (combo.chosen && input.value.trim() === "") { combo.chosen = null; state.user = null; clearResult(); }
  else if (combo.chosen) input.value = combo.chosen.name;
  syncView();
});
input.addEventListener("keydown", (e) => {
  if (list.hidden && (e.key === "ArrowDown" || e.key === "ArrowUp")) { openList(); e.preventDefault(); return; }
  if (e.key === "ArrowDown") { highlight(Math.min(combo.active + 1, combo.items.length - 1)); e.preventDefault(); }
  else if (e.key === "ArrowUp") { highlight(Math.max(combo.active - 1, 0)); e.preventDefault(); }
  else if (e.key === "Enter" && !list.hidden && combo.active >= 0) { choose(combo.items[combo.active]); e.preventDefault(); }
  else if (e.key === "Enter" && list.hidden) { run(); e.preventDefault(); }
  else if (e.key === "Escape") closeList();
});

function updateButtons() {
  $("#find").disabled = !state.user || state.busy || isDirty();
  $("#stop").hidden = !state.busy || DEMO;
}
function syncView() { $("#results").hidden = !state.model || isDirty(); updateButtons(); }

// ---------- the answer ----------

function clearResult() {
  state.run++; // an answer still being read is dropped
  state.busy = false;
  state.model = null;
  setProgress("");
  $("#results").hidden = true;
}

async function run() {
  if ($("#find").disabled) return;
  const user = state.user;
  const token = ++state.run;
  state.busy = true;
  state.stop = false;
  updateButtons();
  showError("");
  $("#results").hidden = true;
  try {
    setProgress("Reading…");
    const progress = (t) => { if (token === state.run) setProgress(t); };
    const facts = DEMO ? demoFacts(user.id) : await readLeaverFacts(state.api, user, { progress, shouldStop: () => state.stop || token !== state.run });
    if (token !== state.run) return;
    state.model = analyze(facts, { now: new Date(), timeZone: BROWSER_TZ });
    render();
  } catch (e) {
    if (token !== state.run) return;
    const w = errorWords(e, "Could not read what depends on this person. If you have been away a while, reload the Salesforce tab and try again.");
    showError(w.message, w.raw);
  } finally {
    if (token === state.run) { state.busy = false; setProgress(""); updateButtons(); }
  }
}

function findingItem(f) {
  const href = LINK_HOST ? linkUrl(LINK_HOST, f.link) : null;
  return el("li", {},
    el("p", { class: "what" }, f.what, el("span", { class: "kind", text: f.kind })),
    f.detail ? el("p", { class: "detail", text: f.detail }) : null,
    f.items.length ? el("details", {}, el("summary", { text: `Show all ${f.items.length}` }), el("ul", {}, f.items.map((t) => el("li", { text: t })))) : null,
    el("p", { class: "why" }, el("span", { class: "label", text: "Why it matters: " }), f.why),
    el("p", { class: "where" }, el("span", { class: "label", text: "Where to change it: " }), f.where,
      href ? [" ", el("a", { href, target: "_blank", rel: "noopener noreferrer", text: "Open in Setup" })] : null));
}

function drawGroup(list, title, items, key, emptyText, gapText) {
  $(title).textContent = `${GROUP_TITLES[key]} (${items.length})`;
  $(list).replaceChildren(...(items.length ? items.map(findingItem) : [el("li", { class: "none", text: emptyText || "Nothing found in what was checked." })]),
    ...(items.length && gapText ? [el("li", { class: "none group-gap", text: gapText })] : []));
}

function render() {
  const m = state.model;
  $("#results").hidden = isDirty();
  $("#hero").dataset.tone = m.headline.tone;
  const h = $("#headline");
  h.textContent = m.headline.text;
  h.className = `headline ${m.headline.tone}`;
  $("#notes").replaceChildren(...[
    el("p", { text: `${m.user.name}${m.user.username ? ` (${m.user.username})` : ""}` }),
    ...m.gaps.map((g) => el("p", { class: "hint", text: g })),
    ...m.notes.map((t) => el("p", { text: t })),
  ]);
  $("#copied").textContent = "";
  $("#copyFallback").hidden = true;
  $("#readAt").textContent = `Read ${new Date(m.readAt).toLocaleString()}${m.apiVersion ? ` (API version ${m.apiVersion})` : ""}.`;
  drawGroup("#stopList", "#stopTitle", m.stop, "stop", m.emptyText?.stop, m.groupGap?.stop);
  drawGroup("#ownerList", "#ownerTitle", m.owner, "owner", m.emptyText?.owner, m.groupGap?.owner);
  $("#checked").replaceChildren(...m.checked.map((c) => el("li", { class: c.state, text: c.text })));
  $("#unreadFlows").hidden = !m.unreadFlows.length;
  $("#unreadFlowList").replaceChildren(...m.unreadFlows.map((f) => el("li", { text: `${f.label || f.apiName}${f.apiName && f.label !== f.apiName ? ` (${f.apiName})` : ""}: ${f.plain}` })));
  $("#notChecked").replaceChildren(...m.notChecked.map((t) => el("li", { text: t })));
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
  const blob = new Blob([csvText(state.model)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: csvName(state.model, new Date()) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  const n = state.model.counts.total;
  $("#copied").textContent = `Downloaded ${n} ${plural(n, "finding", "findings")}${state.model.partial ? "; the file says what could not be checked" : ""}.`;
});

$("#find").addEventListener("click", run);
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
  document.title = `What breaks if this person leaves? – ${o.name || host}`;
}

function hideOrgParts() {
  document.querySelectorAll(".org-only").forEach((n) => (n.hidden = true));
}

async function connect() {
  if (DEMO) {
    state.orgName = DEMO_ORG.name;
    $("#org").replaceChildren(el("span", { class: "badge demo", text: "DEMO" }), " Made-up org and users, no org connected");
    $("#demoHints").hidden = false;
    $("#demoHintList").replaceChildren(...DEMO_HINTS.map((t) => el("li", { text: t })));
    return true;
  }
  try {
    let session;
    if (DEV) {
      session = { apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf`, metaBase: `${location.origin}/sfmeta` };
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
    $("#panelUser").hidden = true;
    $("main").prepend($("#error"));
    showError(w.message, w.raw);
    return false;
  }
}

connect().then((ok) => { if (ok) input.focus(); }).catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS.leaver, version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
