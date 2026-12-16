// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The shared panel every tool uses to show a planned change and save it: preview (record, field, old value, new value, count),
// the confirmation boxes, progress, results and the two downloads. It sends nothing itself: saving goes through
// `savePlan` in shared/org-write.js, which accepts only a plan a preview made there.
// Text from the org is only ever put on the page with textContent. Needs shared/change-panel.css (and pack.css).
// With the switch "Allow changes to Salesforce" off, the panel draws one sentence and no button of any kind.
// Tools hide their own change buttons with `hideUnlessAllowed`. The switch is read again on every click on Save, and a panel that is
// open turns into that sentence when the switch is turned off (the browser's storage change event, through menu-settings.js).

import { readAllowChanges, watchAllowChanges } from "./menu-settings.js";
import { savePlan, checkConfirmation, WriteError, CHANGED_TEXT, actionSpec } from "./org-write.js";
import { toCsv } from "./csv.js";

export const SHOWN_RECORDS = 50;
export const OFF_TEXT = "Changes to Salesforce are turned off; to use this, turn on \"Allow changes to Salesforce\" in the extension's Settings.";
export const AUTOMATION_TEXT = "Saving runs your org's own automation (flows, triggers, emails and so on). This preview cannot show what that does, and it can change other fields or other records too.";
export const RESTORE_TEXT = "To put the old values back, use the downloaded old-values file by hand or with an import tool; that does not undo what your org's automation did when it saved.";
export const EXACT_TEXT = "The column \"Old value (exact)\" shows exactly what was stored, in double quotes, because a spreadsheet may change how a value looks.";
export const NO_ACCESS_CHECK_TEXT = "We could not check beforehand whether you may edit these records; Salesforce checks it when saving.";
export const LEAVE_TEXT = "Changes are being saved. If you leave now, the rest will not be saved.";

/** For a tool: true when changes are allowed right now (read from Settings, never remembered). */
export const changesAllowed = () => readAllowChanges();
/** For a tool: hides these elements (its own change buttons) unless changes are allowed. Resolves to true when they show. */
export async function hideUnlessAllowed(...elements) {
  const allowed = await readAllowChanges();
  for (const e of elements.flat()) if (e) e.hidden = !allowed;
  return allowed;
}

/** What is still to type before Save works (plain words; "" when nothing). A box with something in it, or an empty box while the other one is
 *  right, is named; with both boxes empty, everything that is needed is named. `c` is checkConfirmation's answer, `typed` the two boxes' texts. */
export function confirmHint(plan, c, typed) {
  const none = typed.count === "" && typed.orgName === "";
  return [!c.countOk && (none || typed.count !== "" || (c.nameOk && typed.orgName !== "")) ? `Type ${plan.confirm.count} (the number of records) to confirm.` : "", !c.nameOk && (none || typed.orgName !== "" || c.countOk) ? `Type the org's name (${plan.confirm.orgName}) to confirm.` : ""].filter(Boolean).join(" ");
}

const plural = (n, one, many) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const SHOWN_CHARS = 200;
const clip = (s, n = SHOWN_CHARS) => (s.length > n ? s.slice(0, n) + "…" : s);
/** The same line breaks for both sides when comparing and showing: Salesforce gives \r\n, a browser's text box gives \n. Display only; nothing sent or downloaded uses it. */
export const sameBreaks = (s) => String(s ?? "").replace(/\r\n?/g, "\n");
const looks = (s) => sameBreaks(s).replace(/\s+/g, " ").trim();
export const INVISIBLE_TEXT = "Only spaces or line breaks are different.";
/** One short sentence when the old and the new value differ only in something a person cannot see (trailing spaces, kinds of spaces, line breaks); "" otherwise. */
export function invisibleNote(a, b) {
  a = String(a ?? ""); b = String(b ?? "");
  return a !== b && looks(a) === looks(b) ? INVISIBLE_TEXT : "";
}
/** The part of a long old and new value that the preview shows: [old, new]. Both get the same line breaks (\n) first. Each is cut at SHOWN_CHARS;
 *  when both are the same for that long, both start a little before the first difference instead (with "…" on the side that was cut), so the
 *  difference is in view. A value that is not cut is shown whole; a cut one has its whole text behind "Show all". */
export function clipPair(a, b, n = SHOWN_CHARS) {
  a = sameBreaks(a); b = sameBreaks(b);
  if ((a.length <= n && b.length <= n) || a.slice(0, n) !== b.slice(0, n)) return [clip(a, n), clip(b, n)];
  let d = n;
  while (d < a.length && d < b.length && a[d] === b[d]) d++;
  const from = Math.max(0, d - 30), cut = (s) => (from > 0 ? "…" : "") + s.slice(from, from + n) + (s.length > from + n ? "…" : "");
  return [cut(a), cut(b)];
}
const exact = (v) => (v === null || v === undefined ? "null" : JSON.stringify(String(v)));

// ---------- downloads (pure: they return the text of a CSV file) ----------
/** The label shown for a field: the page's own (`fieldLabel(apiName)`, when it gives a non-empty string), else the plan's. Display only. */
export function labelShown(fieldLabel, f) {
  let said;
  try { said = fieldLabel?.(f.field); } catch { said = undefined; }
  return typeof said === "string" && said ? said : f.label;
}

/** What was there before the save (updates), or what will be created (creates). One line per record and field. */
export function oldValuesCsv(plan, fieldLabel) {
  const rows = plan.rows.filter((r) => r.status === "change");
  if (plan.kind === "create") {
    return toCsv([["Record", "Field", "Field API name", "New value"], ...rows.flatMap((r) => r.fields.map((f) => [r.name, labelShown(fieldLabel, f), f.field, f.newText]))]);
  }
  return toCsv([
    ["Record Id", "Record", "Field", "Field API name", "Old value", "Old value (exact)", "New value"],
    ...rows.flatMap((r) => r.fields.map((f) => [r.id, r.name, labelShown(fieldLabel, f), f.field, f.oldText, exact(f.old), f.newText])),
  ]);
}

/** What Salesforce said for a record: every error, with its fields, one after the other. */
const says = (r) => (r.errors?.length ? r.errors.map((e) => [e.message, e.fields.length ? `(field: ${e.fields.join(", ")})` : ""].filter(Boolean).join(" ")).filter(Boolean).join(" | ") : r.message);
const RESULT_WORDS = { saved: "Saved", failed: "Not saved", changed: "Not saved (changed since the preview)", unknown: "Unknown, check in Salesforce", skipped: "Skipped", notsent: "Not sent" };
/** The results after a save. Updates: Id, field, old, new, result. Creates: new Id and result. */
export function resultsCsv(plan, result, fieldLabel) {
  if (plan.kind === "create") {
    return toCsv([
      ["New record Id", "Record", "Result", "Reason", "Salesforce message", "Salesforce field", "Values"],
      ...result.rows.map((r) => [r.newId ?? "", r.name, RESULT_WORDS[r.status], r.reason, says(r), r.salesforceFields.join("; "), r.fields.map((f) => `${f.field}=${f.newText}`).join("; ")]),
    ]);
  }
  const line = (r, f) => [r.id, r.name, (f ? labelShown(fieldLabel, f) : ""), f?.oldText ?? "", f?.newText ?? "", RESULT_WORDS[r.status], r.reason, says(r), r.salesforceFields.join("; ")];
  return toCsv([
    ["Record Id", "Record", "Field", "Old value", "New value", "Result", "Reason", "Salesforce message", "Salesforce field"],
    ...result.rows.flatMap((r) => (r.fields.length ? r.fields.map((f) => line(r, f)) : [line(r, null)])),
  ]);
}

// ---------- the panel ----------
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}
// On a narrow screen the CSS stacks each row (data-label names each cell); the roles keep it a table for a screen reader.
const table = (head, rows) => el("div", { class: "cp-wrap" }, el("table", { role: "table" }, el("thead", { role: "rowgroup" }, el("tr", { role: "row" }, head.map((h) => el("th", { role: "columnheader", text: h })))), el("tbody", { role: "rowgroup" }, rows.map((r) => el("tr", { role: "row" }, r.map((c, i) => (c instanceof Node ? el("td", { role: "cell", "data-label": head[i] }, c) : el("td", { role: "cell", "data-label": head[i], text: c }))))))));
/** A table cell for a value that may have been cut: the shown part, and when it was cut a "Show all" button that swaps in the whole text (text only). */
function valueCell(shown, full) {
  if (shown === full) return el("span", { class: "cp-valtext", text: full });
  const text = el("span", { class: "cp-valtext", text: shown }), more = el("button", { type: "button", class: "mini", "aria-expanded": "false", text: "Show all" });
  let all = false;
  more.addEventListener("click", () => { all = !all; text.textContent = all ? full : shown; text.classList.toggle("cp-full", all); more.setAttribute("aria-expanded", String(all)); more.textContent = all ? "Show less" : "Show all"; });
  return el("div", {}, text, " ", more);
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
let panelSeq = 0;
const stampName = () => new Date().toISOString().replace(/[:T]/g, "-").slice(0, 16);

/** For one second after a click on Save, the second click of a double click is dropped: a quick save has already put the result (and
 *  scrolled the page) under the pointer, and that click must not move the focus away from the result or press a button there. */
function dropSecondClick() {
  const ctl = new AbortController(), until = performance.now() + 1000;
  const drop = (e) => { if (e.detail > 1 && performance.now() < until) { e.preventDefault(); e.stopImmediatePropagation(); } };
  for (const type of ["mousedown", "mouseup", "click", "dblclick"]) document.addEventListener(type, drop, { capture: true, signal: ctl.signal });
  setTimeout(() => ctl.abort(), 1000);
}

/** The one sentence shown when changes are turned off (with a link to the Settings). */
function offNote() {
  const mark = "the extension's Settings", at = OFF_TEXT.indexOf(mark);
  const link = el("a", { href: new URL("../settings.html", import.meta.url).href, target: "_blank", rel: "noopener", text: mark });
  link.addEventListener("click", (e) => { try { if (globalThis.chrome?.runtime?.openOptionsPage) { e.preventDefault(); chrome.runtime.openOptionsPage(); } } catch { /* the plain link still works */ } });
  return el("p", { class: "cp-off", role: "status", tabindex: "-1" }, OFF_TEXT.slice(0, at), link, OFF_TEXT.slice(at + mark.length));
}

/** What the preview table shows for one value: the stored value from the plan, always, with what a person recognises in front of it
 *  when the tool gives that (a picklist's label, a lookup's name). The tool's text never replaces the stored value. */
export function valueShown(describeValue, f, side) {
  const raw = side === "old" ? f.oldText : f.newText;
  let said;
  try { said = describeValue?.(f, side); } catch { said = undefined; }
  if (typeof said === "string" && said && said !== raw) return raw ? `${said} (${raw})` : said;
  return raw || "(empty)";
}

/** Draws the panel for `plan` (from planUpdate / planCreate) inside `container`. Resolves to { destroy() } once drawn.
 *  options: onDone(result) after a save ends; onPress() the moment Save is pressed (before anything is read or sent); onStart() when the save begins
 *  (after the switch was read again), then either onDone or onAbort() (the save could not be started after all, also when the switch was off at that moment);
 *  describeValue(field, "old" | "new") -> text a person recognises, shown in front of the stored value;
 *  fieldLabel(apiName) -> the label the page calls the field (display only, in the table and the downloads; empty or a throw falls back to the plan's label). */
export async function mountChangePanel(container, plan, { onDone, onPress, onStart, onAbort, describeValue, fieldLabel } = {}) {
  container.replaceChildren();
  container.classList.add("change-panel");
  if (!(await readAllowChanges())) {
    container.append(offNote());
    return { destroy() { container.replaceChildren(); } };
  }
  const create = plan.kind === "create";
  const people = actionSpec(plan.action)?.verifiedAfter === true; // adding people: Salesforce's answer only says "accepted", the tool reads again afterwards
  const [one, many] = people ? ["person", "people"] : ["record", "records"];
  const verb = people ? "added" : create ? "created" : "changed";
  const changing = plan.rows.filter((r) => r.status === "change");
  const skipped = plan.rows.filter((r) => r.status === "blocked");
  const leave = (e) => { e.preventDefault(); e.returnValue = LEAVE_TEXT; return LEAVE_TEXT; };
  let started = false, destroyed = false, stopRequested = false, stopWatching = () => {}, focusTarget = null;
  const showOff = () => { if (destroyed) return; stopWatching(); window.removeEventListener("beforeunload", leave); container.replaceChildren(offNote()); container.firstChild.focus(); };

  const heading = el("h2", { tabindex: "-1", text: `Review: ${plural(plan.counts.toSave, one, many)} to be ${verb}` });
  const org = el("p", { class: "cp-org" },
    el("strong", { text: plan.org.name }), " ",
    el("span", { class: plan.org.isSandbox ? "badge sbx" : "badge prod", text: plan.org.label || (plan.org.isSandbox ? "Sandbox" : "Production") }),
    "");
  const counts = el("p", { class: "cp-counts", text: [`${plural(plan.counts.toSave, one, many)} will be ${verb}`, plan.counts.unchanged ? (people ? `${plural(plan.counts.unchanged, one, many)} already in the configuration` : `${plural(plan.counts.unchanged, "record", "records")} already have these values`) : "", skipped.length ? `${plural(skipped.length, one, many)} cannot be ${verb}` : ""].filter(Boolean).join(". ") + "." });

  const shown = changing.slice(0, SHOWN_RECORDS);
  const previewRows = shown.flatMap((r) => r.fields.map((f, i) => {
    const o0 = create ? "" : valueShown(describeValue, f, "old"), n0 = valueShown(describeValue, f, "new"), o = sameBreaks(o0), n = sameBreaks(n0), [co, cn] = create ? ["", clip(n)] : clipPair(o, n);
    const same = create ? "" : invisibleNote(o0, n0); // both sides have the same line breaks here, so a change of only a line break or a space is said in words
    return [i === 0 ? r.name : "", labelShown(fieldLabel, f), ...(create ? [] : [valueCell(co, o)]), same ? el("div", {}, valueCell(cn, n), el("p", { class: "hint cp-invisible", text: same })) : valueCell(cn, n)];
  }));
  const preview = changing.length
    ? el("div", {}, table(["Record", "Field", ...(create ? [] : ["Old value"]), "New value"], previewRows),
        changing.length > SHOWN_RECORDS ? el("p", { class: "hint", text: `Showing the first ${SHOWN_RECORDS} of ${changing.length.toLocaleString("en-US")} records. The download has all of them.` }) : null)
    : el("p", { class: "hint", text: "Nothing to save." });
  const skippedBox = skipped.length
    ? el("details", { class: "cp-skipped" }, el("summary", { text: `${plural(skipped.length, one, many)} cannot be ${verb}` }),
        table(["Record", "Why"], skipped.slice(0, SHOWN_RECORDS).map((r) => [r.name, r.reason])),
        skipped.length > SHOWN_RECORDS ? el("p", { class: "hint", text: `Showing the first ${SHOWN_RECORDS} of ${skipped.length}. The results download has all of them.` }) : null)
    : null;

  const oldBtn = el("button", { type: "button", text: create ? "Download what will be created (.csv)" : "Download old values (.csv)" });
  oldBtn.addEventListener("click", () => download(`${create ? "to-create" : "old-values"}-${plan.object}-${stampName()}.csv`, oldValuesCsv(plan, fieldLabel)));

  const uid = `cp${++panelSeq}`; // ids unique per panel
  const countBox = el("input", { type: "text", id: `${uid}-count`, inputmode: "numeric", autocomplete: "off", "aria-describedby": `${uid}-help` });
  const nameBox = el("input", { type: "text", id: `${uid}-name`, autocomplete: "off", "aria-describedby": `${uid}-help` });
  const help = el("p", { id: `${uid}-help`, class: "hint", "aria-live": "polite" });
  const saveBtn = el("button", { type: "button", class: "primary big", text: people ? "Add these people" : create ? "Create the records" : "Save the changes", disabled: true });
  const stopBtn = el("button", { type: "button", text: "Stop after this group", hidden: true });
  const progress = el("progress", { max: String(Math.max(plan.rows.length, 1)), value: "0", "aria-label": "Progress" });
  const progressText = el("p", { class: "cp-progress-text", role: "status", "aria-live": "polite", tabindex: "-1" });
  const progressBox = el("div", { class: "cp-progress", hidden: true }, progress, progressText, stopBtn);
  const results = el("div", { class: "cp-results", "aria-live": "off" });
  const error = el("p", { class: "error", role: "alert", hidden: true });
  let confirmBox = null;

  const typed = () => ({ count: countBox.value, orgName: nameBox.value });
  const refresh = () => {
    const c = checkConfirmation(plan, typed());
    if (!started) saveBtn.disabled = !c.ok;
    help.textContent = c.ok ? "Ready. This will save to " + plan.org.name + "." : confirmHint(plan, c, typed());
  };
  countBox.addEventListener("input", refresh);
  nameBox.addEventListener("input", refresh);
  const onEnter = (e) => { if (e.key === "Enter") { e.preventDefault(); if (!saveBtn.disabled && !started) start(); } };
  countBox.addEventListener("keydown", onEnter);
  nameBox.addEventListener("keydown", onEnter);
  // After the first click the button is only marked as disabled (aria-disabled), so a second click of a double click still lands on it
  // and the focus is put back on the progress or the result instead of being lost to the page.
  saveBtn.addEventListener("click", () => { if (started) focusTarget?.focus(); else if (!saveBtn.disabled) start(); });
  stopBtn.addEventListener("click", () => { stopRequested = true; stopBtn.disabled = true; progressText.textContent = "Stopping after this group…"; });

  async function start() {
    if (started) return; // a second click or Enter does nothing
    started = true;
    try { onPress?.(); } catch { /* the tool's listener must not break the panel */ }
    dropSecondClick();
    const on = await readAllowChanges(); // the switch is read again now, not remembered from the preview
    if (destroyed) { try { onAbort?.(); } catch { /* the tool's listener must not break the panel */ } return; } // taken away while the switch was read: nothing is drawn or saved
    if (!on) { showOff(); try { onAbort?.(); } catch { /* the tool's listener must not break the panel */ } return; }
    try { onStart?.(); } catch { /* the tool's listener must not break the panel */ }
    saveBtn.disabled = false; saveBtn.setAttribute("aria-disabled", "true"); countBox.disabled = true; nameBox.disabled = true;
    error.hidden = true;
    progressBox.hidden = false; stopBtn.hidden = false;
    progressText.textContent = "Starting…";
    focusTarget = progressText;
    progressText.focus();
    window.addEventListener("beforeunload", leave);
    let result = null;
    try {
      result = await savePlan(plan, typed(), {
        shouldStop: () => stopRequested,
        onProgress: (p) => {
          progress.value = String(p.done);
          if (p.phase === "group" || p.phase === "end") progressText.textContent = `${p.done.toLocaleString("en-US")} of ${p.total.toLocaleString("en-US")} records done: ${p.summary.saved.toLocaleString("en-US")} saved, ${(p.summary.failed + p.summary.changed + p.summary.unknown).toLocaleString("en-US")} with problems.`;
        },
      });
    } catch (e) {
      window.removeEventListener("beforeunload", leave);
      progressBox.hidden = true;
      error.textContent = e instanceof WriteError ? e.plain : "The save could not be started.";
      error.hidden = false;
      try { onAbort?.(); } catch { /* the tool's listener must not break the panel */ }
      if (e instanceof WriteError && (e.code === "NOT_CONFIRMED" || e.code === "RUN_ACTIVE")) { started = false; saveBtn.removeAttribute("aria-disabled"); countBox.disabled = false; nameBox.disabled = false; refresh(); countBox.focus(); }
      else { saveBtn.hidden = true; confirmBox?.remove(); }
      return;
    }
    window.removeEventListener("beforeunload", leave);
    progressBox.hidden = true;
    saveBtn.hidden = true; help.textContent = ""; confirmBox?.remove(); // a save that has ended is not offered again, whatever the switch says later: no button and no confirm boxes
    showResult(result);
    try { onDone?.(result); } catch { /* the tool's listener must not break the panel */ }
  }

  function showResult(result) {
    const s = result.summary;
    const bad = result.rows.filter((r) => !["saved", "skipped"].includes(r.status));
    const head = el("h2", { tabindex: "-1", text: result.stopped ? "The save stopped" : "Done" });
    const parts = [`${plural(s.saved, one, many)} ${people ? "accepted by Salesforce (checked next, by reading the configuration again)" : create ? "created" : "saved"}`, s.failed ? `${s.failed.toLocaleString("en-US")} not saved` : "", s.changed ? `${s.changed.toLocaleString("en-US")} ${CHANGED_TEXT.replace(/^Changed/, "changed").replace(/\.$/, "")}` : "", s.unknown ? `${s.unknown.toLocaleString("en-US")} unknown (check them in Salesforce)` : "", s.notsent ? `${s.notsent.toLocaleString("en-US")} not sent` : "", s.skipped ? `${s.skipped.toLocaleString("en-US")} skipped` : ""].filter(Boolean);
    const dl = el("button", { type: "button", class: "primary", text: "Download the results (.csv)" });
    dl.addEventListener("click", () => download(`results-${plan.object}-${stampName()}.csv`, resultsCsv(plan, result, fieldLabel)));
    results.replaceChildren(...[head,
      result.stopped ? el("p", { class: "alert", role: "alert", text: `Stopped because ${result.stopped}.` }) : null,
      el("p", { text: parts.join(". ") + "." }),
      bad.length ? table(["Record", "Result", "Why", "Salesforce says"], bad.slice(0, SHOWN_RECORDS).map((r) => [r.name, RESULT_WORDS[r.status], r.reason, says(r)])) : null,
      bad.length > SHOWN_RECORDS ? el("p", { class: "hint", text: `Showing the first ${SHOWN_RECORDS} of ${bad.length.toLocaleString("en-US")} records with problems. The download has all of them.` }) : null,
      el("div", { class: "actions" }, dl, create ? null : el("span", { class: "hint", text: "The old-values file from before the save is still available above." })),
      create || !(s.saved || s.unknown) ? null : el("p", { class: "hint", text: RESTORE_TEXT })].filter(Boolean));
    focusTarget = head;
    head.focus();
  }

  container.append(...[heading, org, counts,
    el("p", { class: "cp-automation", text: AUTOMATION_TEXT }),
    preview, skippedBox,
    el("div", { class: "actions" }, oldBtn),
    el("details", { class: "cp-about" }, el("summary", { text: "About this file" }), el("p", { class: "hint", text: EXACT_TEXT })),
    plan.accessChecked === false ? el("p", { class: "hint cp-access", text: NO_ACCESS_CHECK_TEXT }) : null,
    changing.length ? (confirmBox = el("fieldset", { class: "cp-confirm" },
      el("legend", { text: "Confirm" }),
      el("div", { class: "cp-field" }, el("label", { for: `${uid}-count`, text: `Type the number of ${many} to ${people ? "add" : create ? "create" : "change"} (${plan.confirm.count})` }), countBox),
      plan.confirm.needsOrgName ? el("div", { class: "cp-field" }, el("label", { for: `${uid}-name`, text: `This org is not a sandbox. Type its name (${plan.confirm.orgName})` }), nameBox) : null,
      help, el("div", { class: "actions" }, saveBtn))) : null,
    error, progressBox, results].filter(Boolean));
  refresh();
  if (changing.length) countBox.focus(); else heading.focus();
  stopWatching = watchAllowChanges(async () => { if (!started && !(await readAllowChanges()) && !destroyed) showOff(); }); // never from the event's own value
  return { destroy() { destroyed = true; stopWatching(); window.removeEventListener("beforeunload", leave); container.replaceChildren(); } };
}
