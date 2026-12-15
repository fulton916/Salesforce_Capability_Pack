// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { isSalesforceHost } from "./shared/sfconn.js";
import { recordIdFromUrl } from "./shared/recordid.js";
import { parseUrlContext, contextQuery } from "./shared/urlcontext.js";
import { cleanUrl } from "./shared/pageurl.js";
import { TOOLS, SECTIONS } from "./shared/tool-list.js";
import { createSettingsStore, menuSections, menuGroups, filterTools, demoOptions } from "./shared/menu-settings.js";
import { issueUrl, FEEDBACK_TOOLS, versionText } from "./shared/feedback.js";

const state = document.getElementById("state");
const hostEl = document.getElementById("host");
const menu = document.getElementById("menu");
const devMenu = document.getElementById("menu-dev");
const devDetails = document.getElementById("dev-details");
const devSummary = document.getElementById("dev-summary");
const filterBox = document.getElementById("filter");

// A demo for looking at the menu in a normal browser tab (menu.html?demo=1); see demoOptions in
// shared/menu-settings.js. A click opens the tool's own page with ?demo=1 in a new tab.
let runtimeId = true; // cannot tell: assume the extension
try { runtimeId = !!globalThis.chrome?.runtime?.id; } catch { /* keep true */ }
const demo = demoOptions(globalThis.location?.search, runtimeId);

// chrome.tabs is missing when the popup is served outside the extension.
let tab = null;
if (demo) {
  const DEMO_HOST = "demo.my.salesforce.com"; // made up; never contacted
  tab = { url: demo.off ? "about:blank" : `https://${DEMO_HOST}/lightning/${demo.home ? "page/home" : "r/Account/001000000000001AAA/view"}` };
} else {
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch { /* not running as an extension */ }
}
const recordId = recordIdFromUrl(tab?.url || "");
let host = null;
try { host = new URL(tab?.url || "").hostname; } catch { /* not a URL */ }

const inOrg = isSalesforceHost(host);

if (inOrg) {
  state.textContent = "Connected to this org:";
  hostEl.textContent = host;
} else {
  state.className = "notice";
  state.textContent = "Open a Salesforce page, then click this icon again.";
}

// Wait for both settings (which tools are on, and their order) before drawing, so the menu never shows
// a tool and then hides it, or draws in one order and then another.
const settings = await createSettingsStore(TOOLS).getState();
if (demo?.devtools) settings.showDeveloper = true; // demo only
// Developer tools are drawn only when the person turned them on; their heading only when one shows.
const sections = menuSections(TOOLS, settings.hidden, settings.order, settings.showDeveloper);
// Headings only when every section's tools sit together in the person's order; otherwise one flat list in that order.
const allGroups = menuGroups(sections.main, SECTIONS);

// Opens the Settings page (works with or without a Salesforce tab), then closes the menu.
async function openSettings() {
  try {
    await chrome.runtime.openOptionsPage();
  } catch {
    try { await chrome.tabs.create({ url: chrome.runtime.getURL("settings.html") }); } catch { window.open("settings.html", "_blank"); }
  }
  window.close();
}

async function openTool(tool) {
  const record = tool.needsRecord && recordId ? `&record=${encodeURIComponent(recordId)}` : "";
  let extra = "";
  if (tool.context) extra = contextQuery(parseUrlContext(tab?.url)); // object and field only; never the address itself
  // Only the path and filterName of the address go along; sid, tokens and the hash never do.
  if (tool.withPageAddress) extra = `url=${encodeURIComponent(cleanUrl(tab?.url || ""))}`;
  const query = `?host=${encodeURIComponent(host)}${record}${extra ? "&" + extra : ""}`;
  if (demo) { window.open(`${tool.page}${query}&demo=1`, "_blank"); return; }
  await chrome.tabs.create({ url: chrome.runtime.getURL(`${tool.page}${query}`) });
  window.close();
}

function addTool(tool, into) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.disabled = !inOrg;
  const title = document.createElement("span");
  title.className = "tool-title";
  title.textContent = tool.title;
  btn.append(title);
  if (inOrg) { // not on a Salesforce tab: titles only, so the list stays short
    const desc = document.createElement("span");
    desc.className = "tool-desc";
    desc.textContent = tool.needsRecord && !recordId ? tool.noRecordDescription : tool.description;
    btn.append(desc);
    btn.addEventListener("click", () => openTool(tool));
  }
  into.append(btn);
}

function heading(text) {
  const h = document.createElement("h2");
  h.className = "group";
  h.textContent = text;
  return h;
}

let openBeforeFilter = false; // whether the person had the developer tools open before they started typing
let lastText = "";

function render() {
  const text = filterBox.value.trim();
  const shownMain = new Set(filterTools(sections.main, text));
  const shownDev = filterTools(sections.developer, text);
  menu.replaceChildren();
  devMenu.replaceChildren();
  for (const group of allGroups) {
    const tools = group.tools.filter((t) => shownMain.has(t));
    if (tools.length === 0) continue;
    if (group.label) menu.append(heading(group.label));
    const list = document.createElement("div");
    list.className = "list";
    for (const tool of tools) addTool(tool, list);
    menu.append(list);
  }
  if (sections.none) {
    const none = document.createElement("p");
    none.className = "hint";
    none.append("All tools are hidden. ");
    const open = document.createElement("a");
    open.href = "settings.html";
    open.textContent = "Open Settings to show them again";
    open.addEventListener("click", (event) => { event.preventDefault(); openSettings(); });
    none.append(open, ".");
    menu.append(none);
  }
  const showDev = sections.showDeveloperHeading && (text === "" || shownDev.length > 0);
  devDetails.hidden = !showDev;
  if (showDev) {
    devSummary.textContent = `Developer tools (${shownDev.length})`;
    for (const tool of shownDev) addTool(tool, devMenu);
    // While a filter finds a developer tool the list opens by itself; when the filter is cleared it goes back
    // to how the person had it before they typed.
    if (text !== "" && lastText === "") openBeforeFilter = devDetails.open;
    if (text !== "") devDetails.open = true;
    else if (lastText !== "") devDetails.open = openBeforeFilter;
  }
  lastText = text;
  if (text !== "" && shownMain.size === 0 && shownDev.length === 0) {
    const none = document.createElement("p");
    none.className = "empty";
    none.textContent = `No tool matches \u201c${text}\u201d.`;
    menu.append(none);
  }
}
render();

// The filter box is for a Salesforce tab only (on any other tab every tool is switched off).
if (inOrg && !sections.none) {
  filterBox.hidden = false;
  filterBox.focus();
  const buttons = () => [...menu.querySelectorAll("button"), ...(devDetails.open && !devDetails.hidden ? devMenu.querySelectorAll("button") : [])];
  filterBox.addEventListener("input", render);
  filterBox.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && filterBox.value !== "") {
      event.preventDefault();
      filterBox.value = "";
      render();
    } else if (event.key === "Enter") {
      const all = buttons();
      if (all.length === 1) { event.preventDefault(); all[0].click(); }
    } else if (event.key === "ArrowDown") {
      const first = buttons()[0];
      if (first) { event.preventDefault(); event.stopPropagation(); first.focus(); } // not on to the document handler: it would move on to the second
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && buttons().includes(document.activeElement)) { // Escape on a tool: back to the box, cleared
      event.preventDefault();
      filterBox.value = "";
      render();
      filterBox.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const all = buttons();
    const i = all.indexOf(document.activeElement);
    if (i < 0) return;
    event.preventDefault();
    if (event.key === "ArrowDown") (all[i + 1] || all[i]).focus();
    else (i === 0 ? filterBox : all[i - 1]).focus();
  });
}

document.getElementById("settings").addEventListener("click", (event) => { event.preventDefault(); openSettings(); });

// Report a bug / suggest an improvement. Works without a Salesforce tab. Only the tool name,
// extension version and browser go into the link; the person submits on GitHub themselves.
let manifestVersion = "";
try { manifestVersion = chrome.runtime.getManifest().version; } catch { /* not an extension */ }
document.getElementById("version").textContent = manifestVersion ? `v${manifestVersion}` : "dev";
for (const [id, kind] of [["report-bug", "bug"], ["suggest", "enhancement"]]) {
  const link = document.getElementById(id);
  const urlFor = () => issueUrl({ kind, tool: FEEDBACK_TOOLS.menu, version: versionText(manifestVersion, navigator) });
  link.href = urlFor(); // so hovering shows where it goes
  link.addEventListener("click", async (event) => {
    event.preventDefault();
    const url = urlFor();
    try { await chrome.tabs.create({ url }); } catch { window.open(url, "_blank", "noopener,noreferrer"); }
    window.close();
  });
}
