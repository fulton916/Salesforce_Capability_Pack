// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, isSalesforceHost, useNewestVersion } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { searchUsers } from "../../shared/users-read.js";
import { matchUsers } from "../../shared/users-logic.js";
import { analyze, copyText, copyWithFallback, demoModel, errorWords, connectErrorWords, SessionLookupError, setupUrl, whenStamp } from "./login-check-logic.js";
import { readLoginFacts } from "./login-check-read.js";
import { createFixer } from "./login-check-change.js";
import { STALE_LINE } from "./login-check-change-logic.js";
import { createDemoOrg } from "./login-check-demo-org.js";
import { makeCombo, renderUser, USER_NOT_FOUND } from "../../shared/combo.js";
import { setDisabledReason } from "../../shared/button-reason.js";
import { showOrg as drawOrg, showDemoOrg } from "../../shared/org-line.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const LINK_HOST = !DEMO && HOST && isSalesforceHost(HOST) ? HOST : null; // no links in demo mode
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
const state = { api: null, demo: null, demoOrg: null, saving: false, orgName: "", user: null, facts: null, result: null, busy: false, run: 0 };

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
    const r = DEMO ? matchUsers(state.demo.users, typed) : await searchUsers(state.api, typed);
    return { rows: r.users, more: r.more, empty: USER_NOT_FOUND };
  },
  render: renderUser,
  onPick: (u) => { state.user = u; state.demoOrg?.viewing(u.id); clearResult(); showError(""); updateFind(); },
  onClear: () => { state.user = null; clearResult(); },
  onDirty: () => syncView(),
  onEnter: () => run(),
  onError: (e) => {
    const w = errorWords(e, "The search did not work. If you have been away a while, reload the Salesforce tab and try again.");
    showError(w.message, w.raw);
  },
});
const isDirty = () => combo.isDirty();

function updateFind() {
  setDisabledReason($("#find"), !state.user ? "Choose a user first." : isDirty() ? "Choose a user from the list, not typed text." : "");
  if (state.busy || state.saving) $("#find").disabled = true; // busy: disabled, no reason (the progress line says what is happening)
}
function syncView() { $("#results").hidden = !state.facts || isDirty(); updateFind(); }

// ---------- the answer ----------

function clearResult() {
  state.run++; // an answer still being read is dropped
  state.busy = false;
  state.facts = null;
  state.result = null;
  setProgress("");
  $("#results").hidden = true;
  fixer.reset(); // a preview of a change, or a note about one, belongs to the user before (a save under way is left to finish)
}

async function run() {
  if ($("#find").disabled || state.saving) return;
  const user = state.user;
  const token = ++state.run;
  state.busy = true;
  updateFind();
  showError("");
  $("#fixLate").hidden = true;
  $("#results").hidden = true;
  try {
    setProgress("Reading…");
    const progress = (t) => { if (token === state.run) setProgress(t); };
    const facts = DEMO ? structuredClone(state.demo.facts[user.id]) : await readLoginFacts(state.api, user, { progress });
    if (token !== state.run) return;
    state.facts = facts;
    render();
  } catch (e) {
    if (token !== state.run) return;
    const w = errorWords(e, "Could not read this user's sign-in details. If you have been away a while, reload the Salesforce tab and try again.");
    showError(w.message, w.raw);
  } finally {
    if (token === state.run) { state.busy = false; setProgress(""); updateFind(); }
  }
}

const fixer = createFixer({
  el, $,
  getState: () => ({ api: state.api, facts: state.facts, user: state.user }),
  describeUserLogin: () => (DEMO ? state.api.get(`/services/data/v${state.api.apiVersion}/sobjects/UserLogin/describe/`) : state.api.describe("UserLogin")),
  readAgain: (user) => (DEMO ? Promise.resolve(state.demoOrg.reread(user.id)) : readLoginFacts(state.api, user, {})),
  show: (facts) => { state.run++; state.facts = facts; render(); },
  busy: (on) => { state.saving = on; input.disabled = on; updateFind(); },
  later: (text) => { const n = $("#fixLate"); n.textContent = text; n.hidden = false; },
});

const hrefFor = (kind) => {
  if (!LINK_HOST || !state.facts) return null;
  return setupUrl(LINK_HOST, kind, kind === "user" ? state.facts.user.id : state.facts.user.profileId);
};

// The first answer is said through its own live region (#results is not live: it holds other live parts). Emptied first, so the same words are said again.
let answerTimer = null;
function announceAnswer(text) {
  const n = $("#announceAnswer");
  n.textContent = "";
  clearTimeout(answerTimer);
  answerTimer = setTimeout(() => { n.textContent = text; }, 60);
}

function render() {
  const now = new Date();
  const r = analyze(state.facts, { now, timeZone: BROWSER_TZ });
  state.result = r;
  $("#results").hidden = isDirty();
  const h = $("#headline");
  h.textContent = r.headline.text;
  h.className = `headline ${r.headline.tone}`;
  announceAnswer([r.headline.text, ...(r.todo.length ? ["What to do:", ...r.todo] : [])].join(" "));
  $("#todo").replaceChildren(...(r.todo.length ? [el("p", { class: "lead", text: "What to do" }), el("ul", {}, r.todo.map((t) => el("li", { text: t })))] : []));
  const also = $("#also");
  also.hidden = !r.alsoFound.length;
  also.textContent = r.alsoFound.length ? `Also found: ${r.alsoFound.join(" ")}` : "";
  const href = r.link ? hrefFor(r.link) : null;
  const a = $("#setupLink");
  a.hidden = !href;
  if (href) { a.href = href; a.textContent = r.link === "profile" ? "Open the profile in Setup" : "Open the user in Setup"; }
  $("#copied").textContent = "";
  $("#copyFallback").hidden = true;

  $("#checked").replaceChildren(...r.checked.map((t) => el("li", { text: t })));
  $("#cannotSee").replaceChildren(...r.cannotSee.map((t) => el("li", { text: t })));

  renderLogins();

  $("#ruleHeadline").textContent = r.rule.headline;
  $("#ruleLines").replaceChildren(...r.rule.lines.map((t) => el("li", { text: t })));

  $("#hoursText").textContent = r.hours.text;
  $("#hoursRows").replaceChildren(...(r.hours.rows || []).map((d) => el("li", { text: `${d.day}: ${d.text}` })));
  $("#ipText").textContent = r.ips.text;
  $("#ipRows").replaceChildren(...(r.ips.ranges || []).map((x) => el("li", { text: `${x.start} to ${x.end}${x.description ? ` (${x.description})` : ""}` })));

  const raws = (state.facts.problems || []).filter((p) => p.raw).map((p) => `${p.what}: ${p.raw}`);
  fixer.update(); // the buttons for a frozen or locked-out user (only while changes are allowed in Settings)
  $("#notesPanel").hidden = !raws.length;
  $("#tech").textContent = raws.join("\n");
}

function renderLogins() {
  const r = state.result;
  const f = state.facts.logins;
  const failedOnly = $("#failedOnly").checked;
  const rows = r.logins.filter((x) => !failedOnly || !x.status.ok);
  $("#loginsHint").textContent = f.state !== "read"
    ? "Login History could not be read, so no sign-ins can be shown."
    : r.logins.length
      ? `Newest first. ${r.logins.length} sign-in${r.logins.length === 1 ? "" : "s"} read${f.limit && r.logins.length >= f.limit ? ` (the newest ${f.limit}; older ones are not shown)` : ""}. Times are in your time zone (${BROWSER_TZ}).`
      : "No sign-ins of this user were found in Login History.";
  $("#loginTable").hidden = !rows.length;
  $("#loginRows").replaceChildren(...rows.map((x) => el("tr", { class: x.status.ok ? "" : "failed" },
    el("td", { "data-label": "When", text: whenStamp(new Date(x.time), BROWSER_TZ) }),
    el("td", { "data-label": "Result" }, x.status.words, el("span", { class: "own", text: `Salesforce says: ${x.status.own}` })),
    el("td", { "data-label": "How" }, x.how, x.role === "program" ? el("span", { class: "tag", text: "Program" })
      : x.role === "background" ? el("span", { class: "tag", title: "Salesforce's own sign-in or a one-time login link: not proof that the person could type their login.", text: "Background" }) : null),
    el("td", { "data-label": "Where from", text: [x.country, x.ip].filter(Boolean).join(" · ") }),
    el("td", { "data-label": "App or browser", text: [x.application, x.browser, x.platform].filter((v) => v && v !== "N/A").join(" · ") }))));
  if (failedOnly && r.logins.length && !rows.length) $("#loginsHint").textContent += " None of them failed.";
}
$("#failedOnly").addEventListener("change", () => { if (state.result) renderLogins(); });

$("#copy").addEventListener("click", async () => {
  if (!state.facts || !state.result || isDirty()) return;
  const plain = copyText(state.facts, state.result, { orgName: state.orgName, now: new Date(), timeZone: BROWSER_TZ });
  const text = fixer.isOutOfDate() ? `${STALE_LINE}

${plain}` : plain; // an answer known to be old says so in the ticket too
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

function showOrg(o, host, dev) {
  drawOrg($("#org"), { org: o, host, dev });
  state.orgName = o.name || host || "";
  document.title = `Why can't this user log in? – ${o.name || host}`;
}

function hideOrgParts() {
  document.querySelectorAll(".org-only").forEach((n) => (n.hidden = true));
}

async function connect() {
  if (DEMO) {
    state.demo = demoModel(new Date());
    state.orgName = state.demo.org.name;
    showDemoOrg($("#org"));
    $("#demoHints").hidden = false;
    $("#demoTrySummary").textContent = `Things to try in this demo (${state.demo.hints.length})`;
    $("#demoHintList").replaceChildren(...state.demo.hints.map((h) => el("li", { text: h })));
    state.demoOrg = createDemoOrg(state.demo.facts); // a made-up org in memory: the buttons run the real change code on it
    state.api = state.demoOrg.api;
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

connect().then((ok) => { if (ok) { fixer.init(); updateFind(); combo.focusQuietly(); } }).catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS.login, version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
