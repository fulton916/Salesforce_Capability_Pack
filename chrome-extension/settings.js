// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { TOOLS } from "./shared/tool-list.js";
import { createSettingsStore, moveInGroup, placeInGroup, groupEdges, dropIndexInGroup, groupOf, settingsSections } from "./shared/menu-settings.js";

import { createSettingsPage, createAllowSwitch } from "./settings-logic.js";

const store = createSettingsStore(TOOLS);
const lists = { main: document.getElementById("tools"), developer: document.getElementById("dev-tools") };
const devSection = document.getElementById("dev-section");
const devBox = document.getElementById("dev-switch");
const status = document.getElementById("status");
const rows = new Map(); // tool id -> { li, box, up, down, group }
let order = TOOLS.map((t) => t.id); // the order shown now (what the person last did, then what is stored)
let showDeveloper = false;          // the developer switch shown now
let dragId = null;       // the tool being dragged
let waitingDraw = null;  // a redraw that arrived during a drag: [hidden, order, showDeveloper]

function say(text, bad) {
  status.textContent = text;
  status.className = bad ? "bad" : "";
}

// Which parts of the page exist now (decided by settingsSections in shared/menu-settings.js):
// no developer tool in the list = no developer section; the developer rows only while the switch is on.
function showSections() {
  const plan = settingsSections(TOOLS, order, showDeveloper);
  devSection.hidden = !plan.hasDeveloperSection;
  lists.developer.hidden = !plan.listDeveloper;
  devBox.checked = showDeveloper;
}

// Put the rows in `order` (each group in its own list) and set which arrow buttons work. `keep` is the
// button that had the keyboard before (it may have been moved in the page, or have just been switched off).
function showOrder(keep) {
  const plan = settingsSections(TOOLS, order, showDeveloper);
  for (const group of ["main", "developer"]) {
    const list = lists[group];
    plan[group].forEach((id, i) => {
      const li = rows.get(id).li;
      if (list.children[i] !== li) list.insertBefore(li, list.children[i] || null); // only rows out of place move
    });
  }
  for (const id of order) {
    const row = rows.get(id);
    const edge = groupEdges(order, TOOLS, id);
    row.up.disabled = edge.first;
    row.down.disabled = edge.last;
  }
  if (keep && keep.isConnected) {
    let target = keep;
    if (target.disabled) target = target.dataset.dir === "up" ? target.nextElementSibling : target.previousElementSibling;
    if (target && !target.disabled) target.focus({ preventScroll: true });
  }
}

function draw(hidden, newOrder, newShowDeveloper) {
  if (dragId) { waitingDraw = [hidden, newOrder, newShowDeveloper]; return; } // do not shuffle rows under a drag
  const off = new Set(hidden);
  for (const [id, row] of rows) row.box.checked = !off.has(id);
  if (Array.isArray(newOrder)) order = [...newOrder];
  showDeveloper = newShowDeveloper === true;
  showSections();
  const active = document.activeElement;
  showOrder((lists.main.contains(active) || lists.developer.contains(active)) && active.tagName === "BUTTON" ? active : null);
}

const page = createSettingsPage(store, { draw, say });

if (!store.persistent) document.getElementById("notkept").hidden = false;

function moveBy(id, delta, button) {
  const next = moveInGroup(order, TOOLS, id, delta); // moves stay inside the tool's own group
  if (next.join("\n") === order.join("\n")) return;
  order = next;
  showOrder(button); // the rows show the change at once; the save follows
  page.move(id, delta);
}

function placeAt(id, to) { // `to` is a place inside the tool's own group (0 = first)
  const next = placeInGroup(order, TOOLS, id, to);
  if (next.join(",") === order.join(",")) return;
  order = next;
  showOrder(null);
  page.place(id, to);
}

function arrow(tool, dir, text) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.dir = dir;
  button.textContent = dir === "up" ? "↑" : "↓";
  button.setAttribute("aria-label", `Move ${tool.title} ${dir}`);
  button.title = text;
  button.addEventListener("click", () => { moveBy(tool.id, dir === "up" ? -1 : 1, button); });
  return button;
}

function clearMarks() {
  for (const { li } of rows.values()) li.classList.remove("drop-before", "drop-after", "dragging");
}

for (const tool of TOOLS) {
  const li = document.createElement("li");
  li.draggable = true;
  const grip = document.createElement("span");
  grip.className = "grip";
  grip.setAttribute("aria-hidden", "true");
  grip.title = "Drag to move";
  grip.textContent = "⋮⋮";
  const label = document.createElement("label");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.addEventListener("change", () => { page.toggle(tool.id, box.checked); });
  const text = document.createElement("span");
  const title = document.createElement("span");
  title.className = "tool-title";
  title.textContent = tool.title;
  const desc = document.createElement("span");
  desc.className = "tool-desc";
  desc.textContent = tool.description;
  text.append(title, desc);
  label.append(box, text);
  const move = document.createElement("div");
  move.className = "move";
  const up = arrow(tool, "up", "Move up");
  const down = arrow(tool, "down", "Move down");
  move.append(up, down);
  li.append(grip, label, move);

  // Dragging works inside a group only: a drop on a row of the other group does nothing.
  const isAfter = (event) => {
    const box2 = li.getBoundingClientRect();
    return event.clientY > box2.top + box2.height / 2;
  };
  li.addEventListener("dragstart", (event) => {
    if (event.target !== li) return;
    dragId = tool.id;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", tool.id);
    li.classList.add("dragging");
  });
  li.addEventListener("dragover", (event) => {
    if (!dragId || dropIndexInGroup(order, TOOLS, dragId, tool.id, false) === null) return; // not allowed here
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const after = isAfter(event);
    li.classList.toggle("drop-after", after);
    li.classList.toggle("drop-before", !after);
  });
  li.addEventListener("dragleave", () => { li.classList.remove("drop-before", "drop-after"); });
  li.addEventListener("drop", (event) => {
    if (!dragId) return;
    const to = dropIndexInGroup(order, TOOLS, dragId, tool.id, isAfter(event));
    if (to === null) { clearMarks(); return; } // across groups: nothing happens
    event.preventDefault();
    const moving = dragId;
    clearMarks();
    placeAt(moving, to);
  });
  li.addEventListener("dragend", () => {
    dragId = null;
    clearMarks();
    if (waitingDraw) { const w = waitingDraw; waitingDraw = null; draw(...w); }
  });

  lists[groupOf(tool)].append(li);
  rows.set(tool.id, { li, box, up, down });
}

devBox.addEventListener("change", () => {
  showDeveloper = devBox.checked;
  showSections(); // the rows appear or go at once; the save follows
  page.setShowDeveloper(devBox.checked);
});

const allowBox = document.getElementById("allow-switch");
const allowStatus = document.getElementById("allow-status");
const allow = createAllowSwitch(store, {
  show(on) { allowBox.checked = on === true; },
  say(text, bad) { allowStatus.textContent = text; allowStatus.className = bad ? "allow-status bad" : "allow-status"; },
}, () => store.getAllowChangesStrict()); // a read that fails is told apart from a real off
if (!store.persistent) { allowBox.disabled = true; allowStatus.textContent = "This page is not running inside the extension, so this setting cannot be kept and stays off."; }
allowBox.addEventListener("change", () => { allow.set(allowBox.checked); });

await page.load();
await allow.load();

document.getElementById("show-all").addEventListener("click", () => { page.showAll(); });
document.getElementById("reset-order").addEventListener("click", () => {
  order = TOOLS.map((t) => t.id); // the rows show the default order at once (both groups); the save follows
  showOrder(null);
  page.resetOrder();
});
