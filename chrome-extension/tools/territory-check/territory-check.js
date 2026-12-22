// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, useNewestVersion } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { errorWords, connectErrorWords, SessionLookupError, PlainError, copyWithFallback } from "../../shared/permission-logic.js";
import { el, makeCombo } from "../../shared/combo.js";
import { searchWords, matchesWords } from "../../shared/pick.js";
import { setDisabledReason } from "../../shared/button-reason.js";
import { showOrg as drawOrg, showDemoOrg } from "../../shared/org-line.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import { NOT_CHECKED, RESULT_WORDS, accountIdFrom, analyze, copyText, dateTimeText, disagreeSummary, disagreeWarns, failureText, howText, otherModelsText, pathText, plural, territoryAnswer, unnamedText } from "./territory-check-logic.js";
import { readTerritoryFacts } from "./territory-check-read.js";
import { DEMO_ACCOUNTS, DEMO_HINTS, DEMO_ORG, demoFacts } from "./territory-check-demo.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const BROWSER_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

const $ = (sel, root = document) => root.querySelector(sel);

let manifestVersion = "";
try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }

// Kept in memory for this page only.
const state = { api: null, orgName: "", accountId: "", model: null, territoryId: "", busy: false, run: 0, stop: false };

function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}
const setProgress = (t) => { $("#progress").textContent = t || ""; };

// ---------- the account ----------

const accountInput = $("#accountInput");
accountInput.addEventListener("input", () => { clearResult(); showError(""); updateButtons(); });
accountInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); run(); } });

function updateButtons() {
  setDisabledReason($("#show"), accountInput.value.trim() ? "" : "Enter an account first.");
  if (state.busy || !(DEMO || state.api)) $("#show").disabled = true; // busy or still connecting: the page says what is happening
  $("#stop").hidden = !state.busy || DEMO;
}

function clearResult() {
  state.run++; // an answer still being read is dropped
  state.busy = false;
  state.model = null;
  state.territoryId = "";
  setProgress("");
  $("#results").hidden = true;
}

/** Read the account and the model. `modelId` is "" for the one chosen at the start; `territoryId` is shown after reading. */
async function run({ modelId = "", territoryId = "" } = {}) {
  if (state.busy) return;
  const keep = modelId ? state.accountId : "";
  clearResult();
  showError("");
  const given = keep ? { id: keep } : accountIdFrom(accountInput.value);
  if (given.problem) {
    updateButtons();
    showError(given.problem);
    return;
  }
  const token = state.run;
  state.busy = true;
  state.stop = false;
  updateButtons();
  try {
    setProgress("Reading the account…");
    const progress = (t) => { if (token === state.run && !state.stop) setProgress(t); };
    const facts = DEMO ? demoFacts(given.id, modelId) : await readTerritoryFacts(state.api, { accountId: given.id, modelId }, { progress, shouldStop: () => state.stop || token !== state.run });
    if (token !== state.run) return;
    if (!facts) throw new PlainError("That account is not in this demo. Choose one under \"Things to try in this demo\".");
    state.accountId = given.id;
    state.model = analyze(facts, { timeZone: BROWSER_TZ });
    state.territoryId = territoryId && state.model.territories.has(territoryId.slice(0, 15)) ? territoryId : "";
    $("#results").hidden = false;
    draw();
  } catch (e) {
    if (token !== state.run) return;
    const w = errorWords(e, "Could not read this account. If you have been away a while, reload the Salesforce tab and try again.");
    showError(w.message, w.raw);
  } finally {
    if (token === state.run) { state.busy = false; setProgress(""); updateButtons(); }
  }
}

$("#show").addEventListener("click", () => run());
$("#stop").addEventListener("click", () => { state.stop = true; setProgress("Stopping…"); });
$("#modelSelect").addEventListener("change", (e) => run({ modelId: e.target.value }));

// ---------- the answer ----------

/** `look` sets the colour; a "No" that did not cause the rule's "no" is shown without one. */
const chip = (look, result) => el("span", { class: `chip ${look}`, text: RESULT_WORDS[result] });

/** Put the shown territory's name in the search box (empty when none is shown). */
function syncBox() {
  combo.set(state.territoryId ? row(state.model.territories.get(state.territoryId.slice(0, 15))) : null);
  combo.close();
}

function pickTerritory(id, { move = true } = {}) {
  state.territoryId = id;
  syncBox();
  drawAnswer();
  if (move) {
    const head = $("#answer .verdict");
    head?.focus({ preventScroll: true });
    $("#checkPanel").scrollIntoView({ block: "start" });
  }
}

function territoryItem(t, extra) {
  return el("li", {},
    el("button", { type: "button", class: "link terr", text: t.name, onclick: () => pickTerritory(t.id) }),
    t.path.length ? el("div", { class: "path", text: pathText(t) }) : null,
    extra ? el("div", { class: "how", text: extra }) : null);
}

function ruleCard(r) {
  const li = el("li", { class: r.active ? r.result : "off" },
    el("div", { class: "rulehead" }, el("span", { text: `Rule "${r.name}"` }), el("span", { class: `chip ${r.result}`, text: r.resultText })),
    el("div", { class: "rulesub", text: `${r.onText}. ${r.scopeText}.` }));
  if (r.lines.length) {
    li.append(el("table", { class: "lines" },
      el("thead", {}, el("tr", {}, el("th", { class: "n", text: "#" }), el("th", { text: "Line of the rule" }), el("th", { text: "The account has" }), el("th", { class: "res", text: "Result" }))),
      el("tbody", {}, r.lines.map((l) => el("tr", { class: l.fails ? "fails" : "" },
        el("td", { class: "n", text: String(l.n) }),
        el("td", {}, `${l.label} ${l.opWords} ${l.value}`, l.note ? el("span", { class: "why", text: l.note }) : null, l.hint ? el("span", { class: "why", text: l.hint }) : null),
        el("td", {}, l.account, l.why ? el("span", { class: "why", text: `May match: ${l.why}.` }) : null),
        el("td", { class: "res" }, chip(l.result === "no" && !l.fails ? "plain" : l.result, l.result)))))));
  }
  if (r.logic) li.append(el("p", { class: "logic", text: `Filter logic: ${r.logic}` }));
  if (r.problem) li.append(el("p", { class: "logic", text: r.problem }));
  return li;
}

function drawAnswer() {
  const box = $("#answer");
  const m = state.model;
  const a = m && state.territoryId ? territoryAnswer(m, state.territoryId) : null;
  if (!a) { box.replaceChildren(); return; }
  box.replaceChildren(...[
    el("p", { class: `verdict ${a.tone}`, tabindex: "-1", role: "status", text: a.headline }),
    el("p", { class: "answerpath", text: a.path }),
    ...a.notes.map((t) => el("p", { class: "answernote", text: t })),
    a.unread.length ? el("p", { class: "alert", text: a.unread.join(" ") }) : null,
    a.explanations.length ? el("div", { class: "explain" }, el("strong", { text: "Possible explanations" }), el("ul", {}, a.explanations.map((t) => el("li", { text: t }))), a.advice ? el("p", { text: a.advice }) : null) : null,
    a.rules.length ? el("ul", { class: "rules" }, a.rules.map(ruleCard)) : null,
    a.noRules ? el("p", { class: "answernote", text: "No rules are assigned to this territory." }) : null,
  ].filter(Boolean)); // replaceChildren writes "null" for a missing part
}

function drawDisagree() {
  const m = state.model;
  const nodes = [];
  if (m.disagree.length) {
    nodes.push(el("p", { text: `${m.disagree.length} ${plural(m.disagree.length, "territory", "territories")}:` }));
    nodes.push(el("ul", { class: "terrs" }, m.disagree.map((t) => territoryItem(t, t.inNow === "rule" ? "The account is there by a rule, but does not match now." : "The account matches, but is not there."))));
  }
  const summary = m.territoriesRead && m.all.length ? disagreeSummary(m) : "";
  if (summary) nodes.push(el("p", { class: disagreeWarns(m) ? "alert" : "", text: summary }));
  if (!m.territoriesRead) nodes.push(el("p", { class: "alert", text: "The territories could not be read, so this could not be checked." }));
  else if (!m.all.length) nodes.push(el("p", { text: "This model has no territories." }));
  if (m.undecided.length) {
    nodes.push(el("details", {}, el("summary", { text: `Show the ${m.undecided.length} that could not be decided` }), el("ul", { class: "terrs" }, m.undecided.map((t) => territoryItem(t)))));
  }
  $("#disagree").replaceChildren(...nodes);
}

function draw() {
  const m = state.model;
  $("#accountLine").replaceChildren(el("strong", { text: m.account.name || m.account.id }));
  const warnings = [];
  const note = (text, cls = "alert") => warnings.push(el("p", { class: cls, text }));
  const off = m.tm === "off";
  if (off) note("Territory Management (Sales Territories) is not turned on in this org, or this user cannot see it.");
  else if (!m.model) { if (unnamedText(m)) note(unnamedText(m)); } // the model's parts are hidden, so it is said here
  else if (m.model && m.model.state !== "Active") {
    if (!m.models.some((x) => x.state === "Active")) note("No model is active. The newest model is shown.");
    note("This model is not active, so saving an account does not run its rules.");
  }
  if (!off) for (const f of m.failures) note(failureText(f));
  $("#warnings").replaceChildren(...warnings);

  const select = $("#modelSelect");
  $("#modelRow").hidden = m.models.length < 2;
  select.replaceChildren(...m.models.map((x) => el("option", { value: x.id, text: `${x.name} (${x.state})` })));
  select.value = m.modelId;

  const showModel = !off && !!m.model;
  $("#modelParts").hidden = !showModel;
  if (showModel) {
    const items = m.inNow.map((t) => territoryItem(t, howText(t, m)));
    const others = otherModelsText(m);
    $("#inList").replaceChildren(...[
      !m.membersRead ? el("p", { class: "alert", text: "Could not be checked, so it is not known which territories the account is in." })
        : unnamedText(m) ? el("p", { class: "alert", text: unnamedText(m) })
          : items.length ? el("ul", { class: "terrs" }, items) : el("p", { text: "The account is in no territory of this model." }),
      others ? el("p", { class: "hint", text: others }) : null,
    ].filter(Boolean));
    syncBox();
    drawAnswer();
    drawDisagree();
  }
  $("#readAt").textContent = `Read at ${dateTimeText(m.readAt, BROWSER_TZ)}${m.apiVersion ? ` (API version ${m.apiVersion})` : ""}`;
  $("#copied").textContent = "";
  $("#copyFallback").hidden = true;
  $("#notChecked").replaceChildren(...NOT_CHECKED.map((t) => el("li", { text: t })));
  $("#notesPanel").hidden = !m.raws.length;
  $("#tech").textContent = m.raws.join("\n");
}

// ---------- the territory search ----------

const row = (t) => ({ id: t.id, label: t.name, path: pathText(t) });

const combo = makeCombo({
  input: $("#territoryInput"), list: $("#territoryList"), openOnFocus: true, emptyHint: "There are no territories in this model.",
  search: (typed) => {
    if (state.model && !state.model.territoriesRead) {
      const unread = "The territories could not be read.";
      return { rows: [], empty: unread, emptyBlank: unread };
    }
    const words = searchWords(typed);
    return { rows: (state.model?.all || []).map(row).filter((r) => matchesWords(r.path, words)), empty: "No territory found. Try a different part of the name." };
  },
  render: (r) => ({ main: r.label, small: r.path }),
  onPick: (r) => pickTerritory(r.id, { move: false }),
  onClear: () => pickTerritory("", { move: false }),
});

$("#copy").addEventListener("click", async () => {
  if (!state.model) return;
  const text = copyText(state.model, state.territoryId ? territoryAnswer(state.model, state.territoryId) : null, { orgName: state.orgName });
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

// ---------- connecting ----------

function hideOrgParts() {
  document.querySelectorAll(".org-only").forEach((n) => (n.hidden = true));
}

function tryDemo(h) {
  accountInput.value = h.account;
  updateButtons();
  run({ territoryId: h.territory || "" }).then(() => { if (h.territory) $("#checkPanel").scrollIntoView({ block: "start" }); });
}

async function connect() {
  if (DEMO) {
    state.orgName = DEMO_ORG.name;
    showDemoOrg($("#org"));
    $("#demoHints").hidden = false;
    $("#demoHintTitle").textContent = `Things to try in this demo (${DEMO_HINTS.length})`;
    $("#demoHintList").replaceChildren(...DEMO_HINTS.map((h) => el("li", {}, h.text,
      el("button", { type: "button", class: "link", onclick: () => tryDemo(h), text: `Show ${DEMO_ACCOUNTS.find((a) => a.id === h.account).name}` }))));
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
    document.title = `Why is this account in this territory, or not? – ${d.name}`;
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
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS["territory-check"], version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
