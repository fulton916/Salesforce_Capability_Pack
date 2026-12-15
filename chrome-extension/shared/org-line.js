// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The one "which org am I in" line at the top of every tool page, always in the same order:
// org name, kind badge (Sandbox / Production / not known), "Local dev server" badge (dev only), host.
// `describeOrgLine` and `orgKind` are pure (no browser); `showOrg` and `showDemoOrg` draw with `el` (textContent only).

import { el } from "./combo.js";

/** The one demo wording. It follows a "Demo" badge, so the line reads "Demo: made-up data, no org connected". */
export const DEMO_TEXT = "made-up data, no org connected";
export const UNKNOWN_KIND = "Sandbox or production: not known";

/**
 * What kind of org this is, as {label, cls}. `cls` is the badge class: "sbx", "prod" or "unknown".
 * Not known (isSandbox null or missing, and no developer or trial edition) is never "prod", so it never looks like production.
 */
export function orgKind(org) {
  const o = org || {};
  if (o.isSandbox === true) return { label: "Sandbox", cls: "sbx" };
  if (/developer|trial/i.test(o.edition || "")) return { label: o.edition, cls: "sbx" };
  if (o.isSandbox === false) return { label: "Production", cls: "prod" };
  return { label: UNKNOWN_KIND, cls: "unknown" };
}

/** The line as plain data: `items` in drawing order ({kind: "name"|"badge"|"host", text, cls?}); `name` is what pages put in document.title. */
export function describeOrgLine({ org, host = "", dev = false } = {}) {
  const o = org || {};
  const name = o.name || o.id || host || "";
  const k = orgKind(o);
  const items = [];
  if (o.name || o.id) items.push({ kind: "name", text: o.name || o.id });
  items.push({ kind: "badge", text: k.label, cls: k.cls });
  if (dev) items.push({ kind: "badge", text: "Local dev server", cls: "demo" });
  if (host) items.push({ kind: "host", text: host, cls: "host" });
  return { name, items, kindLabel: k.label, kindClass: k.cls };
}

function draw(item) {
  if (item.kind === "name") return el("strong", { text: item.text });
  if (item.kind === "badge") return el("span", { class: `badge ${item.cls}`, text: item.text });
  return el("span", { class: item.cls, text: item.text });
}

/** Draw the org line into `target`. Returns {name, kindLabel, kindClass} so the page can set document.title. */
export function showOrg(target, { org, host = "", dev = false } = {}) {
  const d = describeOrgLine({ org, host, dev });
  const parts = [];
  d.items.forEach((it, i) => { if (i) parts.push(" "); parts.push(draw(it)); });
  target.replaceChildren(...parts);
  return { name: d.name, kindLabel: d.kindLabel, kindClass: d.kindClass };
}

/** Demo mode line: a "Demo" badge and ": made-up data, no org connected" (the colon keeps it one sentence for a screen reader). */
export function showDemoOrg(target) {
  // One inline span holds badge and text, so the flex row of `.org` sees one item and the colon sits right after the badge.
  target.replaceChildren(el("span", { class: "demo-line" }, el("span", { class: "badge demo", text: "Demo" }), `: ${DEMO_TEXT}`));
}
