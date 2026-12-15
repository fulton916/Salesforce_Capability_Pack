// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, isSalesforceHost, useNewestVersion } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { searchUsers } from "../../shared/users-read.js";
import { matchUsers } from "../../shared/users-logic.js";
import { errorWords, connectErrorWords, SessionLookupError, copyWithFallback } from "../../shared/permission-logic.js";
import { makeCombo, renderUser, USER_NOT_FOUND } from "../../shared/combo.js";
import { setDisabledReason } from "../../shared/button-reason.js";
import { showOrg as drawOrg, showDemoOrg } from "../../shared/org-line.js";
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

const input = $("#userInput");
const combo = makeCombo({
  input, list: $("#userList"), minChars: DEMO ? 0 : MIN_CHARS, debounce: DEMO ? 0 : DEBOUNCE_MS,
  text: (u) => u.name,
  search: async (typed) => {
    const r = DEMO ? matchUsers(DEMO_USERS, typed) : await searchUsers(state.api, typed);
    return { rows: r.users, more: r.more, empty: USER_NOT_FOUND };
  },
  render: renderUser,
  onPick: (u) => { state.user = u; clearResult(); showError(""); updateButtons(); },
  onClear: () => { state.user = null; clearResult(); },
  onDirty: () => syncView(),
  onEnter: () => run(),
  onError: (e) => {
    const w = errorWords(e, "The search did not work. If you have been away a while, reload the Salesforce tab and try again.");
    showError(w.message, w.raw);
  },
});
const isDirty = () => combo.isDirty();

function updateButtons() {
  setDisabledReason($("#find"), !state.user || isDirty() ? "Choose a user first." : "");
  if (state.busy) $("#find").disabled = true; // busy: disabled, no reason (the progress line says what is happening)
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

function showOrg(o, host, dev) {
  const d = drawOrg($("#org"), { org: o, host, dev });
  state.orgName = o.name || host || "";
  document.title = `What breaks if this person leaves? – ${d.name}`;
}

function hideOrgParts() {
  document.querySelectorAll(".org-only").forEach((n) => (n.hidden = true));
}

async function connect() {
  if (DEMO) {
    state.orgName = DEMO_ORG.name;
    showDemoOrg($("#org"));
    $("#demoHints").hidden = false;
    $("#demoHintTitle").textContent = `Things to try in this demo (${DEMO_HINTS.length})`;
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
    showOrg(org, DEV ? "" : session.apiHost, DEV);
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

updateButtons();
connect().then((ok) => { if (ok) combo.focusQuietly(); }).catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS.leaver, version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
