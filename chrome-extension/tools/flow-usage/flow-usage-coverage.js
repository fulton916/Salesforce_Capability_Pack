// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The coverage list of the "Where is it used?" page: for one field, one line per place that could use it (for a text or record Id
// search only the two places such a search looks in, flows and Apex), each saying
// "Checked: N found", "Checked: none found", "Checked X of Y ..." (read in part) or "Not checked: <reason>". Pure: no
// browser, no network. The page feeds in the flow results, what Salesforce's dependency list returned and what the place
// readers returned (see flow-usage-readers.js); this file turns them into lines, a summary, ticket text and CSV rows.
//
// The rule it keeps: it never says a field is "not used" unless every place was checked in full and none found it.

import { flowKey } from "./flow-usage-scan.js";
import { normalizeRows, splitFlows, groupItems, kindLabel, versionsNote, flowLists, missedHelp, CAVEAT, capText, NOT_FOUND_TEXT, failureText, unsupportedText, standardText, withoutFlowClaim, LIST_LIMIT } from "./flow-usage-places.js";

import { NON_QUERYABLE_OBJECTS } from "./flow-usage-read.js";

/** Issue #316: NON_QUERYABLE_OBJECTS are the two objects the picker offers although Salesforce says they cannot be queried. */
const activityNote = (label) => `${label} is a read-only list that Salesforce builds from tasks and events. Flows, rules, forms and list views normally name Task or Event, so also search the same field there.`;

/** Why a place was not (fully) checked. The words are the ones the page shows. */
export const REASONS = {
  notBuilt: { short: "not built yet", text: "This page cannot look here yet." },
  noPermission: { short: "no permission", text: "Your user is not allowed to read this." },
  failed: { short: "failed", text: "The read failed." },
  tooMany: { short: "too many to read", text: "There are too many to read." },
  needsNewRead: { short: "needs a new kind of read", text: "Needs a kind of read the pack does not do yet." },
  hidden: { short: "hidden code from an installed package", text: "Salesforce hides the code of installed (managed) packages, so it could not be searched." },
  stopped: { short: "stopped", text: "You pressed Stop before this place was read." },
  notDescribable: { short: "not described by Salesforce", text: "Salesforce does not describe this, so it could not be checked." },
  objectNotAvailable: { short: "object not available to your user", text: "The object is not available to your user (a feature that is off or not licensed), so it could not be checked." },
};
export const REASON_KEYS = Object.keys(REASONS);
export const HOWS = ["uses", "mentions", "may", "contains"];
export const HOW_WORDS = { uses: "uses it", mentions: "mentions it (text match)", may: "may use it", contains: "contains the text" };
/** The words behind a found item's name: nothing for a plain find (a sure use, or the text of a text search). */
export const howNote = (it) => (it.how && it.how !== "uses" && it.how !== "contains" ? HOW_WORDS[it.how] : "");

/** Every place a field can be used, in the order the page lists them.
 *  `types`: Salesforce dependency-list component types that belong to the place.
 *  `dep`: true when Salesforce's dependency list is known to cover the place (seen live), so no rows there means "none found".
 *  `needsNewRead`: only a kind of read the pack does not do yet could check it (issue #287). */
export const PLACES = [
  { id: "flows", label: "Flows", types: ["Flow"], dep: true },
  { id: "validationRules", label: "Validation rules", types: ["ValidationRule"], dep: true },
  { id: "formulaFields", label: "Formula fields (also default values and roll-up filters)", types: ["CustomField"], dep: true },
  { id: "lookupFilters", label: "Lookup filters", types: ["LookupFilter"], dep: true },
  { id: "workflowRules", label: "Workflow rules and field updates", types: ["WorkflowRule", "WorkflowFieldUpdate"], dep: false },
  { id: "pageLayouts", label: "Page layouts", types: ["Layout"], dep: true },
  { id: "lightningPages", label: "Lightning pages", types: ["FlexiPage"], dep: true },
  { id: "quickActions", label: "Quick actions", types: ["QuickAction"], dep: true },
  { id: "buttons", label: "Buttons and links", types: ["WebLink"], dep: true },
  { id: "apex", label: "Apex classes and triggers", types: ["ApexClass", "ApexTrigger"], dep: true },
  { id: "visualforce", label: "Visualforce pages and components", types: ["ApexPage", "ApexComponent"], dep: true },
  { id: "lightningComponents", label: "Lightning components (LWC and Aura)", types: ["LightningComponentBundle", "AuraDefinitionBundle"], dep: false },
  { id: "emailTemplates", label: "Email templates", types: ["EmailTemplate"], dep: true },
  { id: "reports", label: "Reports", types: ["Report"], dep: true, note: "Salesforce's list may not include every report." },
  { id: "listViews", label: "List views", types: ["ListView"], dep: false },
  { id: "routingRules", label: "Assignment, escalation and sharing rules", types: ["AssignmentRule", "EscalationRule", "SharingRules", "SharingRule", "SharingCriteriaRule", "SharingOwnerRule"], dep: false },
  { id: "approvalProcesses", label: "Approval processes", types: ["ApprovalProcess"], dep: false, needsNewRead: true },
  { id: "paths", label: "Paths", types: ["PathAssistant"], dep: false, needsNewRead: true },
  { id: "matchingRules", label: "Matching and duplicate rules", types: ["MatchingRule", "DuplicateRule"], dep: false, needsNewRead: true },
  { id: "fieldSets", label: "Field sets", types: ["FieldSet"], dep: false, needsNewRead: true },
  { id: "recordTypeValues", label: "Record type picklist values", types: ["RecordType"], dep: false, needsNewRead: true },
  { id: "reportTypes", label: "Report types", types: ["ReportType"], dep: false, needsNewRead: true },
];
/** The places a text or record Id search looks in. */
export const TEXT_PLACES = PLACES.filter((p) => p.id === "flows" || p.id === "apex");
export const OTHER_ID = "other";
export const OTHER_LABEL = "Other places Salesforce lists";
const PLACE_OF_TYPE = new Map(PLACES.flatMap((p) => p.types.map((t) => [t, p.id])));
const PLACE_BY_ID = new Map(PLACES.map((p) => [p.id, p]));
export const placeIds = () => PLACES.map((p) => p.id);

export const DEP_VIA = "Salesforce's dependency list";
const lc = (s) => String(s ?? "").trim().toLowerCase();
const n = (x) => Number(x).toLocaleString("en-US");
const plural = (k, one, many) => `${n(k)} ${k === 1 ? one : many}`;

// ---------- one shape for a place reader: normalise what a reader returned ----------

const bad = (why) => ({ state: "notChecked", reason: "failed", detail: `The reader for this place returned an answer this page could not use (${why}).`, raw: why });

/** What a reader returned -> the one shape the model uses. Anything unusable becomes notChecked/failed. Never throws. */
export function normalizeReaderResult(r) {
  try {
    if (!r || typeof r !== "object") return bad("no answer");
    if (r.state === "notChecked") {
      return { state: "notChecked", reason: REASON_KEYS.includes(r.reason) ? r.reason : "failed", detail: r.detail ? String(r.detail) : "", raw: r.raw ? String(r.raw) : "" };
    }
    if (r.state !== "checked") return bad(`unknown state ${JSON.stringify(String(r.state))}`);
    if (!Array.isArray(r.found)) return bad("found is not a list");
    const found = r.found.filter((x) => x && String(x.name ?? "").trim()).map((x) => ({
      ...(x.id ? { id: String(x.id) } : {}), // only for joining with the dependency list, never shown
      name: String(x.name), objectLabel: x.objectLabel ? String(x.objectLabel) : "", kind: x.kind ? String(x.kind) : "",
      how: HOWS.includes(x.how) ? x.how : "uses", why: x.why ? String(x.why) : "", versions: 1,
    }));
    const unread = (Array.isArray(r.unread) ? r.unread : []).map((u) => ({ name: String(u?.name ?? ""), reason: REASON_KEYS.includes(u?.reason) ? u.reason : "failed" }));
    const num = (v) => (Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
    const notes = (Array.isArray(r.notes) ? r.notes : []).filter((t) => t != null && String(t).trim()).map(String);
    return { state: "checked", found, read: num(r.read), of: num(r.of), unread, notes, raw: r.raw ? String(r.raw) : "" };
  } catch (e) {
    return bad(String(e?.message || e));
  }
}

// ---------- the flow numbers ----------

/** From the scans of a flow search: how many distinct flows there were, and how many could not be looked inside at all. */
export function flowCounts(scans) {
  const byFlow = new Map();
  for (const s of scans || []) {
    const k = flowKey(s.def);
    byFlow.set(k, (byFlow.get(k) || false) || !s.error);
  }
  const total = byFlow.size;
  const read = [...byFlow.values()].filter(Boolean).length;
  return { total, read, unread: total - read };
}

/** The headline of a field search (the shared summaryLine is for text searches and other tools). Always says how many flows it could read. */
export function fieldHeadline(r, counts, { activeOnly = true } = {}) {
  const c = counts || { total: 0, read: 0, unread: 0 };
  const scope = activeOnly ? "active flows" : "flows";
  const nSure = r.flowsSure;
  const readText = c.unread ? `${n(c.read)} of ${n(c.total)} ${scope}` : `${n(c.total)} ${scope}`;
  let s;
  if (!nSure) {
    s = c.total === 0 ? "There are no flows to look in."
      : c.read === 0 ? `No flow could be read, so this page cannot say whether a flow uses it. ${n(c.total)} ${scope} could not be read.`
      : `No flow uses it in the ${readText} that could be read.`;
    if (c.unread && c.read) s += ` ${n(c.unread)} could not be read, so this page cannot say whether they use it.`;
  } else {
    const flowWord = nSure === 1 ? "flow" : "flows";
    const act = r.flowsActive === nSure ? (nSure === 1 ? ", and it is active" : ", all of them active") : r.flowsActive === 0 ? ", none of them active" : `, ${r.flowsActive} of them active`;
    s = `Used in ${n(nSure)} ${flowWord}${act}. ${c.unread ? `${n(c.read)} of ${n(c.total)} ${scope} were read; ${n(c.unread)} could not be read.` : `All ${n(c.total)} ${scope} were read.`}`;
  }
  if (r.flowsPossible) s += ` ${n(r.flowsPossible)} more ${r.flowsPossible === 1 ? "flow" : "flows"} may use it (see Possible matches).`;
  return s;
}

/** The text under the flow list when no flow was found to use the field. Never "not used". */
export function fieldEmptyText(counts) {
  const c = counts || { total: 0, read: 0, unread: 0 };
  return c.unread ? `No flow that could be read uses this field (${n(c.read)} of ${n(c.total)} flows read). The other places are listed under “Where this page looked”.`
    : "No flow uses this field. The other places are listed under “Where this page looked”.";
}

// ---------- the headline of a text search ----------

/** An unread item that stands for a whole Apex list (failed, or not asked for), not for one class or trigger. */
const APEX_LIST_ITEM = /^Apex (classes|triggers)( \(|$)/;

/** The headline of a text or record Id search: flows and Apex together, so it never says "not found" about one while the other
 *  has it. `flows` as for coverageModel; `apex`: the Apex line of the coverage model, or null while Apex is still being read. */
export function textHeadline({ flows, apex = null, activeOnly = true }) {
  const failed = !flows || !!flows.failed;
  const c = (!failed && flows.counts) || { total: 0, read: 0, unread: 0 };
  const scope = (k) => plural(k, activeOnly ? "active flow" : "flow", activeOnly ? "active flows" : "flows");
  const apexCount = (k) => plural(k, "Apex class or trigger", "Apex classes and triggers");
  const flowHits = failed ? 0 : flows.results.flowsSure;
  const apexRead = apex && apex.state !== "notChecked" ? apex.read : null;
  const apexHits = apex && apex.state !== "notChecked" ? apex.found : 0;
  const flowsSearched = !failed && c.read > 0;
  const apexSearched = !!apex && apex.state !== "notChecked" && apexRead !== 0;

  const noFlow = `No flow that could be read contains it (${c.unread ? `${n(c.read)} of ${scope(c.total)} ${c.total === 1 ? "was" : "were"} read` : `${scope(c.read)} read`}).`;
  let flowGap = "";
  if (failed) flowGap = "The flows could not be read.";
  else if (!c.total) flowGap = `There are no ${activeOnly ? "active flows" : "flows"} to look in.`;
  else if (!c.read) flowGap = c.total === 1 ? `The one ${activeOnly ? "active flow" : "flow"} could not be read.` : `None of the ${scope(c.total)} could be read.`;
  else if (c.unread) flowGap = `${plural(c.unread, "flow", "flows")} could not be read.`;

  let apexGap = "";
  if (!apex) apexGap = "Apex classes and triggers are still being read.";
  else if (apex.state === "notChecked") apexGap = apex.reason === "stopped" ? "Apex was not read, because you pressed Stop." : "Apex could not be read.";
  else if (apex.state === "partial") {
    if (apex.unread.some((u) => u.reason === "stopped")) apexGap = "Apex was read only in part, because you pressed Stop.";
    else if (apex.unread.some((u) => APEX_LIST_ITEM.test(u.name))) apexGap = "Part of Apex could not be read.";
    else apexGap = `${apexCount(apex.unreadCount)} could not be read.`;
  } else if (apexRead === 0) apexGap = "There are no Apex classes or triggers to look in.";

  const out = [];
  if (flowHits || apexHits) {
    const where = [flowHits ? plural(flowHits, "flow", "flows") : "", apexHits ? apexCount(apexHits) : ""].filter(Boolean);
    out.push(`Found in ${where.join(" and in ")}.`);
    if (!flowHits && flowsSearched) out.push(noFlow);
    else out.push(flowGap);
    if (!apexHits && apexSearched) out.push(`No Apex class or trigger that could be read contains it${apexRead == null ? "" : ` (${n(apexRead)} read)`}.`);
    out.push(apexGap);
  } else if (!apex) {
    out.push(flowsSearched ? noFlow : flowGap, apexGap);
  } else {
    if (failed) out.push("The flows could not be read, so this page cannot say whether any flow contains that text.");
    const searched = [flowsSearched ? scope(c.read) : "", apexSearched ? (apexRead == null ? "Apex classes and triggers" : apexCount(apexRead)) : ""].filter(Boolean);
    if (searched.length) out.push(`Not found in the ${searched.join(" and ")} that could be read.`);
    if (!failed) out.push(flowGap);
    out.push(apexGap);
  }
  const may = failed ? 0 : flows.results.flowsPossible;
  if (may) out.push(`${n(may)} more ${may === 1 ? "flow" : "flows"} may contain it (see Possible matches).`);
  return out.filter(Boolean).join(" ");
}

// ---------- building the lines ----------

const emptyLine = (p) => ({
  id: p.id, label: p.label, state: "notChecked", found: 0, items: [], extra: [], extraHeading: "", extraHelp: "", may: 0, read: null, of: null, unread: [], unreadCount: 0,
  reason: "notBuilt", depPartial: "", detail: "", raw: "", via: "", notes: [], listedAbove: false,
});

const itemKey = (it) => lc(it.name);
const id15 = (s) => String(s).slice(0, 15);
/** One and the same component? By Id when both sides have one (their names can differ, and two components can share a name), else by
 *  name and kind. */
const sameItem = (a, b) => (a.id && b.id ? id15(a.id) === id15(b.id) : itemKey(a) === itemKey(b) && (!a.kind || !b.kind || lc(a.kind) === lc(b.kind)));

/** Add `list` to `into`, each component once. The one already there stays (the dependency list's "uses" wins); it only takes the
 *  object when it has none. */
function mergeItems(into, list) {
  for (const it of list) {
    const there = into.find((x) => sameItem(x, it));
    if (!there) into.push(it);
    else if (!there.objectLabel && it.objectLabel) there.objectLabel = it.objectLabel;
  }
  return into;
}

function depItems(items, objectOf) {
  return groupItems(items, objectOf).flatMap((g) => g.items.map((i) => ({ ...(i.id ? { id: i.id } : {}), name: i.shown, objectLabel: i.objectLabel, kind: g.label, how: "uses", why: "", versions: i.versions || 1 })));
}

/** The reasons of the unread part, in words: "2 no permission, 1 failed". */
function unreadReasons(line) {
  const by = new Map();
  for (const u of line.unread) by.set(u.reason, (by.get(u.reason) || 0) + 1);
  const parts = [...by].map(([k, c]) => `${c} ${REASONS[k].short}`);
  const rest = line.unreadCount - line.unread.length;
  if (rest > 0) parts.push(`${rest} reason not given`);
  return parts.join(", ");
}

function finishLine(line) {
  line.found = line.items.length;
  if (line.state === "notChecked") return line;
  line.unreadCount = Math.max(line.unread.length, line.read != null && line.of != null && line.of > line.read ? line.of - line.read : 0);
  if (line.unreadCount > 0 || line.capped || line.depPartial) line.state = "partial";
  return line;
}

/** The words after the place name, readable without colour. */
export function statusText(line) {
  if (line.state === "notChecked") return `Not checked: ${REASONS[line.reason].text.replace(/\.$/, "").replace(/^./, (c) => c.toLowerCase())}`;
  const may = line.may ? `, ${n(line.may)} more may use it` : "";
  if (line.state === "partial") {
    if (line.depPartial) return `Found ${n(line.found)} in Salesforce's list; not fully checked (${REASONS[line.depPartial].short})${line.capped ? `; the list was cut short (${REASONS.tooMany.short})` : ""}`;
    if (line.capped) return `Checked the first ${n(LIST_LIMIT)} entries only: ${n(line.found)} found; there may be more (too many to read)`;
    const of = line.of != null && line.read != null ? `${n(line.read)} of ${n(line.of)}` : "in part";
    return `Checked ${of}: ${n(line.found)} found${may}; ${n(line.unreadCount)} could not be read${(line.unreadWords ?? unreadReasons(line)) ? ` (${line.unreadWords ?? unreadReasons(line)})` : ""}`;
  }
  // Everything was read and the reader said how many: say the count ("Checked all 12: 2 found").
  const all = line.read != null && line.of != null && line.of > 0 && line.read >= line.of ? (line.of === 1 ? "Checked 1 of 1" : `Checked all ${n(line.of)}`) : "Checked";
  return line.found || line.extra.length || line.may ? `${all}: ${n(line.found)} found${may}${line.extra.length ? `, ${n(line.extra.length)} more named only by Salesforce's list` : ""}` : `${all}: none found`;
}

/** The flows line. `isText`: a text search, so the flows contain the text instead of using a field. */
function flowsLine(p, flows, depState, isText) {
  const line = emptyLine(p);
  line.listedAbove = true;
  if (!flows || flows.failed) {
    line.reason = "failed";
    line.detail = "The flows could not be read. Your user may not be allowed to see them.";
    line.raw = flows?.raw || "";
  } else {
    const lists = flowLists(flows.results);
    line.state = "checked";
    line.items = lists.sure.map((name) => ({ name, objectLabel: "", kind: "Flow", how: isText ? "contains" : "uses", why: "", versions: 1 }));
    line.may = lists.possible.length;
    line.mayNames = lists.possible;
    line.read = flows.counts.read;
    line.of = flows.counts.total;
    line.unreadWords = ""; // the count says it; the page adds a pointer to its "Could not look inside" list
    line.notes.push(flows.counts.unread ? `Flows that could not be read were not searched, so they may ${isText ? "contain the text" : "use the field"}.` : "");
    line.notes = line.notes.filter(Boolean);
  }
  if (depState) {
    line.extra = depState.missedFlows;
    const searched = line.state === "checked"; // without a flow search, nothing was "not found"
    line.extraHeading = searched ? "Flows Salesforce's list names that the flow search did not find" : "Flows Salesforce's list names";
    line.extraHelp = searched ? missedHelp : "Salesforce's list says these use it; the flows could not be read, so open each one and check.";
    if (line.state === "checked" && line.extra.length) line.via = DEP_VIA;
    if (line.state !== "checked" && line.extra.length) line.detail += ` Salesforce's own list names ${plural(line.extra.length, "flow that uses it", "flows that use it")}.`;
  }
  return finishLine(line);
}

/** What the dependency list said, sorted by place: {status, byPlace: Map(id -> items), other: items, missedFlows, capped, labelsFailed, error, ...} */
function readDependency(dep, flows, field) {
  const out = { status: dep?.status || "failed", byPlace: new Map(), other: [], missedFlows: [], capped: false, labelsFailed: false, auth: false, raw: "", message: "" };
  if (out.status === "failed") {
    out.auth = !!dep.auth;
    out.message = dep.auth ? dep.error?.message || "" : "";
    out.raw = dep.error?.raw || "";
    return out;
  }
  if (out.status !== "ok") return out;
  const all = normalizeRows(dep.rows, dep.flowDefOf || {});
  const known = flows && !flows.failed ? [...flows.results.sure, ...flows.results.possible].map((s) => ({ id: s.def.id, label: s.def.label, apiName: s.def.apiName })) : null;
  const { rest, missed } = known ? splitFlows(all, known) : { rest: all.filter((i) => i.type !== "Flow"), missed: all.filter((i) => i.type === "Flow") };
  const objectOf = dep.objectOf || {};
  out.missedFlows = depItems(missed, {});
  const group = new Map();
  for (const it of rest) {
    const pid = it.type === "Flow" ? "flows" : PLACE_OF_TYPE.get(it.type) || OTHER_ID;
    if (!group.has(pid)) group.set(pid, []);
    group.get(pid).push(it);
  }
  for (const [pid, list] of group) {
    if (pid === OTHER_ID) out.other = depItems(list, objectOf);
    else if (pid !== "flows") out.byPlace.set(pid, depItems(list, objectOf));
  }
  out.capped = !!dep.capped;
  out.labelsFailed = !!dep.labelsFailed;
  return out;
}

/** The default line for one place from the dependency list alone. */
function depLine(p, d, target, flowsFailed) {
  const line = emptyLine(p);
  const claim = (s) => (flowsFailed ? withoutFlowClaim(s) : s);
  const rows = d.byPlace.get(p.id) || [];
  if (d.status === "ok") {
    if (rows.length && !p.dep) {
      // Salesforce's list does not cover this place: what it names is real, but the place was not checked in full
      line.state = "partial";
      line.depPartial = p.needsNewRead ? "needsNewRead" : "notBuilt";
      line.items = rows;
      if (d.capped) line.capped = true;
    } else if (p.dep && !p.needsNewRead) {
      line.state = "checked";
      line.items = rows;
      line.via = DEP_VIA;
      if (d.capped) line.capped = true;
      if (p.note) line.notes.push(p.note);
    } else if (p.needsNewRead) line.reason = "needsNewRead";
    else line.reason = "notBuilt";
    return line;
  }
  if (p.needsNewRead) { line.reason = "needsNewRead"; return line; }
  if (d.status === "failed" && p.dep) {
    line.reason = "failed";
    line.detail = d.auth ? d.message : claim(failureText);
    line.raw = d.raw;
  } else if (d.status === "notfound" && p.dep) {
    line.reason = "failed";
    line.detail = NOT_FOUND_TEXT;
  } else if (d.status === "unsupported") line.detail = claim(unsupportedText(target.fieldLabel || target.field, target.objectLabel || target.object));
  return line;
}

/** Fold one reader result into a line. A checked result overrides "not built"; it is merged with the dependency list (see mergeItems). */
function applyReader(line, r, p) {
  if (r.state === "notChecked") {
    if (line.depPartial) {
      line.depPartial = r.reason;
      line.detail = r.detail || line.detail;
      if (r.raw) line.raw = [line.raw, r.raw].filter(Boolean).join("\n");
    } else if (line.state === "notChecked") {
      line.reason = r.reason;
      line.detail = r.detail || line.detail;
      line.raw = r.raw || line.raw;
    } else {
      line.unread.push({ name: r.detail || "another read of this place", reason: r.reason });
      if (r.raw) line.raw = [line.raw, r.raw].filter(Boolean).join("\n");
    }
    return;
  }
  if (line.state === "notChecked") { line.state = "checked"; line.detail = ""; line.reason = ""; line.raw = ""; }
  if (line.depPartial) { line.depPartial = ""; line.state = "checked"; line.via = DEP_VIA; } // the reader is the real check
  mergeItems(line.items, r.found.map((i) => (i.kind ? i : { ...i, kind: "" })));
  if (line.via) line.via = `${DEP_VIA} and this page's own read`;
  if (r.read != null && r.of != null) { line.read = (line.read || 0) + r.read; line.of = (line.of || 0) + r.of; }
  line.unread.push(...r.unread);
  for (const t of r.notes || []) if (!line.notes.includes(t)) line.notes.push(t);
  if (r.raw) line.raw = [line.raw, r.raw].filter(Boolean).join("\n");
}

/** The coverage of one field, or of a text or record Id search (`target.kind` "text": only TEXT_PLACES, and no dependency list).
 *  `flows`: {failed: false, results (buildResults), counts (flowCounts)} or {failed: true, raw}
 *  `dep`: what readPlaces returned (status ok | standard | unsupported | notfound | failed); null for a text search
 *  `readers`: [{place, result}] what the place readers returned (see flow-usage-readers.js)
 *  Returns {lines, other, summary, summaryTone, checkedCount, partialCount, notCheckedCount, foundPlaces, total, allChecked, usedAnywhere, canDownload, notes}. */
export function coverageModel({ target, flows, dep, readers = [] }) {
  const isText = target.kind === "text";
  const d = readDependency(isText ? { status: "none" } : dep, flows, target.field);
  const lines = (isText ? TEXT_PLACES : PLACES).map((p) => (p.id === "flows" ? flowsLine(p, flows, d.status === "ok" ? d : null, isText) : depLine(p, d, target, !flows || !!flows.failed)));
  const byId = new Map(lines.map((l) => [l.id, l]));
  const notes = [];
  for (const { place, result } of readers) {
    const line = byId.get(place);
    if (!line) { notes.push(`A reader named an unknown place (${place}) and was ignored.`); continue; }
    const r = normalizeReaderResult(result);
    if (place === "flows") { notes.push("A reader for flows was ignored: the flow search covers flows."); continue; }
    applyReader(line, r, PLACE_BY_ID.get(place));
  }
  lines.forEach(finishLine);
  // places with rows from the dependency list but the dependency read capped: flagged above; other places the list returned
  let other = null;
  if (d.other.length) {
    other = { ...emptyLine({ id: OTHER_ID, label: OTHER_LABEL }), state: "checked", items: d.other, via: DEP_VIA, capped: d.capped };
    finishLine(other);
  }
  if (d.status === "standard") notes.push(withoutFlowClaim(standardText(target.fieldLabel || target.field)));
  if (NON_QUERYABLE_OBJECTS.includes(target.object)) notes.push(activityNote(target.objectLabel || target.object));
  if (d.capped) notes.push(capText);
  if (d.labelsFailed) notes.push("Which object a field or validation rule belongs to could not be read, so it is not shown.");
  const all = other ? [...lines, other] : lines;
  const total = lines.length;
  const checked = lines.filter((l) => l.state === "checked").length;
  const partial = lines.filter((l) => l.state === "partial").length;
  const notChecked = lines.filter((l) => l.state === "notChecked").length;
  const foundPlaces = lines.filter((l) => l.state !== "notChecked" && (l.found || l.may || l.extra.length)).length; // among the 22 places only
  const foundOther = !!other && other.found > 0;
  const allChecked = notChecked === 0 && partial === 0;
  const m = { isText, lines, other, notes, total, checkedFull: checked, partialCount: partial, notCheckedCount: notChecked, foundPlaces, foundOther, allChecked, usedAnywhere: foundPlaces > 0 || foundOther };
  m.checkedCount = checked + partial;
  m.canDownload = m.usedAnywhere;
  m.summary = coverageSummary(m);
  return m;
}

/** The top line of the list. Says "not used anywhere this page looks" only when every place was checked in full and none found it. */
export function coverageSummary(m) {
  if (m.isText) return textSummary(m);
  if (m.allChecked && !m.usedAnywhere) return `Not used anywhere this page looks: all ${n(m.total)} places were checked in full and none uses it.`;
  const parts = [`Checked ${n(m.checkedCount)} of ${n(m.total)} places${m.partialCount ? ` (${n(m.partialCount)} only in part)` : ""}: ${m.foundPlaces ? `found in ${n(m.foundPlaces)}${m.foundOther ? " and in other places Salesforce lists" : ""}` : m.foundOther ? "nothing found in these places, but Salesforce's list names other places" : "nothing found"}.`];
  if (m.notCheckedCount) parts.push(`Not checked: ${n(m.notCheckedCount)} (see why below).`);
  if (!m.usedAnywhere) parts.push("This is not the same as “not used”.");
  return parts.join(" ");
}

/** The top line of a text search: where it looked, what it found there, and never a claim about any other place. */
function textSummary(m) {
  const names = (list) => list.map((l) => l.label).join("; ");
  const hit = m.lines.filter((l) => l.state !== "notChecked" && l.found);
  const parts = ["A text search looks only in flows and in Apex classes and triggers.", hit.length ? `Found in: ${hit.map((l) => `${l.label} (${n(l.found)})`).join("; ")}.` : "Nothing found."];
  const partial = m.lines.filter((l) => l.state === "partial");
  const not = m.lines.filter((l) => l.state === "notChecked");
  if (partial.length) parts.push(`Checked only in part: ${names(partial)}.`);
  if (not.length) parts.push(`Not checked: ${names(not)} (see why below).`);
  if (!hit.length) parts.push("The text may still be in a place this search does not look in.");
  return parts.join(" ");
}

// ---------- ticket text and CSV ----------

const itemText = (it) => `${it.name}${it.objectLabel ? ` (on ${it.objectLabel})` : ""}${versionsNote(it)}${howNote(it) ? ` - ${howNote(it)}` : ""}${it.why ? `: ${it.why}` : ""}`;

/** One line's text for a ticket or the CSV note. */
export function lineText(line) {
  const via = line.via && line.state !== "notChecked" ? ` (${line.via})` : "";
  const more = line.state === "notChecked" && line.detail ? ` ${line.detail}` : "";
  return `${line.label}: ${statusText(line)}${via}.${more}`;
}

/** Plain lines for a ticket: the top line, then every place with what was found under it. */
export function coverageLines(m, headline = "") {
  const out = [];
  if (headline) out.push(headline);
  out.push(m.summary, "");
  for (const l of m.other ? [...m.lines, m.other] : m.lines) {
    out.push(lineText(l));
    for (const it of l.items) out.push(`  - ${itemText(it)}`);
    for (const name of l.mayNames || []) out.push(`  - ${name} - may use it`);
    if (l.extra.length) { out.push(`  ${l.extraHeading || "More"}:`); for (const it of l.extra) out.push(`  - ${itemText(it)}`); }
    for (const u of l.unread) out.push(`  Could not be read: ${u.name}: ${REASONS[u.reason].short}`);
    for (const nt of l.notes) out.push(`  Note: ${nt}`);
  }
  for (const nt of m.notes) out.push("", nt);
  return out;
}

/** The text for a ticket: what was searched, then the coverage. */
export function coverageTicketText({ title, headline, model }) {
  return [title, "", ...coverageLines(model, headline)].join("\n");
}

export const COVERAGE_CSV_HEADER = ["Where this page looked", "State", "Found", "Name", "On object", "Note"];

/** Rows to add under the flow rows of a download: one row per place, then one per item found. Goes through toCsv, which guards formulas. */
export function coverageCsvRows(m) {
  if (!m) return [];
  const rows = [[m.summary], COVERAGE_CSV_HEADER];
  for (const l of m.other ? [...m.lines, m.other] : m.lines) {
    const state = l.state === "notChecked" ? "Not checked" : l.state === "partial" ? "Checked in part" : "Checked";
    rows.push([l.label, state, l.state === "notChecked" ? "" : l.found, "", "", statusText(l) + (l.via && l.state !== "notChecked" ? ` (${l.via})` : "") + (l.state === "notChecked" && l.detail ? `. ${l.detail}` : "") + l.notes.map((t) => `; ${t}`).join("")]);
    for (const u of l.unread) rows.push([l.label, "Could not be read", "", u.name, "", `Not read: ${REASONS[u.reason].short}`]);
    // The kind is left out when the why already starts with it ("Formula field" / "formula field; ...").
    for (const it of l.items) rows.push([l.label, "Found", "", it.name, it.objectLabel, [it.kind && !lc(it.why).startsWith(lc(it.kind)) ? it.kind : "", HOW_WORDS[it.how], it.why].filter(Boolean).join("; ")]);
    for (const name of l.mayNames || []) rows.push([l.label, "May use it", "", name, "", "See Possible matches"]);
    for (const it of l.extra) rows.push([l.label, "Named only by Salesforce's list", "", it.name, it.objectLabel, l.extraHeading]);
  }
  return rows;
}

/** Rows of a download: the flow rows, a blank line, then the coverage list. */
export function withCoverage(baseRows, m) {
  const extra = coverageCsvRows(m);
  return extra.length ? [...baseRows, [], ...extra] : baseRows;
}

export { CAVEAT, kindLabel };
