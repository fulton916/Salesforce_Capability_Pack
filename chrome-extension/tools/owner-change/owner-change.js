// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, useNewestVersion } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { searchUsers } from "../../shared/users-read.js";
import { matchUsers } from "../../shared/users-logic.js";
import { errorWords, connectErrorWords, SessionLookupError, PlainError, copyWithFallback } from "../../shared/permission-logic.js";
import { el, makeCombo, renderUser, USER_NOT_FOUND } from "../../shared/combo.js";
import { setDisabledReason } from "../../shared/button-reason.js";
import { showOrg as drawOrg, showDemoOrg } from "../../shared/org-line.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import { ROUTES, accountIdFrom, analyze, copyText, countText, csvText, csvName, dateTimeText, itemText, listTitle, newOwnerText, plural } from "./owner-change-logic.js";
import { readOwnerFacts } from "./owner-change-read.js";
import { DEMO_ACCOUNTS, DEMO_HINTS, DEMO_ORG, DEMO_USERS, demoFacts } from "./owner-change-demo.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const DEBOUNCE_MS = 300;
const MIN_CHARS = 2;
const BROWSER_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

const $ = (sel, root = document) => root.querySelector(sel);

let manifestVersion = "";
try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }

// Kept in memory for this page only. `ticks` keeps a box ticked while another way of changing the owner is looked at.
const state = { api: null, orgName: "", newOwner: null, facts: null, model: null, choice: { route: ROUTES[0].id, ticks: {} }, busy: false, run: 0, stop: false };

function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}
const setProgress = (t) => { $("#progress").textContent = t || ""; };

// ---------- the account and the new owner ----------

const accountInput = $("#accountInput");
accountInput.addEventListener("input", () => { clearResult(); showError(""); updateButtons(); });
accountInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); run(); } });

makeCombo({
  input: $("#userInput"), list: $("#userList"), minChars: DEMO ? 0 : MIN_CHARS, debounce: DEMO ? 0 : DEBOUNCE_MS,
  text: (u) => u.name,
  search: async (typed) => {
    const r = DEMO ? matchUsers(DEMO_USERS, typed) : await searchUsers(state.api, typed);
    return { rows: r.users, more: r.more, empty: USER_NOT_FOUND };
  },
  render: renderUser,
  onPick: (u) => setNewOwner(u),
  onClear: () => setNewOwner(null),
  onEnter: () => run(),
  onError: (e) => {
    const w = errorWords(e, "The search did not work. If you have been away a while, reload the Salesforce tab and try again.");
    showError(w.message, w.raw);
  },
});

/** The new owner only changes the warnings, so an answer already on the page is redrawn from the user just found, not read again. */
function setNewOwner(u) {
  state.newOwner = u;
  if (!state.facts) return;
  state.facts.newOwner = u ? { id: u.id, name: u.name, isActive: u.isActive } : null;
  if (u) state.facts.parts.newOwner = { state: "read" };
  else delete state.facts.parts.newOwner;
  redraw();
}

function updateButtons() {
  setDisabledReason($("#show"), accountInput.value.trim() ? "" : "Enter an account first.");
  if (state.busy || !(DEMO || state.api)) $("#show").disabled = true; // busy or still connecting: no reason (the page says what is happening)
  $("#stop").hidden = !state.busy || DEMO;
}

function clearResult() {
  state.run++; // an answer still being read is dropped
  state.busy = false;
  state.facts = null;
  state.model = null;
  setProgress("");
  $("#results").hidden = true;
}

async function run() {
  if ($("#show").disabled) return;
  clearResult();
  showError("");
  const given = accountIdFrom(accountInput.value);
  if (given.problem) {
    updateButtons();
    showError(given.problem);
    return;
  }
  const token = state.run;
  const newOwnerId = state.newOwner?.id || "";
  state.busy = true;
  state.stop = false;
  updateButtons();
  try {
    setProgress("Reading the account…");
    const progress = (t) => { if (token === state.run && !state.stop) setProgress(t); };
    const facts = DEMO ? demoFacts(given.id, newOwnerId) : await readOwnerFacts(state.api, { accountId: given.id, newOwnerId, newOwnerName: state.newOwner?.name }, { progress, shouldStop: () => state.stop || token !== state.run });
    if (token !== state.run) return;
    if (!facts) throw new PlainError("That account is not in this demo. Choose one under \"Things to try in this demo\".");
    state.facts = facts;
    if ((state.newOwner?.id || "") === newOwnerId) redraw();
    else setNewOwner(state.newOwner); // chosen while the account was being read
    $("#results").hidden = false;
  } catch (e) {
    if (token !== state.run) return;
    const w = errorWords(e, "Could not read this account. If you have been away a while, reload the Salesforce tab and try again.");
    showError(w.message, w.raw);
  } finally {
    if (token === state.run) { state.busy = false; setProgress(""); updateButtons(); }
  }
}

$("#show").addEventListener("click", run);
$("#stop").addEventListener("click", () => { state.stop = true; setProgress("Stopping…"); });

// ---------- how the owner is changed ----------

$("#routes").append(...ROUTES.map((r) => el("label", { class: "pickone" },
  el("input", { type: "radio", name: "route", value: r.id, autocomplete: "off", checked: r.id === state.choice.route, onchange: () => { state.choice.route = r.id; drawBoxes(); redraw(); } }),
  el("span", { text: r.label }))));

/** Only when the way changes: ticking a box must not rebuild the boxes, or the keyboard focus would be lost. */
function drawBoxes() {
  const route = ROUTES.find((r) => r.id === state.choice.route);
  $("#boxList").replaceChildren(...(route.boxes.length
    ? route.boxes.map((b) => el("label", { class: "pickone" },
      el("input", { type: "checkbox", value: b.key, autocomplete: "off", checked: state.choice.ticks[b.key] === true, onchange: (e) => { state.choice.ticks[b.key] = e.target.checked; redraw(); } }),
      el("span", { text: b.label })))
    : [el("p", { class: "none", text: "There are no boxes this way." })]));
  $("#routeHint").textContent = route.hint;
}
drawBoxes();

// ---------- the answer ----------

function lineItem(x) {
  return el("li", { class: x.may ? "maybe" : null },
    el("p", { class: "what" }, el("span", { text: x.what }), el("span", { class: "count", text: countText(x) })),
    x.may ? el("p", { class: "gap", text: "May also be removed (not in the total)" }) : null,
    el("p", { text: x.why }),
    el("p", { class: "by", text: `Decided by: ${x.decided}.` }),
    x.items.length ? el("details", { "data-fold": "names" }, el("summary", { text: `Show all ${x.items.length} by name` }), el("ul", {}, x.items.map((i) => el("li", { text: itemText(i) })))) : null);
}

function listPanel(l) {
  const quiet = !l.lines.length && !l.gaps.length;
  const n = l.zeros.length;
  return el("section", { class: `panel list-${l.id}${quiet ? " empty-list" : ""}` },
    el("h2", { text: listTitle(l) }),
    el("ul", { class: "lines" },
      l.lines.map(lineItem),
      l.gaps.map((t) => el("li", { class: "gap", text: t })),
      quiet ? el("li", { class: "off", text: "Nothing found in what was checked." }) : null,
      l.off.map((t) => el("li", { class: "off", text: t }))),
    n ? el("details", { class: "zeros", "data-fold": `none-${l.id}` }, el("summary", { text: `None on this account (${n} ${plural(n, "kind", "kinds")})` }), el("ul", {}, l.zeros.map((t) => el("li", { text: t })))) : null);
}

/** Draw the lists again for the way and the boxes chosen now. Nothing is read. Only the headline is announced to a screen reader. */
function redraw() {
  if (!state.facts) return;
  const m = (state.model = analyze(state.facts, state.choice));
  $("#accountLine").replaceChildren(el("strong", { text: m.account.name || m.account.id }), ` is owned by ${m.account.ownerName || "someone whose name you cannot see"}. `,
    m.newOwner ? `New owner: ${newOwnerText(m)}.` : "No new owner chosen: the lists are the same for any active user.");
  $("#warnings").replaceChildren(...m.warnings.map((t) => el("p", { class: "alert", text: t })), ...m.notes.map((t) => el("p", { class: "hint", text: t })));
  $("#hero").dataset.tone = m.headline.tone;
  if ($("#headline").textContent !== m.headline.text) $("#headline").textContent = m.headline.text;
  const open = new Set([...document.querySelectorAll("#lists details[open]")].map((d) => d.dataset.fold));
  $("#lists").replaceChildren(...m.lists.map(listPanel));
  for (const d of document.querySelectorAll("#lists details")) d.open = open.has(d.dataset.fold);
  $("#copied").textContent = "";
  $("#copyFallback").hidden = true;
  $("#readAt").textContent = `Read at ${dateTimeText(m.readAt, BROWSER_TZ)}${m.apiVersion ? ` (API version ${m.apiVersion})` : ""}`;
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
  const url = URL.createObjectURL(new Blob([csvText(state.model)], { type: "text/csv;charset=utf-8" }));
  const a = el("a", { href: url, download: csvName(state.model, new Date()) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $("#copied").textContent = `Downloaded the three lists${state.model.partial ? "; the file says what could not be checked" : ""}.`;
});

// ---------- connecting ----------

function hideOrgParts() {
  document.querySelectorAll(".org-only").forEach((n) => (n.hidden = true));
}

async function connect() {
  if (DEMO) {
    state.orgName = DEMO_ORG.name;
    showDemoOrg($("#org"));
    $("#demoHints").hidden = false;
    $("#demoHintTitle").textContent = `Things to try in this demo (${DEMO_HINTS.length})`;
    $("#demoHintList").replaceChildren(...DEMO_HINTS.map((h) => el("li", {}, h.text,
      h.account ? el("button", { type: "button", class: "link", onclick: () => { accountInput.value = h.account; updateButtons(); run(); }, text: `Show ${DEMO_ACCOUNTS.find((a) => a.id === h.account).name}` }) : null)));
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
    const d = drawOrg($("#org"), { org, host: DEV ? "" : session.apiHost, dev: DEV });
    state.orgName = org.name || (DEV ? "" : session.apiHost);
    document.title = `What happens if I change this account's owner? – ${d.name}`;
    return true;
  } catch (e) {
    state.api = null;
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    hideOrgParts();
    const w = connectErrorWords(e, HOST);
    $("#panelAccount").hidden = true;
    $("main").prepend($("#error"));
    showError(w.message, w.raw);
    return false;
  }
}

/** The menu passes the Id of the record open in the tab. An account runs by itself; anything else gets the plain message. */
function start() {
  const given = params.get("record") || (DEMO ? DEMO_ACCOUNTS[0].id : "");
  if (given && !accountInput.value) accountInput.value = given;
  updateButtons();
  if (given && accountInput.value === given) run();
  else accountInput.focus();
}

updateButtons();
connect().then((ok) => { if (ok) start(); }).catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS.ownerchange, version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
