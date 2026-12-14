// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, useNewestVersion } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { searchUsers } from "../../shared/users-read.js";
import { el, makeCombo } from "../../shared/combo.js";
import { errorWords, connectErrorWords, SessionLookupError, copyWithFallback } from "../../shared/permission-logic.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import { analyze, copyText, whenStamp, matchList, STATE_WORDS } from "./field-visibility-logic.js";
import { readFieldVisibility, readObjects, readObjectDetails } from "./field-visibility-read.js";
import { createDemoOrg, DEMO_HINTS } from "./field-visibility-demo-org.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const DEBOUNCE_MS = 300;
const MIN_CHARS = 2;

const $ = (sel, root = document) => root.querySelector(sel);

let manifestVersion = "";
try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }

// Kept in memory for this page only.
const state = { api: null, orgName: "", user: null, objects: [], object: null, details: null, field: null, recordTypeId: "", facts: null, result: null, busy: false, run: 0, objRun: 0 };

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

const combos = {};
const anyDirty = () => combos.user.isDirty() || combos.object.isDirty() || combos.field.isDirty();
const rtNeeded = () => !!state.details?.recordTypes.length;
const ready = () => !!(state.user && state.object && state.field && (!rtNeeded() || state.recordTypeId));

function updateFind() { $("#find").disabled = !ready() || state.busy || anyDirty(); }
function syncView() { $("#results").hidden = !state.facts || anyDirty(); updateFind(); }
function clearResult() {
  state.run++;
  state.busy = false;
  state.facts = null;
  setProgress("");
  $("#results").hidden = true;
}

combos.user = makeCombo({
  input: $("#userInput"), list: $("#userList"), minChars: DEMO ? 0 : MIN_CHARS, debounce: DEMO ? 0 : DEBOUNCE_MS,
  text: (u) => u.name,
  search: async (typed) => {
    const r = await searchUsers(state.api, typed);
    return { rows: r.users, more: r.more, empty: "No user found. Try a different part of the name or username." };
  },
  render: (u) => ({ main: u.name, tag: u.isActive ? "" : "Inactive", small: [u.username, u.profile].filter(Boolean).join(" · ") }),
  onPick: (u) => { state.user = u; clearResult(); showError(""); updateFind(); },
  onClear: () => { state.user = null; clearResult(); updateFind(); },
  onDirty: () => syncView(),
  onEnter: () => run(),
  onError: (e) => showError(plainError(e, "The search did not work. If you have been away a while, reload the Salesforce tab and try again."), rawOf(e)),
});

combos.object = makeCombo({
  input: $("#objectInput"), list: $("#objectList"),
  text: (o) => o.label,
  search: (typed) => { const m = matchList(state.objects, typed); return { rows: m.items, total: m.total, empty: "No object found. Try a different word." }; },
  render: (o) => ({ main: o.label, small: o.api, mono: true }),
  onPick: (o) => pickObject(o),
  onClear: () => pickObject(null),
  onDirty: () => syncView(),
  onEnter: () => run(),
});

combos.field = makeCombo({
  input: $("#fieldInput"), list: $("#fieldList"),
  text: (f) => f.label,
  search: (typed) => { const m = matchList(state.details?.fields || [], typed); return { rows: m.items, total: m.total, empty: "No field found. Try a different word." }; },
  render: (f) => ({ main: f.label, small: f.api, mono: true }),
  onPick: (f) => { state.field = f; clearResult(); updateFind(); },
  onClear: () => { state.field = null; clearResult(); updateFind(); },
  onDirty: () => syncView(),
  onEnter: () => run(),
});

async function pickObject(o) {
  const token = ++state.objRun;
  state.object = o;
  state.details = null;
  state.field = null;
  state.recordTypeId = "";
  combos.field.set(null);
  combos.field.disable(true, "Pick the object first, then search for the field");
  $("#rtBox").hidden = true;
  clearResult();
  showError("");
  updateFind();
  if (!o) return;
  try {
    setProgress("Reading the fields and record types…");
    const d = await readObjectDetails(state.api, o.api);
    if (token !== state.objRun) return;
    state.details = d;
    combos.field.disable(false, "Search for the field by label or API name");
    const select = $("#rtSelect");
    if (d.recordTypes.length) {
      select.replaceChildren(el("option", { value: "", text: "Choose a record type" }), ...d.recordTypes.map((r) => el("option", { value: r.id, text: r.isActive ? r.name : `${r.name} (inactive)` })));
      $("#rtHint").textContent = "The record type of the record they cannot see the field on.";
      $("#rtBox").hidden = false;
    } else {
      $("#rtBox").hidden = true;
    }
    combos.field.input.focus();
  } catch (e) {
    if (token !== state.objRun) return;
    showError(plainError(e, "Could not read this object. If you have been away a while, reload the Salesforce tab and try again."), rawOf(e));
  } finally {
    if (token === state.objRun) setProgress("");
  }
  updateFind();
}

$("#rtSelect").addEventListener("change", () => { state.recordTypeId = $("#rtSelect").value; clearResult(); updateFind(); });

async function run() {
  if ($("#find").disabled) return;
  const token = ++state.run;
  state.busy = true;
  updateFind();
  showError("");
  $("#results").hidden = true;
  const d = state.details;
  const rt = d.recordTypes.find((r) => r.id === state.recordTypeId) || null;
  const fieldLabels = Object.fromEntries(d.fields.map((f) => [f.api.toLowerCase(), f.label]));
  try {
    const progress = (t) => { if (token === state.run) setProgress(t); };
    const facts = await readFieldVisibility(state.api, {
      user: state.user, object: state.object, field: state.field, recordType: rt, hasRecordTypes: d.recordTypes.length > 0, fieldLabels,
    }, { progress });
    if (token !== state.run) return;
    state.facts = facts;
    renderResult();
  } catch (e) {
    if (token !== state.run) return;
    showError(plainError(e, "Could not read this user's access. If you have been away a while, reload the Salesforce tab and try again."), rawOf(e));
  } finally {
    if (token === state.run) { state.busy = false; setProgress(""); updateFind(); }
  }
}

function renderResult() {
  const r = analyze(state.facts);
  state.result = r;
  $("#results").hidden = anyDirty();
  const h = $("#headline");
  h.textContent = r.headline;
  h.className = `headline ${r.answer}`;
  $("#copied").textContent = "";
  $("#copyFallback").hidden = true;
  $("#checks").replaceChildren(...r.checks.map((c, i) => el("li", { class: `check ${c.state}` },
    el("h3", {}, `${i + 1}. ${c.title}`, el("span", { class: "state", text: STATE_WORDS[c.state] })),
    el("p", { text: c.text }),
    c.lines.length ? el("ul", {}, c.lines.map((l) => el("li", { text: l }))) : null,
    ...(c.notes || []).map((n) => el("p", { class: "check-note", text: n })))));
  $("#todoPanel").hidden = !r.todo.length;
  $("#todo").replaceChildren(...r.todo.map((t) => el("li", { text: t })));
  $("#notesPanel").hidden = !r.notes.length && !r.tech.length;
  $("#notesTitle").textContent = `Notes (${r.notes.length})`;
  $("#notes").replaceChildren(...r.notes.map((n) => el("li", { text: n })));
  $("#techPanel").hidden = !r.tech.length;
  $("#tech").textContent = r.tech.join("\n");
}

$("#copy").addEventListener("click", async () => {
  if (!state.facts || anyDirty()) return;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const text = copyText(state.result, state.facts, { orgName: state.orgName, when: whenStamp(new Date(), tz) });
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
  document.title = `Why can't this user see this field? – ${o.name || host}`;
}

function hideOrgParts() { document.querySelectorAll(".org-only").forEach((n) => (n.hidden = true)); }

async function connect() {
  try {
    if (DEMO) {
      state.api = createDemoOrg().api;
      state.orgName = "Demo org";
      $("#org").replaceChildren(el("span", { class: "badge demo", text: "DEMO" }), " Made-up org and users, no org connected");
      $("#demoHints").hidden = false;
      $("#demoHintList").replaceChildren(...DEMO_HINTS.map((h) => el("li", { text: h })));
    } else {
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
      showOrg(org, DEV ? "" : session.apiHost, DEV ? "Local dev server" : null);
    }
    state.objects = await readObjects(state.api);
    return true;
  } catch (e) {
    state.api = null;
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    hideOrgParts();
    const w = connectErrorWords(e, HOST);
    $("#panelPick").hidden = true;
    $("main").prepend($("#error"));
    showError(w.message, w.raw);
    return false;
  }
}

connect().then((ok) => { if (ok) combos.user.input.focus(); }).catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS.fieldvis, version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
