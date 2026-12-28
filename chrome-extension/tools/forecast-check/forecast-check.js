// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { SfApi, findSession, isSalesforceHost, useNewestVersion } from "../../shared/sfconn.js";
import { readOrg } from "../../shared/sfread.js";
import { errorWords, connectErrorWords, SessionLookupError } from "../../shared/permission-logic.js";
import { el, makeCombo } from "../../shared/combo.js";
import { showOrg as drawOrg, showDemoOrg } from "../../shared/org-line.js";
import { startLiveReload } from "../../shared/livereload.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "../../shared/feedback.js";
import { NEVER_CHECKED, NOBODY_TO_CHECK, NO_ROLE, PAGE_ROWS, analyze, countWords, csvName, csvText, foldedMatches, linkUrl, linkWords, narrow, pickerRows, placeFilter, plural, scopeWords, searchWords } from "./forecast-check-logic.js";
import { readForecastCheck } from "./forecast-check-read.js";
import { makeBrowse } from "./forecast-check-browse.js";
import { DEMO_CASES, demoFetch } from "./forecast-check-demo.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const DEV = params.has("dev"); // served by dev/dev_server.py, which forwards API calls to the org
const HOST = params.get("host");
const LINK_HOST = !DEMO && HOST && isSalesforceHost(HOST) ? HOST : null;

const $ = (sel) => document.querySelector(sel);

let manifestVersion = "";
try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* dev server */ }

// Kept in memory for this page only.
const state = { api: null, model: null, query: "", place: "", below: true };
const nf = (n) => Number(n).toLocaleString("en-US");
const searching = () => searchWords(state.query).length > 0;
const filtering = () => !!state.place;
const narrowed = () => searching() || filtering();

function showError(msg, raw) {
  const box = $("#error");
  box.hidden = !msg;
  box.replaceChildren();
  if (!msg) return;
  box.append(msg);
  if (raw) box.append(el("details", { class: "tech" }, el("summary", { text: "Technical details" }), el("div", { text: raw })));
}
const setProgress = (t) => { $("#progress").textContent = t || ""; };

// ---------- the answer ----------

function listInto(box, lines) {
  box.hidden = !lines.length;
  box.replaceChildren(...lines.map((t) => el("li", { text: t })));
}

/** The names behind a count: written out when there are a few, folded (never cut) when there are many. A searched word
 *  that only a folded name has is pointed out under the fold. */
function names(check, f) {
  if (!f.items.length) return null;
  if (f.items.length <= 5) return el("p", { class: "people", text: `${f.itemsTitle}: ${f.items.join("; ")}` });
  const hit = foldedMatches(check, f, state.query);
  return [
    el("details", {}, el("summary", { text: `${f.itemsTitle}: show all ${f.items.length}` }), el("p", { class: "people", text: f.items.join("; ") })),
    hit ? el("p", { class: "people matches", text: `Your search matches: ${hit.names.join("; ")}${hit.more ? ` and ${nf(hit.more)} more in the list` : ""}` }) : null,
  ];
}

/** A username that wraps only before "@" or after ".", not in the middle of a word. */
function username(text) {
  return el("span", { class: "api" }, text.split(/(?<=\.)|(?=@)/).flatMap((piece, i) => (i ? [el("wbr"), piece] : [piece])));
}

/** A link into Setup (nothing in the demo, or without a Salesforce host). */
function setupLink(link) {
  const href = LINK_HOST ? linkUrl(LINK_HOST, link) : null;
  return href ? el("a", { href, target: "_blank", rel: "noopener noreferrer", text: linkWords(link) }) : null;
}

/** A row: the short instruction and what is particular to this row. The full instruction is above the table ("How to
 *  fix"); only the link to a person's own Setup page is in the row. */
function findingRow(check, f) {
  const link = f.link?.user ? setupLink(f.link) : null;
  return el("tr", {},
    el("th", { scope: "row", tabindex: "-1" }, f.name, f.username ? username(f.username) : null),
    check.contextHeader ? el("td", { text: check.contextHeader === "Kind" ? f.kind : f.place }) : null,
    el("td", {}, f.rowWhat, names(check, f)),
    el("td", { class: "fix" }, f.short, (f.extra || []).map((t) => el("div", { class: "extra", text: t })), link ? el("div", {}, link) : null));
}

function howToFix(check) {
  // each general Setup page once
  const links = [...new Set(check.findings.map((f) => f.link?.page).filter(Boolean))].map((page) => setupLink({ page })).filter(Boolean);
  return el("div", { class: "howto" },
    el("h3", { text: "How to fix" }),
    el("ul", {}, check.how.map((h) => el("li", {}, el("strong", { text: `${h.label}: ` }), h.text))),
    links.length ? el("p", {}, links) : null);
}

/** The table with the first rows, and under it what is not drawn yet with the buttons that draw it. */
function findingTable(check, found) {
  let drawn = Math.min(PAGE_ROWS, found.length);
  const body = el("tbody", {}, found.slice(0, drawn).map((f) => findingRow(check, f)));
  const table = el("table", { class: "gaps" },
    el("colgroup", {}, el("col", { class: "name" }), check.contextHeader ? el("col", { class: "context" }) : null, el("col", {}), el("col", { class: "fix" })),
    el("thead", {}, el("tr", {},
      el("th", { scope: "col", text: check.nameHeader }),
      check.contextHeader ? el("th", { scope: "col", text: check.contextHeader }) : null,
      el("th", { scope: "col", text: check.whatHeader }),
      el("th", { scope: "col", text: "Where to fix it" }))),
    body);
  if (found.length <= PAGE_ROWS) return [table];

  const more = el("div", { class: "more-rows" });
  const show = (upTo) => {
    const rows = found.slice(drawn, upTo).map((f) => findingRow(check, f));
    drawn += rows.length;
    body.append(...rows);
    drawMore();
    rows[0]?.querySelectorAll("th")[0]?.focus(); // carry on from the first new row
  };
  const button = (text, upTo) => {
    const b = el("button", { type: "button", text });
    b.addEventListener("click", () => show(upTo()));
    return b;
  };
  const drawMore = () => more.replaceChildren(
    el("span", { role: "status", text: `Showing ${nf(drawn)} of ${nf(found.length)}` }),
    ...(drawn < found.length ? [button(`Show ${nf(Math.min(PAGE_ROWS, found.length - drawn))} more`, () => drawn + PAGE_ROWS), button(`Show all ${nf(found.length)}`, () => found.length)] : []));
  drawMore();
  return [table, more];
}

/** Every role or territory a part could not judge, folded (the reason itself names only a few). */
function affectedList(p) {
  if (!p.affected || p.affected.length <= 3) return null;
  return el("details", { class: "unread-list" },
    el("summary", { text: `Show all ${nf(p.affected.length)} ${p.label.toLowerCase()} not checked` }),
    el("p", { text: p.affected.map((a) => a.name).join("; ") }));
}

/** What a check without any gap says. During a search or filter it is said that there is none at all. */
function noneWords(check) {
  if (check.state !== "checked" && check.state !== "partial") return "";
  if (check.nobody) return NOBODY_TO_CHECK;
  const parts = check.state === "partial" ? " in the parts that were checked" : "";
  if (narrowed()) return `This check has no gaps at all${parts}, whatever you search for or pick.`;
  return `Nothing found${parts}.`;
}

/** What a check says when it has gaps and the search or filter leaves none. */
function noMatchWords(total) {
  const picked = state.place === NO_ROLE ? "people with no role" : "the role or territory you picked";
  const what = !filtering() ? "No match for your search." : searching() ? `No match for your search for ${picked}.` : `Nothing for ${picked}.`;
  return `${what} This check has ${nf(total)} ${plural(total, "gap", "gaps")}, not shown.`;
}

function checkPanel(check, found) {
  const several = check.parts.length > 1;
  const line = (p) => [el("p", { class: p.state === "not-used" ? "unused" : "unread", text: `Not checked${several ? ` (${p.label})` : ""}: ${p.reason}.` }), affectedList(p)];
  const none = noneWords(check);
  const total = check.findings.length;
  let list = none ? [el("p", { class: "empty small", text: none })] : [];
  if (total && !found.length) list = [el("p", { class: "nomatch", text: noMatchWords(total) })];
  else if (total) list = [howToFix(check), ...findingTable(check, found)];
  return el("section", { class: "panel check-panel", id: `check-${check.id}` },
    el("h2", { text: `${check.title} (${countWords(check, narrowed() ? found.length : undefined)})` }),
    el("p", { class: "hint", text: check.why }),
    check.parts.filter((p) => p.state !== "checked").flatMap(line),
    check.notes.map((t) => el("p", { class: "unread", text: t })),
    list);
}

function overviewRow(check, found) {
  const cls = check.state === "not-checked" || check.state === "partial" ? "unrun" : check.state === "not-used" ? "unused" : check.findings.length ? "found" : "";
  return el("li", {}, el("a", { href: `#check-${check.id}`, text: check.title }), el("span", { class: `n ${cls}`, text: countWords(check, narrowed() ? found.length : undefined) }));
}

const SHORT_NAMES = { "role-manager": "Roles without a manager", "inactive-manager": "Inactive managers", "inactive-allowed": "Inactive users", "no-quota": "No quota", "territory-manager": "Territories without a manager" };

/** The search bar's second row: one link per check with what the search and filter leave of it. */
function barCount(check, found) {
  const count = check.state === "not-checked" || check.state === "not-used" ? countWords(check) : `${nf(found.length)}${check.state === "partial" ? ", not all checked" : ""}`;
  return el("a", { href: `#check-${check.id}`, text: `${SHORT_NAMES[check.id]} ${count}` });
}

/** The search bar's height, so headings and jumps land below it. */
function fitBar() {
  const height = $("#searchBar").offsetHeight;
  if (height) $("#results").style.setProperty("--bar-h", `${height}px`);
}

/** Everything the search and filter change: the counts, the checks and their rows (each check starts again at its first rows). */
function drawResults() {
  const { model } = state;
  const filter = placeFilter(model.places, state.place, state.below);
  const found = model.checks.map((c) => narrow(c.findings, state.query, filter));
  const on = narrowed();
  const matched = found.reduce((n, list) => n + list.length, 0);
  $("#overview").replaceChildren(...model.checks.map((c, i) => overviewRow(c, found[i])));
  $("#checks").replaceChildren(...model.checks.map((c, i) => checkPanel(c, found[i])));
  $("#searchCount").textContent = on ? `Showing ${nf(matched)} of ${nf(model.total)} ${plural(model.total, "gap", "gaps")}` : `${nf(model.total)} ${plural(model.total, "gap", "gaps")}`;
  const place = model.places.options.find((o) => o.id === state.place);
  // the box cuts off a long label: the tooltip has all of it
  if (place) $("#place").setAttribute("title", place.path ? `${place.box} · under ${place.path}` : place.box);
  else $("#place").removeAttribute("title");
  // its space is kept while it is hidden (visibility), so nothing in the bar's first row moves
  $("#belowLabel").className = place?.hasBelow ? "below" : "below off";
  $("#clearSearch").hidden = !state.query && !state.place;
  $("#barCounts").hidden = !on;
  $("#barCounts").replaceChildren(...(on ? model.checks.flatMap((c, i) => (i ? [" · ", barCount(c, found[i])] : [barCount(c, found[i])])) : []));
  const shows = [searching() ? "the search" : "", filtering() ? "the filter" : ""].filter(Boolean);
  $("#csvNote").hidden = !on;
  $("#csvNote").textContent = on ? `The CSV has every gap (${nf(model.total)}), whatever ${shows.join(" and ")} ${shows.length > 1 ? "show" : "shows"}.` : "";
  fitBar();
}

/** Draw again after the search or filter changed. Scrolled down the results: start again at the first check, under the bar. */
function refine() {
  drawResults();
  if ($("#searchBar").getBoundingClientRect?.().top <= 0) $("#checks").scrollIntoView();
}

function search(query) {
  if (!state.model || query === state.query) return;
  state.query = query;
  refine();
}

function pickPlace(id) {
  if (!state.model || id === state.place) return;
  state.place = id;
  state.below = true;
  $("#below").checked = true;
  refine();
}

const placeBox = makeCombo({
  input: $("#place"),
  list: $("#placeList"),
  search: (typed) => pickerRows(state.model.places, typed),
  render: (o) => ({ main: o.main, small: [o.kind, o.path ? `under ${o.path}` : "", `${nf(o.gaps)} ${plural(o.gaps, "gap", "gaps")}`].filter(Boolean).join(" · ") }),
  text: (o) => o.box,
  onPick: (o) => pickPlace(o.id),
  onClear: () => pickPlace(""),
});
// emptied by typing: the filter goes at once, not only when the box is left
$("#place").addEventListener("input", () => {
  if ($("#place").value !== "" || !state.place) return;
  placeBox.set(null);
  pickPlace("");
});
// the same places as a tree, for who does not know a name
const browse = makeBrowse({
  button: $("#browse"),
  panel: $("#browsePanel"),
  note: $("#browseNote"),
  box: $("#placeTree"),
  picked: () => state.place,
  onOpen: () => placeBox.close(),
  onPick: (o) => {
    placeBox.set(o);
    pickPlace(o.id);
  },
});
for (const what of ["click", "input"]) $("#place").addEventListener(what, () => browse.close()); // never the list and the tree together
$("#below").addEventListener("change", () => {
  state.below = !!$("#below").checked;
  refine();
});

let typing = 0;
$("#search").addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(() => search($("#search").value), 120);
});
$("#clearSearch").addEventListener("click", () => {
  clearTimeout(typing);
  $("#search").value = "";
  placeBox.set(null);
  placeBox.close();
  browse.close();
  state.query = "";
  state.place = "";
  refine();
  $("#search").focus();
});
if (typeof ResizeObserver === "function") new ResizeObserver(fitBar).observe($("#searchBar"));

function draw(model) {
  state.model = model;
  state.query = "";
  state.place = "";
  placeBox.set(null);
  browse.reset(model.places.tree);
  const off = model.forecasting === "off";
  $("#hero").dataset.tone = model.headline.tone;
  $("#headline").textContent = model.headline.text;
  $("#turnOn").hidden = !off;
  const settings = off ? setupLink({ page: "Forecasting3Settings" }) : null;
  $("#turnOnLink").replaceChildren(...(settings ? [" ", settings] : []));
  listInto($("#failedList"), model.failed);
  listInto($("#skippedList"), model.skipped);
  $("#overview").hidden = off;
  $("#scope").replaceChildren(...scopeWords(model).map((t) => el("p", { text: t })));
  $("#actions").hidden = off;
  $("#downloaded").textContent = "";
  $("#readAt").textContent = `Read at ${new Date(model.readAt).toLocaleString()}${model.apiVersion ? ` (API version ${model.apiVersion})` : ""}.`;
  $("#searchBar").hidden = !model.total;
  $("#search").value = "";
  drawResults();
  $("#notesPanel").hidden = !model.raws.length;
  $("#tech").textContent = model.raws.join("\n");
  $("#results").hidden = false;
}

$("#neverList").replaceChildren(...NEVER_CHECKED.map((t) => el("li", { text: t })));

$("#csv").addEventListener("click", () => {
  if (!state.model) return;
  const url = URL.createObjectURL(new Blob([csvText(state.model)], { type: "text/csv;charset=utf-8" }));
  const a = el("a", { href: url, download: csvName(state.model, new Date()) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  const n = state.model.total;
  $("#downloaded").textContent = `Downloaded ${nf(n)} ${plural(n, "gap", "gaps")}${state.model.incomplete || state.model.skipped.length ? "; the file says what was not checked" : ""}.`;
});

// ---------- connecting ----------

function hideOrgParts() {
  document.querySelectorAll(".org-only").forEach((n) => (n.hidden = true));
}

async function connect() {
  if (DEMO) {
    const chosen = params.get("case") || "";
    state.api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", fetchImpl: demoFetch(chosen) });
    showDemoOrg($("#org"));
    $("#demoHints").hidden = false;
    $("#demoHintTitle").textContent = `Things to try in this demo (${DEMO_CASES.length})`;
    $("#demoHintList").replaceChildren(...DEMO_CASES.map((c) => el("li", {},
      c.id === chosen ? el("strong", { text: `${c.text} (shown)` }) : el("a", { href: `?demo=1${c.id ? `&case=${c.id}` : ""}`, text: c.text }))));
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
    document.title = `Forecast setup check – ${d.name}`;
    return true;
  } catch (e) {
    state.api = null;
    $("#org").textContent = `Could not connect${HOST ? " to " + HOST : ""}.`;
    hideOrgParts();
    const w = connectErrorWords(e, HOST);
    showError(w.message, w.raw);
    return false;
  }
}

async function load() {
  try {
    const facts = await readForecastCheck(state.api, { progress: setProgress });
    draw(analyze(facts));
  } catch (e) {
    const w = errorWords(e, "Could not read the forecast setup. If you have been away a while, reload the Salesforce tab and try again.");
    showError(w.message, w.raw);
  } finally {
    setProgress("");
  }
}

connect().then((ok) => { if (ok) return load(); }).catch((e) => showError("Something went wrong while starting.", e?.message || String(e)));
startLiveReload();

// Header links to GitHub's new-issue form. Only tool, extension version and browser go in the link.
{
  const version = versionText(manifestVersion, navigator);
  const link = (text, kind) => el("a", { href: issueUrl({ kind, tool: FEEDBACK_TOOLS.forecast, version }), target: "_blank", rel: "noopener noreferrer", text });
  $("#feedback").replaceChildren(link("Report a bug", "bug"), " · ", link("Suggest an improvement", "enhancement"));
}
