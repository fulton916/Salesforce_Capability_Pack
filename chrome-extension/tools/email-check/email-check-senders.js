// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Will this email be delivered?": who a flow step or an email alert sends as. Pure: no browser, no network.
//
// A step's sender is one of:
//   {kind: "address", address, domain}   an address that can be read from the flow or the alert
//   {kind: "record", id}                 a sender record (SenderEmailAddress) the reader looks up
//   {kind: "runtime", why, detail}       decided when the flow runs (the person who runs it, the Automated Process user,
//                                        the Default Workflow User, or a variable): never guessed
//   {kind: "unclear", why}               set in a way this page does not understand: never counted as fine
//
// Flow metadata seen in a real sandbox (2026-12-11): an `emailSimple` action has input parameters `senderType`
// (text "OrgWideEmailAddress" or "CurrentUser", or a reference) and `senderAddress` (text, or a reference to a variable
// or a record field); a `sendEmailMessage` action has `senderId` (the Id of a SenderEmailAddress record) and `fromAddress`.
// A parameter that is not set is missing or has an empty value.

/** Domains Salesforce's help article (005316090) says need no domain verification. yahoo.com and icloud.com are NOT here: the article names them as domains the substitute address is meant for. */
export const PUBLIC_PROVIDERS = ["gmail.com", "hotmail.com", "outlook.com"];

const LABEL = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
const DOMAIN_RE = new RegExp(`^${LABEL}(?:\\.${LABEL})+$`, "i");
const ADDRESS_RE = new RegExp(`^[^\\s@<>,;"()\\[\\]]+@(${LABEL}(?:\\.${LABEL})+)$`, "i");

/** `{address, domain}` (both lower case) for a plain address, also "Name <a@b.com>"; null when it is not one. */
export function parseAddress(text) {
  let s = String(text ?? "").trim();
  const angle = /<([^<>]+)>\s*$/.exec(s);
  if (angle) s = angle[1].trim();
  const m = ADDRESS_RE.exec(s);
  if (!m) return null;
  return { address: s.toLowerCase(), domain: m[1].toLowerCase() };
}

/** `domain` lower-cased when it is a plain domain name, else null. */
export function cleanDomain(text) {
  const s = String(text ?? "").trim().toLowerCase();
  return DOMAIN_RE.test(s) ? s : null;
}

// ---------- flow steps ----------

/** One input parameter as {kind: "text" | "reference" | "other" | "none", value}. A text that holds a merge field ({!...}) is a reference. */
export function readParam(params, name) {
  const p = (Array.isArray(params) ? params : []).find((x) => x?.name === name);
  const v = p?.value;
  if (!v || typeof v !== "object") return { kind: "none" };
  if (typeof v.elementReference === "string" && v.elementReference) return { kind: "reference", value: v.elementReference };
  if (typeof v.stringValue === "string") {
    if (v.stringValue.trim() === "") return { kind: "none" };
    if (v.stringValue.includes("{!")) return { kind: "reference", value: v.stringValue };
    return { kind: "text", value: v.stringValue.trim() };
  }
  for (const [k, x] of Object.entries(v)) if (k !== "inputConfiguratorMode" && x !== null && x !== undefined && x !== "") return { kind: "other", value: x };
  return { kind: "none" };
}

/** The value of a reference when the flow itself fixes it: a constant, a text template with no merge field, or a formula that is just a quoted text.
 *  A variable is NOT resolved (a flow can change it while it runs). Returns a string or null. */
export function resolveReference(name, meta) {
  const n = String(name ?? "");
  for (const c of meta?.constants || []) {
    if (c?.name === n && typeof c.value?.stringValue === "string" && c.value.stringValue.trim() && !c.value.stringValue.includes("{!")) return c.value.stringValue.trim();
  }
  for (const t of meta?.textTemplates || []) {
    if (t?.name === n && typeof t.text === "string" && t.text.trim() && !t.text.includes("{!")) return t.text.trim();
  }
  for (const f of meta?.formulas || []) {
    if (f?.name !== n) continue;
    const m = /^\s*(?:"([^"]*)"|'([^']*)')\s*$/.exec(String(f.expression ?? ""));
    if (m) return (m[1] ?? m[2]).trim() || null;
  }
  return null;
}

const runtime = (why, detail = "") => ({ kind: "runtime", why, detail });
const unclear = (why) => ({ kind: "unclear", why });

/** The sender when nothing says who: the person (or program) running the flow. `runner` is "person", "automated" or "mixed". */
export function runnerSender(runner) {
  if (runner === "automated") return runtime("automated", "");
  if (runner === "mixed") return runtime("mixed", "");
  return runtime("person", "");
}

/** Who runs a flow when no sender is set. Scheduled and platform-event flows run as the Automated Process user; a record-triggered flow with
 *  scheduled or asynchronous paths may do either, depending on the step; everything else runs as the person who started it. */
export function runnerOf(def, meta) {
  const trigger = String(meta?.start?.triggerType || def?.triggerType || "");
  if (trigger === "Scheduled" || trigger === "PlatformEvent") return "automated";
  if (Array.isArray(meta?.start?.scheduledPaths) && meta.start.scheduledPaths.length) return "mixed";
  return "person";
}

function addressSender(text) {
  const a = parseAddress(text);
  return a ? { kind: "address", address: a.address, domain: a.domain } : unclear(`"${text}" is not an email address.`);
}

/** A parameter's text: the literal, or what a reference to a constant gives; or {runtime} for a reference we cannot resolve. */
function valueOf(p, meta) {
  if (p.kind === "text") return { text: p.value };
  if (p.kind === "reference") {
    const r = resolveReference(p.value, meta);
    return r ? { text: r } : { ref: p.value };
  }
  return {};
}

function emailSimpleSender(params, meta, runner) {
  const type = readParam(params, "senderType");
  const addr = readParam(params, "senderAddress");
  if (type.kind === "none") {
    if (addr.kind === "none") return runnerSender(runner);
    return unclear("A sender address is set but the kind of sender is not, so we cannot tell which one Salesforce uses.");
  }
  const t = valueOf(type, meta);
  if (t.ref) return runtime("reference", t.ref);
  if (t.text === undefined) return unclear("The kind of sender is set in a way this page does not understand.");
  if (t.text === "CurrentUser") return runnerSender(runner);
  if (t.text === "DefaultWorkflowUser") return runtime("default", "");
  if (t.text !== "OrgWideEmailAddress") return unclear(`The kind of sender "${t.text}" is not one this page knows.`);
  if (addr.kind === "none") return unclear("An org-wide address is chosen but no address is set.");
  const a = valueOf(addr, meta);
  if (a.ref) return runtime("reference", a.ref);
  if (a.text === undefined) return unclear("The sender address is set in a way this page does not understand.");
  return addressSender(a.text);
}

const SENDER_RECORD_ID = /^35a[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;

function sendMessageSender(params, meta) {
  const sid = readParam(params, "senderId");
  const from = readParam(params, "fromAddress");
  if (sid.kind !== "none") {
    const s = valueOf(sid, meta);
    if (s.ref) return runtime("reference", s.ref);
    if (s.text === undefined) return unclear("The sender is set in a way this page does not understand.");
    return SENDER_RECORD_ID.test(s.text) ? { kind: "record", id: s.text } : unclear("The sender is not a sender record this page knows.");
  }
  if (from.kind === "none") return unclear("No sender is set on this step.");
  const f = valueOf(from, meta);
  if (f.ref) return runtime("reference", f.ref);
  if (f.text === undefined) return unclear("The from address is set in a way this page does not understand.");
  return addressSender(f.text);
}

/** The email steps of one flow version. Returns `{steps, alertCalls}`:
 *  steps: [{step (label or name), action: "emailSimple" | "sendEmailMessage", sender}]
 *  alertCalls: [{step, alert}] for steps that start an email alert (`alert` is "Object.AlertName").
 *  Email sent by an Apex action inside a flow is not looked at. */
export function flowEmailSteps(def, meta) {
  const steps = [];
  const alertCalls = [];
  if (!meta || typeof meta !== "object") return { steps, alertCalls };
  const runner = runnerOf(def, meta);
  for (const ac of Array.isArray(meta.actionCalls) ? meta.actionCalls : []) {
    if (!ac || typeof ac !== "object") continue;
    const step = ac.label || ac.name || "";
    if (ac.actionType === "emailSimple") steps.push({ step, action: "emailSimple", sender: emailSimpleSender(ac.inputParameters, meta, runner) });
    else if (ac.actionType === "sendEmailMessage") steps.push({ step, action: "sendEmailMessage", sender: sendMessageSender(ac.inputParameters, meta) });
    else if (ac.actionType === "emailAlert" && ac.actionName) alertCalls.push({ step, alert: String(ac.actionName) });
  }
  return { steps, alertCalls };
}

// ---------- email alerts ----------

/** The sender of an email alert. `row` is {senderType, address} (address from the alert's Metadata, only read for an org-wide sender). */
export function alertSender(row) {
  const t = String(row?.senderType || "");
  if (t === "OrgWideEmailAddress") {
    if (row.address === undefined || row.address === null || String(row.address).trim() === "") return unclear("An org-wide address is chosen but the alert shows no address.");
    return addressSender(row.address);
  }
  if (t === "CurrentUser") return runtime("person", "");
  if (t === "DefaultWorkflowUser") return runtime("default", "");
  return unclear(t ? `The kind of sender "${t}" is not one this page knows.` : "The alert does not say who sends it.");
}

/** Plain words for a runtime or unclear sender (used by the page, the copy and the file). */
export function senderWhy(sender, subject = "step") {
  if (sender.kind === "unclear") return sender.why;
  if (sender.kind !== "runtime") return "";
  switch (sender.why) {
    case "person": return `Sent as the person who ${subject === "alert" ? "triggers the alert" : "runs the flow"}, so the sender is decided when it runs.`;
    case "automated": return "Sent as the Automated Process user, which has no real email domain, so we cannot say whether Salesforce will send it.";
    case "mixed": return "Sent as the person who made the change, or as the Automated Process user when this step is on a scheduled or asynchronous path. It is decided when the flow runs.";
    case "default": return "Sent as the Default Workflow User (Setup > Process Automation Settings). We cannot read who that is.";
    case "reference": return `The sender address comes from "${sender.detail}" and is decided when the flow runs.`;
    default: return "The sender is decided when it runs.";
  }
}
