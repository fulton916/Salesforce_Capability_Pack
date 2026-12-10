// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.


import { SfApi, findSession, isSalesforceHost, useNewestVersion } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { searchUsers } from "../../shared/users-read.js";
import { matchUsers } from "../../shared/users-logic.js";
import { el, makeCombo } from "../../shared/combo.js";
import { createPermissionPicker } from "../../shared/permission-picker.js";
import {
  analyze, sectionsOf, copyText, copyWithFallback, factsFromModel, whenStamp, setupUrl, PlainError, errorWords, SessionLookupError, connectErrorWords,
} from "./who-grants-logic.js";
import { readGrants } from "./who-grants-read.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
// The host the "Open in Setup" links go to: only a Salesforce host from ?host= (setupUrl checks it again). No links in demo mode.
const LINK_HOST = !DEMO && HOST && isSalesforceHost(HOST) ? HOST : null;
const DEBOUNCE_MS = 300;
const MIN_CHARS = 2;

const $ = (sel, root = document) => root.querySelector(sel);


let manifestVersion = "";
try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }

// Kept in memory for this page only.
const state = {
  api: null,
  model: null, // demo mode: the made-up org
  orgName: "",
  user: null,
  facts: null, // what was read for the shown answer (every level), so a new level needs no new read
  specBase: null, // the permission the facts belong to (without the level)
  busy: false,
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
const plainError = (e, fallback) => errorWords(e, fallback).message;
const rawOf = (e) => errorWords(e, "").raw;
const setProgress = (t) => { $("#progress").textContent = t || ""; };

// ---------- the user box ----------

const combos = {};

combos.user = makeCombo({
  input: $("#userInput"), list: $("#userList"), minChars: DEMO ? 0 : MIN_CHARS, debounce: DEMO ? 0 : DEBOUNCE_MS,
  text: (u) => u.name,
  search: async (typed) => {
    const r = DEMO ? matchUsers(state.model.users, typed) : await searchUsers(state.api, typed);
    return { rows: r.users, more: r.more, empty: "No user found. Try a different part of the name or username." };
  },
  render: (u) => ({ main: u.name, tag: u.isActive ? "" : "Inactive", small: [u.username, u.profile].filter(Boolean).join(" · ") }),
  onPick: (u) => { state.user = u; clearResult(); showError(""); updateFind(); },
  onClear: () => { state.user = null; clearResult(); updateFind(); },
  onDirty: () => syncView(),
  onEnter: () => run(),
  onError: (e) => showError(plainError(e, "The search did not work. If you have been away a while, reload the Salesforce tab and try again."), rawOf(e)),
});

// ---------- the permission boxes (shared with "Who has this permission?") ----------

const picker = createPermissionPicker({
  $, demo: DEMO, model: () => state.model, api: () => state.api,
  onChange: () => { clearResult(); updateFind(); },
  onDirty: () => syncView(),
  onEnter: () => run(),
  onLevel: () => { if (state.facts && state.specBase) renderResult(); }, // same facts, a different level: no new read
  onError: (message, raw) => showError(message, raw),
  afterUseSystem: () => {
    if (state.user) $("#find").focus();
    else { combos.user.input.focus(); combos.user.close(); } // focusing the box opens its list; typing opens it again
  },
});
const specNow = () => picker.specNow();

/** True while any search box says something other than what was chosen: the answer shown would not match the boxes. */
const anyDirty = () => combos.user.isDirty() || picker.isDirty();

function updateFind() {
  $("#find").disabled = !(state.user && specNow()) || state.busy || anyDirty();
}

/** Show the answer only while the boxes match it; Find waits too. Nothing is read again: the facts stay. */
function syncView() {
  $("#results").hidden = !state.facts || anyDirty();
  $("#objectNote").hidden = !picker.noteVisible();
  updateFind();
}

// ---------- the answer ----------

function clearResult() {
  state.run++; // an answer still being read is dropped
  state.busy = false;
  state.facts = null;
  state.specBase = null;
  setProgress("");
  $("#results").hidden = true;
}

async function run() {
  if ($("#find").disabled) return;
  const spec = specNow();
  const user = state.user;
  const token = ++state.run;
  state.busy = true;
  updateFind();
  showError("");
  $("#results").hidden = true;
  try {
    setProgress("Reading…");
    const progress = (t) => { if (token === state.run) setProgress(t); };
    const facts = DEMO ? factsFromModel(state.model, user.id, spec) : await readGrants(state.api, user, spec, { progress });
    if (token !== state.run) return; // another user or permission was picked meanwhile
    state.facts = facts;
    state.specBase = spec;
    renderResult();
  } catch (e) {
    if (token !== state.run) return;
    showError(plainError(e, "Could not read this user's access. If you have been away a while, reload the Salesforce tab and try again."), rawOf(e));
  } finally {
    if (token === state.run) { state.busy = false; setProgress(""); updateFind(); }
  }
}

function currentResult() {
  return analyze(state.facts, { ...state.specBase, level: picker.state.kind === "system" ? undefined : picker.state.level });
}

/** A link to Setup for one named thing: null (no link at all) unless the host and the Id look right. Opens in a new tab. */
function setupLink(l) {
  const href = LINK_HOST && l ? setupUrl(LINK_HOST, l.kind, l.id, { groupId: l.groupId }) : null;
  return href ? el("a", { class: "setup-link", href, target: "_blank", rel: "noopener noreferrer", "aria-label": l.label, text: l.text }) : null;
}
/** One card: title, small API name, the card's own link on a line of its own, then the facts. Each named permission set appears once, in a list. */
function cardEl(it) {
  const own = setupLink((it.links || []).find((l) => l.own));
  return el("li", { class: "card" },
    el("div", { class: "title", text: it.title }),
    it.apiName ? el("span", { class: "api", text: it.apiName }) : null,
    own ? el("div", { class: "own-link" }, own) : null,
    it.body.map((b) => (typeof b === "string"
      ? el("p", { text: b })
      : el("div", { class: "named" },
        el("p", { class: "named-label", text: b.label }),
        el("ul", { class: "named-items" }, b.items.map((i) => { const a = setupLink(i.link); return el("li", {}, el("span", { text: i.text }), a ? " " : null, a); }))))));
}

function renderResult() {
  const r = currentResult();
  state.result = r;
  $("#results").hidden = anyDirty();
  const h = $("#headline");
  h.textContent = r.headline;
  h.className = `headline ${r.answer}`;
  const inactive = $("#inactiveNote");
  inactive.hidden = !r.inactiveNote;
  inactive.textContent = r.inactiveNote;
  $("#copied").textContent = "";
  $("#copyFallback").hidden = true;

  $("#sections").replaceChildren(...sectionsOf(r, { timeZone: undefined }).map((sec) =>
    el("section", { class: `panel section ${sec.key}` },
      el("h2", { text: sec.title }),
      sec.hint ? el("p", { class: "hint", text: sec.hint }) : null,
      el("ul", { class: "cards" }, sec.items.map(cardEl)))));

  $("#objectAccess").hidden = !r.objectAccess;
  if (r.objectAccess) $("#objectAccessText").textContent = r.objectAccess.text;

  $("#notesTitle").textContent = `Notes (${r.notes.length})`;
  $("#notes").replaceChildren(...r.notes.map((n) => el("li", { text: n })));
  const raws = r.problems.map((p) => p.raw).filter(Boolean);
  $("#techPanel").hidden = !raws.length;
  $("#tech").textContent = raws.join("\n");
}

$("#copy").addEventListener("click", async () => {
  if (!state.facts || anyDirty()) return;
  const text = copyText(currentResult(), { orgName: state.orgName, when: whenStamp(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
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

$("#find").addEventListener("click", run);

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
  document.title = `Where does a user get this permission? – ${o.name || host}`;
}

/** Hide everything that needs an org (the search boxes, Find). The plain error stays in view. */
function hideOrgParts() {
  document.querySelectorAll(".org-only").forEach((n) => (n.hidden = true));
}

/** Connect to the org. Returns true when the boxes can be used. */
async function connect() {
  if (DEMO) {
    state.model = await (await fetch("../../samples/who_grants_demo.json")).json();
    state.orgName = state.model.org?.name || "Demo org";
    $("#org").replaceChildren(el("span", { class: "badge demo", text: "DEMO" }), " Made-up org and users, no org connected");
    $("#demoHints").hidden = false;
    $("#demoHintList").replaceChildren(...state.model.hints.map((h) => el("li", { text: h })));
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
    showOrg(org, DEV ? "" : session.apiHost, DEV ? "Local dev server" : null);
    return true;
  } catch (e) {
    state.api = null; // nothing may use a connection that did not come up
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    hideOrgParts();
    const w = connectErrorWords(e, HOST);
    // Only the error shows, not the two empty steps: the box moves up out of step 2.
    $("#panelUser").hidden = true;
    $("#panelPermission").hidden = true;
    $("main").prepend($("#error"));
    showError(w.message, w.raw);
    return false;
  }
}

picker.showKind();
connect().then((ok) => { if (ok) combos.user.input.focus(); }).catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", {
    href: issueUrl({ kind, tool: FEEDBACK_TOOLS.grants, version }), target: "_blank", rel: "noopener noreferrer", text,
  });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
