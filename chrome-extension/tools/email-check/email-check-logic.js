// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Will this email be delivered?": the pure part. No browser, no network. Turns the facts the reader collected
// (email-check-read.js, or the made-up ones in email-check-demo.js) into the answer the page, the copy and the file show.
//
// What this page can and cannot say (Salesforce help article 005316090, "Spring '26 Email-Sending Domain Verification Requirement"):
//  - A domain is verified by an active DKIM key OR a verified Authorized Email Domain. One is enough.
//  - gmail.com, hotmail.com and outlook.com need no domain verification. yahoo.com and icloud.com are NOT exempt.
//  - The individual address must be verified in every case. It can be read only for org-wide addresses.
//  - An email from an unverified domain is blocked, or sent from a substitute address when Deliverability has
//    "Use a substitute email address for unverified domains" on and the individual address is verified. The setting is only
//    said to be on or off when the API shows it; otherwise the answer says "blocked, or sent from a substitute address if that setting is on".
//  - Salesforce's release note "Verify Your Email Domain Ownership": each domain and subdomain needs its own verification, and an active
//    DKIM key's domain must match the whole domain of the From address. So a subdomain of a verified domain is "Not verified".
//  - Not said anywhere, so "Could not tell": whether a wildcard key (`*.example.com`) verifies a subdomain for this rule, and whether a key
//    of platform type "Unified Messaging" (described as Marketing Cloud Next's keys) verifies email sent from Salesforce itself.
// This page checks the setup. It does not know whether an email was delivered (Setup > Email Logs shows that).

import { PUBLIC_PROVIDERS, parseAddress, cleanDomain, alertSender, senderWhy } from "./email-check-senders.js";
import { toCsv } from "../../shared/csv.js";

export const FACTS_SCHEMA = "sf-email-check/1";

export const MARKS = ["verified", "notverified", "public", "unknown"];
export const MARK_LABEL = {
  verified: "Verified",
  notverified: "Not verified",
  public: "Does not need it (public provider)",
  unknown: "Could not tell",
};

export const SUBSTITUTE_LABEL = "Use a substitute email address for unverified domains";

/** What the page says about itself, in one place (page, copy and file use it). */
export const CHECKS_SETUP_SENTENCE = "This page checks the setup. It does not know whether an email was delivered: Setup > Email Logs shows that.";
export const APEX_SENTENCE = "Emails sent by Apex code are not covered.";
export const NOT_COVERED = [
  APEX_SENTENCE,
  "Emails sent through the Gmail or Outlook integration, Einstein Activity Capture or Marketing Cloud are not affected by this rule.",
  "An email alert can also be started by a workflow rule, an approval process or Apex; only the flows that start an alert are named here.",
  "The deliverability access level in Setup (No access, System email only, All email) cannot be read through the API, so it is not checked. If it is not All email, emails can fail for that reason too.",
  "Whether each person's own address is verified cannot be read; only org-wide addresses show it.",
];

const plural = (n, one, many) => (n === 1 ? one : many);
const nf = (n) => Number(n).toLocaleString("en-US");
const sortText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const joinWords = (items) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

// ---------- domain keys ----------

/** The patterns a DKIM key covers, as a list. `DomainMatchPattern` is a comma-separated list ("*.example.com,example.com");
 *  checked in a developer org: "Exact domain only" gives "example.com", "Subdomains only" "*.example.com" and "Domain and
 *  subdomains" "*.example.com,example.com". A wildcard must be a whole label at the left end and does not cover the root domain.
 *  Without a pattern column the match type and the domain give the same list. */
export function keyPatterns(key) {
  const raw = String(key?.pattern || "").trim();
  if (raw) return raw.split(",").map((p) => p.trim().toLowerCase()).filter(Boolean);
  const d = String(key?.domain || "").trim().toLowerCase();
  if (!d) return [];
  const m = String(key?.match || "");
  if (m === "SubdomainsOnly") return [`*.${d}`];
  if (m === "DomainAndSubdomains") return [`*.${d}`, d];
  return [d];
}

/** Does one pattern cover `domain`? true, false, or null when the pattern has a shape this page does not understand. */
export function patternCovers(pattern, domain) {
  const p = String(pattern || "").toLowerCase();
  const d = String(domain || "").toLowerCase();
  if (!p || !d) return false;
  if (!p.includes("*")) return cleanDomain(p) ? p === d : null;
  if (!p.startsWith("*.") || p.indexOf("*", 1) !== -1 || !cleanDomain(p.slice(2))) return null;
  return d.endsWith(p.slice(1)) && d.length > p.length - 1; // at least one label in front of the dot
}

/** Does the key cover the domain? true, false, or null (a pattern we do not understand, and no other pattern covers it). */
export function keyCovers(key, domain) {
  let odd = false;
  for (const p of keyPatterns(key)) {
    const r = patternCovers(p, domain);
    if (r === true) return true;
    if (r === null) odd = true;
  }
  return odd ? null : false;
}

const keyWorks = (key) => key.isActive === true && (!key.status || key.status === "Active");

/** What one key says about a domain: `exact` (a plain pattern equal to the domain), `wild` (only a `*.` pattern matches: a subdomain),
 *  `odd` (a pattern shape this page does not understand). */
function coverage(key, d) {
  let exact = false;
  let wild = false;
  let odd = false;
  for (const p of keyPatterns(key)) {
    const r = patternCovers(p, d);
    if (r === true) { if (p.includes("*")) wild = true; else exact = true; } else if (r === null) odd = true;
  }
  return { exact, wild, odd };
}

const isUnified = (key) => /unified/i.test(String(key?.platform || ""));
const UNIFIED_WORDS = "Salesforce describes the \"Unified Messaging\" keys as Marketing Cloud Next's keys, and nothing confirms that they verify email sent from Salesforce itself.";
const SUBDOMAIN_RULE_WORDS = "Salesforce says each domain and subdomain needs its own verification, and an active DKIM key's domain must match the whole domain of the From address.";

/** Is a domain verified? `ctx` is {keys, authorized}: each {state: "read" | "unreadable", rows}; `keys.missingColumns` names the optional
 *  columns the org did not have (DomainMatch, DomainMatchPattern, PlatformType, Status). Returns {mark, how: [words], reason, parent, notes, fixes}.
 *  Rules (Salesforce release note "Verify Your Email Domain Ownership", help article 005316090):
 *  - an active DKIM key whose pattern is the domain itself, or a verified Authorized Email Domain, verifies it. A key of platform type
 *    "Unified Messaging" is not enough on its own (nothing confirms it covers email sent from Salesforce): "Could not tell".
 *  - a subdomain of a verified domain is "Not verified": it needs its own entry.
 *  - a subdomain covered only by a wildcard key (`*.example.com`): Salesforce does not say whether that counts: "Could not tell".
 *    A bare domain covered only by a wildcard is "Not verified".
 *  A domain is never called "not verified" when a list it depends on could not be read. */
export function verifyDomain(domain, ctx) {
  const d = String(domain || "").toLowerCase();
  if (PUBLIC_PROVIDERS.includes(d)) {
    return { mark: "public", how: [], reason: `${d} is a public provider: Salesforce does not ask for domain verification for it.`, notes: [] };
  }
  const how = [];
  const notes = [];
  const fixes = [];
  const unsure = []; // reasons for "could not tell" from what a key shows
  let odd = false;
  const keysOk = ctx?.keys?.state === "read";
  const authOk = ctx?.authorized?.state === "read";
  const missingCols = keysOk ? ctx.keys.missingColumns || [] : [];
  const patternsUnknown = missingCols.includes("DomainMatch") && missingCols.includes("DomainMatchPattern");
  const platformUnknown = missingCols.includes("PlatformType");
  const statusUnknown = missingCols.includes("Status");
  if (keysOk) {
    for (const k of ctx.keys.rows) {
      const key = String(k.domain || "").toLowerCase();
      let cov;
      if (patternsUnknown) {
        // Without the match columns a key's reach is not known: its own domain and anything below it may or may not be covered.
        const related = !!key && (key === d || d.endsWith(`.${key}`));
        if (related && keyWorks(k)) { unsure.push({ id: "patterns", key }); continue; }
        cov = { exact: key === d, wild: false, odd: false };
      } else {
        cov = coverage(k, d);
      }
      if (cov.odd) odd = true;
      if (!cov.exact && !cov.wild) continue;
      if (!keyWorks(k)) {
        notes.push(`A DKIM key for this domain exists but is not working${k.status ? ` (status: ${k.status})` : k.isActive === false ? " (it is not active)" : ""}.`);
        fixes.push(`Get the existing DKIM key for ${d} working: publish its DNS records, then activate it (Setup > DKIM Keys). Or add an Authorized Email Domain for it.`);
        continue;
      }
      if (cov.exact) {
        // A key is trusted on IsActive alone never: without the Status column the key's own word "Active" is missing.
        if (isUnified(k)) unsure.push({ id: "unified" });
        else if (platformUnknown) unsure.push({ id: "platform" });
        if (statusUnknown) unsure.push({ id: "status" });
        if (!isUnified(k) && !platformUnknown && !statusUnknown) how.push(`an active DKIM key${k.platform && k.platform !== "Salesforce Messaging" ? ` (${k.platform})` : ""}`);
      } else {
        unsure.push({ id: "wild", patterns: keyPatterns(k).filter((p) => p.startsWith("*.")).join(", ") });
      }
    }
    // a wildcard key for exactly this bare domain (`*.d`) does not cover d itself
    if (!how.length && ctx.keys.rows.some((k) => keyWorks(k) && keyPatterns(k).includes(`*.${d}`) && !keyPatterns(k).includes(d))) {
      notes.push(`A DKIM key with the wildcard pattern *.${d} exists, but a wildcard does not cover ${d} itself.`);
    }
  }
  if (authOk) {
    const a = ctx.authorized.rows.find((r) => String(r.domain || "").toLowerCase() === d);
    if (a) {
      if (a.ownershipVerified === true) how.push("a verified Authorized Email Domain entry");
      else {
        notes.push("The domain is in Authorized Email Domains, but its ownership is not verified yet.");
        fixes.push(`Finish verifying ${d} in Setup > Authorized Email Domains (Salesforce asks you to prove you own the domain). Or add a DKIM key for it.`);
      }
    }
  }
  if (how.length) return { mark: "verified", how: [...new Set(how)], reason: `Verified by ${joinWords([...new Set(how)])}.`, notes };
  const missing = [!keysOk && "the list of DKIM keys", !authOk && "the list of Authorized Email Domains"].filter(Boolean);
  const why = [];
  if (missing.length) why.push(`We could not read ${joinWords(missing)}, so we cannot say whether this domain is verified.`);
  if (odd) why.push("A DKIM key has a domain pattern this page does not understand, so we cannot say whether it covers this domain.");
  for (const u of unsure) {
    if (u.id === "unified" && !why.some((w) => w.includes("Unified"))) {
      why.push(`Only a DKIM key of platform type "Unified Messaging" covers ${d}. ${UNIFIED_WORDS} So we cannot say whether ${d} is verified.`);
      fixes.push(`Open Setup > DKIM Keys and check whether a key that is not of platform type "Unified Messaging" covers ${d}, or add an Authorized Email Domain for it.`);
    } else if (u.id === "platform" && !why.some((w) => w.includes("platform type of"))) {
      why.push(`This org does not show the platform type of its DKIM keys. ${UNIFIED_WORDS} So we cannot say whether the key that covers ${d} verifies it.`);
      fixes.push(`Open Setup > DKIM Keys and check the platform type of the key for ${d}, or add an Authorized Email Domain for it.`);
    } else if (u.id === "status" && !why.some((w) => w.includes("Status of its DKIM keys"))) {
      why.push(`This org does not show the Status of its DKIM keys. The key that covers ${d} is marked active, but we cannot see whether its Status is Active, so we cannot say whether ${d} is verified.`);
      fixes.push(`Open Setup > DKIM Keys and check that the key for ${d} has the Status Active, or add an Authorized Email Domain for it.`);
    } else if (u.id === "wild" && !why.some((w) => w.includes("wildcard"))) {
      why.push(`Only a DKIM key with a wildcard pattern (${u.patterns}) covers ${d}. Salesforce does not say whether a wildcard key verifies subdomains for this rule, so we cannot say.`);
      fixes.push(`Add a DKIM key or an Authorized Email Domain for ${d} itself, or ask Salesforce whether the wildcard key is enough.`);
    } else if (u.id === "patterns" && !why.some((w) => w.includes("DomainMatch"))) {
      why.push(`This org does not show which domains each DKIM key covers (the columns DomainMatch and DomainMatchPattern are not available), so we cannot say whether the key for ${u.key} covers ${d}.`);
      fixes.push(`Open Setup > DKIM Keys and look at the key for ${u.key}: which domains it covers.`);
    }
  }
  if (!missing.length && why.length === 0) {
    // Not verified. A verified parent domain is named, because a subdomain needs its own entry.
    const labels = d.split(".");
    let parent = null;
    for (let i = 1; i < labels.length - 1 && !parent; i++) {
      const up = labels.slice(i).join(".");
      const byKey = ctx.keys.rows.some((k) => keyWorks(k) && !isUnified(k) && keyPatterns(k).some((p) => !p.startsWith("*") && p === up));
      const byAuth = ctx.authorized.rows.some((r) => r.ownershipVerified === true && String(r.domain || "").toLowerCase() === up);
      if (byKey || byAuth) parent = up;
    }
    const reason = parent
      ? `Not verified. Its parent domain ${parent} is verified, but that does not cover ${d}. ${SUBDOMAIN_RULE_WORDS}`
      : "Not verified: there is no active DKIM key and no verified Authorized Email Domain for it.";
    return { mark: "notverified", how: [], reason, parent, notes, fixes };
  }
  if (!why.length) why.push("We cannot say whether this domain is verified.");
  return { mark: "unknown", how: [], reason: why.join(" "), notes, fixes };
}

/** What happens to an email sent from a domain with this mark. `substitute` is "on", "off" or "unknown". */
export function outcomeWords(mark, substitute) {
  if (mark === "verified") return "Salesforce can send from it as written (the individual address must still be verified).";
  if (mark === "public") return "No domain check applies (the individual address must still be verified).";
  if (mark === "notverified") {
    if (substitute === "on") return "Salesforce sends it from a substitute address instead, if the individual address is verified; otherwise it is blocked.";
    if (substitute === "off") return "Salesforce blocks it: no email is sent and no error shows on screen. Setup > Email Logs shows \"550 5.7.1 Delivery not authorized, message discarded\".";
    return "Salesforce blocks it, or sends it from a substitute address if that setting is on (we could not read the setting). A blocked email shows no error on screen; Setup > Email Logs shows \"550 5.7.1 Delivery not authorized, message discarded\".";
  }
  return "We cannot say.";
}

/** The short form for a card: the full sentence is said once, near the top of the page (see `outcomeWords`). */
export function outcomeShort(mark, substitute) {
  if (mark === "verified") return "Can send as written.";
  if (mark === "public") return "No domain check applies.";
  if (mark === "notverified") return substitute === "on" ? "Sent from a substitute address, or blocked." : substitute === "off" ? "Blocked." : "Blocked, or sent from a substitute address.";
  return "We cannot say.";
}

/** What to do in Setup for a domain. */
export function todoWords(d, v) {
  const out = [];
  if (v.mark === "notverified") {
    if (v.fixes?.length) out.push(...v.fixes);
    else out.push(`Verify ${d}: add a DKIM key for it (Setup > DKIM Keys) or an Authorized Email Domain (Setup > Authorized Email Domains) and finish verifying it. One is enough. Or send from an address at a domain that is verified.`);
    if (v.parent) out.push(`${d} needs its own entry: the verified parent domain ${v.parent} does not cover it.`);
  } else if (v.mark === "unknown") {
    if (v.fixes?.length) out.push(...v.fixes);
    else out.push(`Open Setup > DKIM Keys and Setup > Authorized Email Domains and look for ${d}.`);
  }
  return out;
}

// ---------- the answer ----------

function substituteState(settings) {
  if (!settings || settings.state !== "read") return { state: "unknown", text: "We could not read the setting.", raw: settings?.raw || "" };
  if (!settings.found) {
    return { state: "unknown", text: `This setting is not among the ones Salesforce shows to this page${settings.apiVersion ? ` (checked on API version ${settings.apiVersion})` : ""}. Look at it in Setup > Deliverability: "${SUBSTITUTE_LABEL}".`, raw: "" };
  }
  return settings.value === true
    ? { state: "on", text: `"${SUBSTITUTE_LABEL}" is on.`, raw: "" }
    : { state: "off", text: `"${SUBSTITUTE_LABEL}" is off.`, raw: "" };
}

/** The org's `enableVerifyEmailDomainByDkim` setting, shown under Technical details. Never used in any verdict: its meaning is not documented anywhere we could read. */
export const DKIM_SWITCH_NAME = "enableVerifyEmailDomainByDkim";
function dkimSwitchView(settings) {
  const v = settings?.state === "read" && typeof settings.dkimSwitch === "boolean" ? settings.dkimSwitch : null;
  const state = v === null ? "unread" : v ? "on" : "off";
  return { state, text: `The org's email setting ${DKIM_SWITCH_NAME} is ${v === null ? "not read (this org did not show it)" : state}. This page does not use it in any answer: Salesforce's documentation for it could not be checked.` };
}

const LIMIT_NAMES = [
  ["SingleEmail", "Single emails (Apex and the API)"],
  ["MassEmail", "Mass emails"],
  ["DailyWorkflowEmails", "Workflow emails"],
];

function limitsView(limits) {
  if (!limits || limits.state !== "read") return { state: "unreadable", rows: [], raw: limits?.raw || "" };
  const rows = LIMIT_NAMES.map(([key, name]) => {
    const r = limits.rows.find((x) => x.name === key);
    if (!r || !Number.isFinite(r.max) || !Number.isFinite(r.remaining)) return { key, name, text: "This org did not return it." };
    const used = Math.max(0, r.max - r.remaining);
    return { key, name, max: r.max, used, text: `${nf(used)} used of ${nf(r.max)} in the last 24 hours` };
  });
  return { state: "read", rows, raw: "" };
}

/** The domain a sender record resolves to, or null. */
function recordAddress(id, facts) {
  const rec = facts.senderRecords?.state === "read" ? facts.senderRecords.rows.find((r) => r.id === id) : null;
  const key = rec && facts.keys?.state === "read" ? facts.keys.rows.find((k) => k.id === rec.keyId) : null;
  if (!rec || !key || !rec.username) return null;
  return parseAddress(`${rec.username}@${key.domain}`);
}

const flowRef = (f) => ({ key: f.key, label: f.label || f.apiName || "", apiName: f.apiName || "" });
const flowName = (f) => (f.label && f.apiName && f.label !== f.apiName ? `${f.label} (${f.apiName})` : f.label || f.apiName || "A flow");

/** Turn the facts into the answer. Pure. */
export function analyze(facts, { now = new Date() } = {}) {
  const f = facts || {};
  const ctx = { keys: f.keys || { state: "unreadable" }, authorized: f.authorized || { state: "unreadable" } };
  const substitute = substituteState(f.settings);
  const parts = []; // the lists that could not be read, in plain words
  const unreadPart = (part, what, short) => { if (!part || part.state !== "read") parts.push({ what, short, why: "", raw: part?.raw || "" }); };
  unreadPart(f.keys, "the list of DKIM keys", "DKIM keys");
  if (f.keys?.state === "read") {
    const cols = f.keys.missingColumns || [];
    if (cols.includes("DomainMatch") && cols.includes("DomainMatchPattern")) {
      parts.push({ what: "the DKIM key columns that say which domains and subdomains each key covers", short: "DKIM key coverage columns", why: "", raw: `The org did not have the columns ${cols.filter((c) => c.startsWith("DomainMatch")).join(" and ")} on its DKIM keys.` });
    }
    if (cols.includes("PlatformType")) {
      parts.push({ what: "the DKIM key column that says the platform type of each key", short: "DKIM key platform column", why: "", raw: "The org did not have the column PlatformType on its DKIM keys." });
    }
    if (cols.includes("Status")) {
      parts.push({ what: "the DKIM key column that says whether each key is working (Status)", short: "DKIM key Status column", why: "", raw: "The org did not have the column Status on its DKIM keys." });
    }
  }
  unreadPart(f.authorized, "the list of Authorized Email Domains", "Authorized Email Domains");
  unreadPart(f.owas, "the org-wide email addresses", "org-wide addresses");
  unreadPart(f.users, "the active users' addresses", "users' addresses");
  unreadPart(f.flows, "the flows", "flows");
  unreadPart(f.alerts, "the email alerts", "email alerts");

  const byDomain = new Map();
  const get = (domain) => {
    if (!byDomain.has(domain)) byDomain.set(domain, { domain, owas: [], missingOwas: [], users: 0, flows: new Map(), alerts: new Map(), addresses: new Set() });
    return byDomain.get(domain);
  };

  // org-wide addresses
  const owaByAddress = new Map();
  let oddAddresses = 0;
  if (f.owas?.state === "read") {
    for (const o of f.owas.rows) {
      const a = parseAddress(o.address);
      if (!a) { oddAddresses++; continue; }
      const row = { address: a.address, isVerified: o.isVerified === true };
      owaByAddress.set(a.address, row);
      get(a.domain).owas.push(row);
      get(a.domain).addresses.add(a.address);
    }
  }
  // users
  const userAddresses = new Set(f.users?.state === "read" ? f.users.addresses || [] : []);
  let oddUsers = 0;
  if (f.users?.state === "read") {
    oddUsers += Number(f.users.noAddress) || 0; // users whose address was empty or could not be parsed when read
    for (const [domain, n] of Object.entries(f.users.domains || {})) {
      if (!cleanDomain(domain)) { oddUsers += n; continue; }
      get(domain).users += n;
    }
  }

  // flows
  const runtime = new Map(); // flow key -> {flow, steps: [{step, why}]}
  const addRuntime = (flow, step, why) => {
    if (!runtime.has(flow.key)) runtime.set(flow.key, { flow: flowRef(flow), steps: [] });
    runtime.get(flow.key).steps.push({ step, why });
  };
  const flowsByAlert = new Map(); // "Object.Alert" -> Map(flow key -> flow)
  let stepsSeen = 0;
  let stepsAddress = 0;
  if (f.flows?.state === "read") {
    for (const c of f.flows.alertCalls || []) {
      if (!flowsByAlert.has(c.alert)) flowsByAlert.set(c.alert, new Map());
      flowsByAlert.get(c.alert).set(c.flow.key, flowRef(c.flow));
    }
    for (const s of f.flows.steps || []) {
      stepsSeen++;
      let sender = s.sender;
      const fromRecord = sender.kind === "record";
      if (sender.kind === "record") {
        const a = recordAddress(sender.id, f);
        sender = a
          ? { kind: "address", address: a.address, domain: a.domain }
          : { kind: "unclear", why: "The sender record this step uses could not be looked up, so its address is not known." };
      }
      if (sender.kind === "address") {
        stepsAddress++;
        const D = get(sender.domain);
        D.addresses.add(sender.address);
        if (!D.flows.has(s.flow.key)) D.flows.set(s.flow.key, { flow: flowRef(s.flow), steps: [] });
        D.flows.get(s.flow.key).steps.push({ step: s.step, address: sender.address });
        if (f.owas?.state === "read" && !owaByAddress.has(sender.address) && s.action === "emailSimple" && !D.missingOwas.includes(sender.address)) D.missingOwas.push(sender.address);
        // A "Send Email Message" step with a fixed from address (not a sender record): nothing we could read says whether that address must be an
        // org-wide address, so it is never counted as fine and never called missing: it is listed as unclear when no org-wide address is behind it.
        if (s.action === "sendEmailMessage" && !fromRecord && !owaByAddress.has(sender.address)) {
          addRuntime(s.flow, s.step, f.owas?.state === "read"
            ? `This step sends from the fixed address ${sender.address}, and no org-wide address exists for it. We could not confirm whether this kind of step needs one, so it is not counted as fine.`
            : `This step sends from the fixed address ${sender.address}. The org-wide addresses could not be read, so we cannot say whether one exists for it.`);
        }
      } else {
        addRuntime(s.flow, s.step, senderWhy(sender));
      }
    }
  }

  // alerts
  const runtimeAlerts = [];
  const unreadAlerts = [];
  if (f.alerts?.state === "read") {
    for (const a of f.alerts.rows) {
      if (a.meta === "unreadable") { unreadAlerts.push({ name: a.fullName, plain: "Salesforce would not let us read this alert's sender address.", raw: a.raw || "" }); continue; }
      const sender = alertSender({ senderType: a.senderType, address: a.address });
      const startedBy = [...(flowsByAlert.get(a.fullName)?.values() || [])];
      if (sender.kind === "address") {
        const D = get(sender.domain);
        D.addresses.add(sender.address);
        D.alerts.set(a.fullName, { name: a.fullName, address: sender.address, startedBy });
        if (f.owas?.state === "read" && !owaByAddress.has(sender.address) && !D.missingOwas.includes(sender.address)) D.missingOwas.push(sender.address);
      } else {
        runtimeAlerts.push({ name: a.fullName, why: senderWhy(sender, "alert"), startedBy });
      }
    }
  }

  // verdict per domain
  const domains = [];
  for (const D of byDomain.values()) {
    const v = verifyDomain(D.domain, ctx);
    const flows = [...D.flows.values()].sort((x, y) => sortText(flowName(x.flow).toLowerCase(), flowName(y.flow).toLowerCase()));
    const alerts = [...D.alerts.values()].sort((x, y) => sortText(x.name.toLowerCase(), y.name.toLowerCase()));
    const unverifiedOwas = D.owas.filter((o) => !o.isVerified).map((o) => o.address).sort();
    const used = flows.length + alerts.length + D.owas.length;
    let rank;
    if (v.mark === "notverified" && used) rank = 0;
    else if (v.mark === "unknown" && used) rank = 1;
    else if (unverifiedOwas.length || D.missingOwas.length) rank = 2;
    else if (v.mark === "notverified") rank = 3;
    else if (v.mark === "unknown") rank = 4;
    else if (v.mark === "verified") rank = 5;
    else rank = 6;
    const todo = todoWords(D.domain, v);
    if (unverifiedOwas.length) todo.push(`Verify ${plural(unverifiedOwas.length, "this org-wide address", "these org-wide addresses")} (Setup > Organization-Wide Email Addresses): ${unverifiedOwas.join(", ")}. Salesforce sent a message to ${plural(unverifiedOwas.length, "it", "each")} with a link to click. An unverified address cannot send.`);
    if (D.missingOwas.length) todo.push(`${joinWords(D.missingOwas)} ${plural(D.missingOwas.length, "is", "are")} used as an org-wide sender but no org-wide address exists for ${plural(D.missingOwas.length, "that address", "those addresses")}. Add and verify ${plural(D.missingOwas.length, "it", "them")} in Setup > Organization-Wide Email Addresses, or change the sender.`);
    const addrBad = v.mark === "verified" || v.mark === "public";
    let lead = "";
    let chip = { text: MARK_LABEL[v.mark], tone: v.mark };
    if (unverifiedOwas.length) {
      lead = `${addrBad ? "The domain is fine, but " + plural(unverifiedOwas.length, "this org-wide address is", "these org-wide addresses are") : plural(unverifiedOwas.length, "This org-wide address is", "These org-wide addresses are")} NOT verified and cannot send: ${unverifiedOwas.join(", ")}.`;
      chip = { text: `${addrBad ? (v.mark === "public" ? "Public provider" : "Domain verified") : MARK_LABEL[v.mark]} · org-wide address NOT verified`, tone: addrBad ? "notverified" : v.mark };
    } else if (D.missingOwas.length) {
      lead = `${addrBad ? "The domain is fine, but " : ""}${joinWords(D.missingOwas.slice().sort())} ${plural(D.missingOwas.length, "is", "are")} used as a sender but no org-wide address exists for ${plural(D.missingOwas.length, "it", "them")}.`;
      chip = { text: `${addrBad ? (v.mark === "public" ? "Public provider" : "Domain verified") : MARK_LABEL[v.mark]} · sender address not set up`, tone: addrBad ? "unknown" : v.mark };
    }
    domains.push({
      domain: D.domain, mark: v.mark, how: v.how, reason: v.reason, parent: v.parent || "", notes: v.notes, chip, lead,
      outcome: outcomeWords(v.mark, substitute.state), outcomeShort: outcomeShort(v.mark, substitute.state),
      owas: D.owas.slice().sort((x, y) => sortText(x.address, y.address)),
      unverifiedOwas, missingOwas: D.missingOwas.slice().sort(),
      users: D.users, flows, alerts, used, rank, todo,
      addresses: [...D.addresses].sort(),
    });
  }
  domains.sort((x, y) => x.rank - y.rank || y.used - x.used || y.users - x.users || sortText(x.domain, y.domain));

  const runtimeFlows = [...runtime.values()].sort((x, y) => sortText(flowName(x.flow).toLowerCase(), flowName(y.flow).toLowerCase()));
  runtimeAlerts.sort((x, y) => sortText(x.name.toLowerCase(), y.name.toLowerCase()));
  const unreadFlows = f.flows?.state === "read" ? (f.flows.unread || []).map((u) => ({ flow: flowRef(u.flow), plain: u.plain, raw: u.raw || "", stopped: u.stopped === true })) : [];
  unreadFlows.sort((x, y) => sortText(flowName(x.flow).toLowerCase(), flowName(y.flow).toLowerCase()));
  unreadAlerts.sort((x, y) => sortText(x.name.toLowerCase(), y.name.toLowerCase()));

  const stopped = f.stopped === true;
  const count = (mark) => domains.filter((x) => x.mark === mark).length;
  const bad = domains.filter((x) => x.rank === 0);
  const badFlows = new Set(bad.flatMap((x) => x.flows.map((y) => y.flow.key)));
  const badAlerts = new Set(bad.flatMap((x) => x.alerts.map((y) => y.name)));
  // a flow that starts an affected email alert is affected too (counted once, whichever way it is reached)
  for (const x of bad) for (const y of x.alerts) for (const sf of y.startedBy || []) badFlows.add(sf.key);
  const counts = {
    domains: domains.length, verified: count("verified"), notverified: count("notverified"), public: count("public"), unknown: count("unknown"),
    notverifiedUsed: bad.length, flowsAffected: badFlows.size, alertsAffected: badAlerts.size,
    owasUnverified: domains.reduce((n, x) => n + x.unverifiedOwas.length, 0),
    owasMissing: domains.reduce((n, x) => n + x.missingOwas.length, 0),
    flowsRuntime: runtimeFlows.length, alertsRuntime: runtimeAlerts.length,
    flowsUnread: unreadFlows.length, alertsUnread: unreadAlerts.length,
    flowsListed: f.flows?.state === "read" ? f.flows.activeCount ?? 0 : 0, flowsRead: f.flows?.state === "read" ? f.flows.readCount ?? 0 : 0,
    alertsListed: f.alerts?.state === "read" ? f.alerts.rows.length : 0,
    stepsSeen, stepsAddress, users: f.users?.state === "read" ? f.users.counted ?? 0 : 0,
  };
  counts.unknownUsed = domains.filter((x) => x.mark === "unknown" && x.used > 0).length;
  const decided = counts.flowsRuntime + counts.alertsRuntime;
  const incomplete = parts.length > 0 || unreadFlows.length > 0 || unreadAlerts.length > 0 || stopped || oddAddresses > 0 || oddUsers > 0;
  // "Not a full answer": something was not checked, stopped, or is decided only when it runs. One rule for the headline, the file name and the file.
  // "Could not tell" for a domain is not a full answer either (whoever uses it). The headline, the Summary row, the file name and the copy all read these two.
  const notFull = incomplete || decided > 0 || counts.unknown > 0;
  // a problem the answer found (the file says so even when everything was read): a domain that is not verified, whoever uses it, or an address that cannot send
  const problem = counts.notverified > 0 || counts.owasUnverified > 0 || counts.owasMissing > 0;

  // What was not checked, in full (one line under the headline) ...
  const gapItems = [];
  if (stopped) gapItems.push("you pressed Stop");
  for (const p of parts) gapItems.push(`${p.what} could not be read`);
  if (oddAddresses) gapItems.push(`${oddAddresses} org-wide ${plural(oddAddresses, "address", "addresses")} could not be understood`);
  if (oddUsers) gapItems.push(`${nf(oddUsers)} active ${plural(oddUsers, "user's address", "users' addresses")} could not be read`);
  if (counts.flowsUnread) gapItems.push(`${nf(counts.flowsUnread)} ${plural(counts.flowsUnread, "flow", "flows")} could not be looked into`);
  if (counts.alertsUnread) gapItems.push(`${nf(counts.alertsUnread)} email ${plural(counts.alertsUnread, "alert", "alerts")} could not be looked into`);
  const decidedWho = [counts.flowsRuntime ? `${nf(counts.flowsRuntime)} ${plural(counts.flowsRuntime, "flow", "flows")}` : "", counts.alertsRuntime ? `${nf(counts.alertsRuntime)} email ${plural(counts.alertsRuntime, "alert", "alerts")}` : ""].filter(Boolean).join(" and ");
  if (decided) gapItems.push(`${decidedWho} ${plural(decided, "decides", "decide")} who sends only when ${plural(decided, "it runs", "they run")}`);
  // ... and in a few words for the headline.
  const kinds = (nFlows, nAlerts) => (nFlows && nAlerts ? "flows or alerts" : nFlows ? plural(nFlows, "flow", "flows") : plural(nAlerts, "email alert", "email alerts"));
  const shortGaps = [];
  if (stopped) shortGaps.push("you pressed Stop");
  if (parts.length === 1) shortGaps.push(`${parts[0].short} unread`);
  else if (parts.length > 1) shortGaps.push(`${parts.length} lists or columns unread`);
  if (oddAddresses) shortGaps.push(`${oddAddresses} org-wide ${plural(oddAddresses, "address", "addresses")} not understood`);
  if (oddUsers) shortGaps.push(`${nf(oddUsers)} ${plural(oddUsers, "user's address", "users' addresses")} not read`);
  const unreadTotal = counts.flowsUnread + counts.alertsUnread;
  if (unreadTotal) shortGaps.push(`${nf(unreadTotal)} ${kinds(counts.flowsUnread, counts.alertsUnread)} not looked into`);
  if (decided) shortGaps.push(`${nf(decided)} ${unreadTotal ? "" : `${kinds(counts.flowsRuntime, counts.alertsRuntime)} `}${plural(decided, "decides", "decide")} the sender at run time`); // the kind is said once: in "not looked into" when both are given

  // The headline: the most serious finding first, with counts, then "not a full answer" in a few words. The detail is in the lines below, once.
  const clauses = {};
  let tone = "ok";
  const using = [];
  if (counts.flowsAffected) using.push(`${counts.flowsAffected} ${plural(counts.flowsAffected, "flow", "flows")}`);
  if (counts.alertsAffected) using.push(`${counts.alertsAffected} email ${plural(counts.alertsAffected, "alert", "alerts")}`);
  if (counts.notverifiedUsed) {
    tone = "bad";
    const head = `${counts.notverified} ${plural(counts.notverified, "domain is", "domains are")} not verified`;
    clauses.bad = `${head} (${counts.notverified === counts.notverifiedUsed ? (counts.notverified === 1 ? "in use" : "all in use") : `${counts.notverifiedUsed} in use`})`;
  } else if (counts.notverified) {
    tone = "warn";
    clauses.userOnly = `${counts.notverified} ${plural(counts.notverified, "domain is", "domains are")} not verified (users' addresses only)`;
  }
  if (counts.owasUnverified) {
    if (tone === "ok" || tone === "unsure") tone = "warn";
    clauses.owas = `${counts.owasUnverified} org-wide ${plural(counts.owasUnverified, "address is", "addresses are")} not verified`;
  }
  if (counts.owasMissing) {
    if (tone === "ok" || tone === "unsure") tone = "warn";
    clauses.missing = `${counts.owasMissing} sender ${plural(counts.owasMissing, "address has", "addresses have")} no org-wide address`;
  }
  if (counts.unknown) {
    if (tone === "ok") tone = "unsure";
    const u = counts.unknownUsed;
    const usedWords = !u ? "" : u === counts.unknown ? (u === 1 ? " (in use)" : " (all in use)") : ` (${u} in use)`;
    clauses.unknown = `could not tell for ${counts.unknown} ${plural(counts.unknown, "domain", "domains")}${usedWords}`;
  }
  // most serious first; a domain we could not tell about that something uses comes before the ones only people use
  const order = counts.unknownUsed ? ["bad", "owas", "missing", "unknown", "userOnly"] : ["bad", "owas", "missing", "userOnly", "unknown"];
  const found = order.map((k) => clauses[k]).filter(Boolean);
  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  if (notFull && tone === "ok") tone = "unsure";
  let headlineText;
  if (found.length) headlineText = `${cap(found.join("; "))}.${shortGaps.length ? ` Not a full answer: ${joinWords(shortGaps)}.` : ""}`;
  else if (notFull) headlineText = `No problem found so far. Not a full answer: ${joinWords(shortGaps)}.`;
  else headlineText = domains.length ? "Every sending domain we found is verified or does not need it." : "We found no sending domain to check.";

  // The lines under the headline: the detail, each thing once.
  const lines = [headlineText];
  if (counts.notverifiedUsed && using.length) lines.push(`${joinWords(using)} ${counts.flowsAffected + counts.alertsAffected === 1 ? "sends" : "send"} from ${plural(counts.notverifiedUsed, "the domain", "the domains")} that ${plural(counts.notverifiedUsed, "is", "are")} not verified and in use.`);
  if (counts.notverified) lines.push(outcomeWords("notverified", substitute.state));
  if (counts.owasUnverified) lines.push("An unverified org-wide address cannot send, even when its domain is verified.");
  if (counts.owasMissing) lines.push("A sender address with no org-wide address behind it cannot send, even when its domain is verified.");
  if (counts.notverified > counts.notverifiedUsed) lines.push("A domain used only by active users' addresses matters when those people send email as themselves.");
  if (counts.unknown) lines.push(`Each domain we could not tell about says why on its card.`);
  if (gapItems.length) lines.push(`Not checked: ${joinWords(gapItems)}.`);
  if (decided) lines.push(`${plural(decided, "It is", "They are")} not counted as fine: this page cannot say whether ${plural(decided, "it", "they")} will be blocked.`);

  const todo = [];
  for (const x of domains.filter((y) => y.rank <= 2)) for (const t of x.todo) todo.push(t);
  if (counts.flowsUnread || counts.alertsUnread) todo.push("Open the flows and email alerts that could not be looked into (listed below) in Setup and check their sender yourself.");
  if (decided) todo.push("For the flows and alerts that decide the sender when they run, check which address they use in practice (for example in Setup > Email Logs).");

  return {
    schema: FACTS_SCHEMA,
    readAt: f.readAt || now.toISOString(),
    apiVersion: f.apiVersion || "",
    headline: { text: lines[0], tone },
    lines, todo, counts, incomplete, notFull, problem, stopped,
    domains, runtimeFlows, runtimeAlerts, unreadFlows, unreadAlerts, parts,
    substitute, dkimSwitch: dkimSwitchView(f.settings), limits: limitsView(f.limits),
    oddAddresses, oddUsers, summary: notFull ? "Not a full answer" : problem ? "Problem found" : "Complete",
    skippedUsers: f.users?.state === "read" ? f.users.skipped ?? 0 : 0,
    userAddresses, owaByAddress, ctx, owasRead: f.owas?.state === "read",
    timings: f.timings || null,
  };
}

// ---------- show filter ----------

/** The domains the page shows. `show`: "attention" (rank 0 to 4: everything that is not verified or exempt, or has an unverified address) or "all". */
export function filterDomains(model, { show = "attention", search = "" } = {}) {
  const q = String(search || "").trim().toLowerCase();
  return model.domains.filter((d) => {
    if (show === "attention" && d.rank > 4) return false;
    if (!q) return true;
    const hay = [d.domain, ...d.addresses, ...d.flows.map((x) => flowName(x.flow)), ...d.alerts.map((x) => x.name)].join(" ").toLowerCase();
    return hay.includes(q);
  });
}

/** The flows and email alerts decided when they run that match the search. `total` is how many there are, `shown` how many match
 *  (the page says "Showing shown of total"). Without a search everything matches. */
export function filterRuntime(model, search = "") {
  const q = String(search || "").trim().toLowerCase();
  const hit = (...parts) => !q || parts.join(" ").toLowerCase().includes(q);
  const flows = model.runtimeFlows.filter((r) => hit(flowName(r.flow), ...r.steps.map((s) => `${s.step} ${s.why}`)));
  const alerts = model.runtimeAlerts.filter((r) => hit(r.name, r.why, ...r.startedBy.map(flowName)));
  return { flows, alerts, shown: flows.length + alerts.length, total: model.runtimeFlows.length + model.runtimeAlerts.length };
}

/** The flows and email alerts that could not be looked into that match the search (same counts as filterRuntime). The lists that
 *  could not be read, and Stop, are not flows or alerts: the page always shows them. */
export function filterUnread(model, search = "") {
  const q = String(search || "").trim().toLowerCase();
  const hit = (...parts) => !q || parts.join(" ").toLowerCase().includes(q);
  const flows = model.unreadFlows.filter((u) => hit(flowName(u.flow), u.plain));
  const alerts = model.unreadAlerts.filter((u) => hit(u.name, u.plain));
  return { flows, alerts, shown: flows.length + alerts.length, total: model.unreadFlows.length + model.unreadAlerts.length };
}

// ---------- look up one address ----------

/** Answer for one address (or domain) typed in the box. Returns {ok: false, message} or {ok: true, ...}.
 *  `chip` and `lead` say first when the address itself is the problem (an unverified org-wide address), whatever its domain's mark. */
export function lookup(text, model) {
  const raw = String(text ?? "").trim();
  if (!raw) return { ok: false, message: "Type or paste one email address (or just its domain)." };
  const a = parseAddress(raw);
  const domain = a ? a.domain : cleanDomain(raw.replace(/^@/, ""));
  if (!domain) return { ok: false, message: `"${raw}" does not look like an email address or a domain. Type something like name@example.com.` };
  const v = verifyDomain(domain, model.ctx);
  const known = model.domains.find((x) => x.domain === domain);
  const lines = [];
  const res = { ok: true, address: a ? a.address : "", domain, mark: v.mark, chip: { text: MARK_LABEL[v.mark], tone: v.mark }, lead: "", reason: v.reason, how: v.how, outcome: outcomeWords(v.mark, model.substitute.state), lines, todo: todoWords(domain, v) };
  const okDomain = v.mark === "verified" || v.mark === "public";
  if (a) {
    const owa = model.owaByAddress.get(a.address);
    if (owa) {
      lines.push(owa.isVerified ? "It is an org-wide address, and Salesforce shows it as verified." : "It is an org-wide address, but Salesforce shows it as NOT verified. An unverified address cannot send. Open Setup > Organization-Wide Email Addresses and finish verifying it.");
      if (!owa.isVerified) {
        res.chip = { text: `${okDomain ? (v.mark === "public" ? "Public provider" : "Domain verified") : MARK_LABEL[v.mark]} · address NOT verified`, tone: okDomain ? "notverified" : v.mark };
        res.lead = `This org-wide address is NOT verified, so Salesforce cannot send from it${okDomain ? ", even though its domain does not need a check or is verified" : ""}.`;
      }
    } else if (known && known.missingOwas.includes(a.address)) {
      lines.push("It is used as an org-wide sender, but no org-wide address exists for it. Add and verify it in Setup > Organization-Wide Email Addresses, or change the sender.");
      res.chip = { text: `${okDomain ? (v.mark === "public" ? "Public provider" : "Domain verified") : MARK_LABEL[v.mark]} · address not set up`, tone: okDomain ? "unknown" : v.mark };
      res.lead = "This address is used as an org-wide sender but no org-wide address exists for it, so it cannot send.";
    } else if (model.owasRead) lines.push("It is not an org-wide address. Whether an individual address is verified can be read here only for org-wide addresses; check this one in Salesforce.");
    else lines.push("The org-wide addresses could not be read, so we cannot say whether this is one or whether it is verified.");
    if (model.userAddresses.has(a.address)) lines.push("An active user has this address.");
    const exactFlows = known ? known.flows.filter((x) => x.steps.some((s) => s.address === a.address)) : [];
    const exactAlerts = known ? known.alerts.filter((x) => x.address === a.address) : [];
    if (exactFlows.length) lines.push(`${plural(exactFlows.length, "This flow sends", "These flows send")} from this address: ${exactFlows.map((x) => flowName(x.flow)).join("; ")}.`);
    if (exactAlerts.length) lines.push(`${plural(exactAlerts.length, "This email alert sends", "These email alerts send")} from this address: ${exactAlerts.map((x) => x.name).join("; ")}.`);
  } else if (known && (known.unverifiedOwas.length || known.missingOwas.length)) {
    // a domain on its own: the page's card for it says the same
    res.chip = known.chip;
    res.lead = known.lead;
  }
  if (known) {
    const bits = [];
    if (known.flows.length) bits.push(`${known.flows.length} ${plural(known.flows.length, "flow", "flows")}`);
    if (known.alerts.length) bits.push(`${known.alerts.length} email ${plural(known.alerts.length, "alert", "alerts")}`);
    if (known.owas.length) bits.push(`${known.owas.length} org-wide ${plural(known.owas.length, "address", "addresses")}`);
    if (known.users) bits.push(`${nf(known.users)} active ${plural(known.users, "user", "users")}`);
    if (bits.length) lines.push(`In this org, ${joinWords(bits)} ${bits.length === 1 && /^1 /.test(bits[0]) ? "uses" : "use"} an address at ${domain}.`);
  } else {
    // say only what was read, and name what was not
    const c = model.counts;
    const lost = (short) => model.parts.some((p) => p.short === short);
    const readKinds = [["flows", "flows"], ["email alerts", "email alerts"], ["org-wide addresses", "org-wide addresses"], ["users' addresses", "active users"]].filter(([short]) => !lost(short)).map(([, w]) => w);
    const unseen = [];
    if (model.stopped) unseen.push("you pressed Stop before every flow was looked into");
    for (const [short, w] of [["flows", "the flows"], ["email alerts", "the email alerts"], ["org-wide addresses", "the org-wide addresses"], ["users' addresses", "the active users' addresses"]]) if (lost(short)) unseen.push(`${w} could not be read`);
    if (model.oddAddresses) unseen.push(`${model.oddAddresses} org-wide ${plural(model.oddAddresses, "address", "addresses")} could not be understood`);
    if (model.oddUsers) unseen.push(`${nf(model.oddUsers)} active ${plural(model.oddUsers, "user's address", "users' addresses")} could not be read`);
    if (c.flowsUnread) unseen.push(`${nf(c.flowsUnread)} ${plural(c.flowsUnread, "flow", "flows")} could not be looked into`);
    if (c.alertsUnread) unseen.push(`${nf(c.alertsUnread)} email ${plural(c.alertsUnread, "alert", "alerts")} could not be looked into`);
    const runN = c.flowsRuntime + c.alertsRuntime;
    if (runN) unseen.push(`${[c.flowsRuntime ? `${nf(c.flowsRuntime)} ${plural(c.flowsRuntime, "flow", "flows")}` : "", c.alertsRuntime ? `${nf(c.alertsRuntime)} email ${plural(c.alertsRuntime, "alert", "alerts")}` : ""].filter(Boolean).join(" and ")} ${plural(runN, "decides", "decide")} who sends only when ${plural(runN, "it runs", "they run")}`);
    if (!unseen.length) lines.push(`No flow, email alert, org-wide address or active user in this org uses ${domain}.`);
    else {
      lines.push(readKinds.length ? `None of the ${joinWords(readKinds)} we could read uses ${domain}.` : `Nothing we could read shows that this org uses ${domain}.`);
      lines.push(`Not checked: ${joinWords(unseen)}. This org may still use ${domain}.`);
    }
  }
  lines.push("The individual address must be verified in every case, even when the domain is.");
  return res;
}

// ---------- the copy for a ticket ----------

const dateText = (iso) => String(iso || "").replace("T", " ").replace(/\.\d+Z?$/, "").replace(/Z$/, "") + " UTC";

/** Plain text for a ticket. */
export function copyText(model, { orgName = "" } = {}) {
  const out = [];
  out.push(`Will this email be delivered?${orgName ? ` (${orgName})` : ""}`);
  out.push(`Checked ${dateText(model.readAt)}`);
  out.push(CHECKS_SETUP_SENTENCE);
  out.push(APEX_SENTENCE);
  out.push("");
  out.push(...model.lines);
  out.push(model.substitute.text);
  // every domain the headline counts (not verified, or could not tell), and every one with an address that is not set up
  const bad = model.domains.filter((d) => d.rank <= 4);
  if (bad.length) {
    out.push("", "Domains that need attention:");
    for (const d of bad) {
      out.push(`- ${d.domain}: ${d.chip.text}`);
      if (d.lead) out.push(`    ${d.lead}`);
      if (d.mark !== "verified") out.push(`    ${d.reason}`);
      if (d.flows.length) out.push(`    Flows: ${d.flows.map((x) => flowName(x.flow)).join("; ")}`);
      if (d.alerts.length) out.push(`    Email alerts: ${d.alerts.map((x) => x.name).join("; ")}`);
      if (d.owas.length) out.push(`    Org-wide addresses: ${d.owas.map((o) => `${o.address}${o.isVerified ? "" : " (not verified)"}`).join("; ")}`);
      if (d.users) out.push(`    Active users: ${nf(d.users)}`);
      for (const t of d.todo) out.push(`    To do: ${t}`);
    }
  }
  if (model.runtimeFlows.length || model.runtimeAlerts.length) {
    out.push("", "Decided when it runs (not counted as fine):");
    for (const r of model.runtimeFlows) out.push(`- Flow ${flowName(r.flow)}`);
    for (const r of model.runtimeAlerts) out.push(`- Email alert ${r.name}`);
  }
  if (model.unreadFlows.length || model.unreadAlerts.length || model.parts.length || model.stopped || model.oddUsers || model.oddAddresses) {
    out.push("", "Not checked:");
    if (model.stopped) out.push("- The check was stopped before it finished.");
    for (const p of model.parts) out.push(`- ${p.what} could not be read.`);
    if (model.oddAddresses) out.push(`- ${model.oddAddresses} org-wide ${plural(model.oddAddresses, "address", "addresses")} could not be understood.`);
    if (model.oddUsers) out.push(`- ${nf(model.oddUsers)} active ${plural(model.oddUsers, "user's address", "users' addresses")} could not be read.`);
    for (const u of model.unreadFlows) out.push(`- Flow ${flowName(u.flow)}: ${u.plain}`);
    for (const u of model.unreadAlerts) out.push(`- Email alert ${u.name}: ${u.plain}`);
  }
  out.push("", `Counts: ${model.counts.domains} sending ${plural(model.counts.domains, "domain", "domains")}; ${model.counts.verified} verified, ${model.counts.notverified} not verified, ${model.counts.public} public provider, ${model.counts.unknown} could not tell${model.counts.owasUnverified ? `; ${model.counts.owasUnverified} org-wide ${plural(model.counts.owasUnverified, "address", "addresses")} not verified` : ""}${model.counts.owasMissing ? `; ${model.counts.owasMissing} sender ${plural(model.counts.owasMissing, "address", "addresses")} with no org-wide address` : ""}.`);
  out.push(...NOT_COVERED.map((n) => `Note: ${n}`));
  return out.join("\n") + "\n";
}

// ---------- the file ----------

export const CSV_HEADER = ["Row type", "Name", "Domain", "Result", "How or why", "What happens to the email", "Org-wide addresses", "Active users", "Flows", "Email alerts", "What to do"];

const owaText = (d) => d.owas.map((o) => `${o.address}${o.isVerified ? "" : " (not verified)"}`).join("; ");

/** Every row of the file. First a summary row (the headline), then one row per sending domain (same order and same marks as the page), then one per flow or alert whose
 *  sender is decided when it runs, one per flow or alert that could not be looked into, and one per list that could not be read. */
export function csvRows(model) {
  const rows = [CSV_HEADER];
  // the headline first, so a file whose domains all look fine still says when it is not a full answer
  rows.push(["Summary", "Headline", "", model.summary, model.headline.text, "", "", "", "", "", ""]);
  for (const d of model.domains) {
    rows.push([
      "Sending domain", d.domain, d.domain, d.chip.text,
      [d.lead, d.reason, ...d.notes].filter(Boolean).join(" "), d.outcome, owaText(d), d.users,
      d.flows.map((x) => flowName(x.flow)).join("; "), d.alerts.map((x) => x.name).join("; "), d.todo.join(" "),
    ]);
  }
  for (const r of model.runtimeFlows) {
    rows.push(["Sender decided when it runs", flowName(r.flow), "", "Not counted as fine", [...new Set(r.steps.map((s) => s.why))].join(" "), "", "", "", flowName(r.flow), "", "Check which address it uses in practice."]);
  }
  for (const r of model.runtimeAlerts) {
    rows.push(["Sender decided when it runs", r.name, "", "Not counted as fine", r.why, "", "", "", r.startedBy.map(flowName).join("; "), r.name, "Check which address it uses in practice."]);
  }
  for (const u of model.unreadFlows) rows.push(["Could not be looked into", flowName(u.flow), "", "Not checked", u.plain, "", "", "", flowName(u.flow), "", "Open it in Setup and check its sender yourself."]);
  for (const u of model.unreadAlerts) rows.push(["Could not be looked into", u.name, "", "Not checked", u.plain, "", "", "", "", u.name, "Open it in Setup and check its sender yourself."]);
  for (const p of model.parts) rows.push(["Could not be read", p.what, "", "Not checked", `${p.what} could not be read.`, "", "", "", "", "", "Check it in Setup."]);
  if (model.oddAddresses) rows.push(["Could not be read", "Org-wide addresses", "", "Not checked", `${model.oddAddresses} org-wide ${plural(model.oddAddresses, "address", "addresses")} could not be understood.`, "", "", "", "", "", "Check them in Setup."]);
  if (model.oddUsers) rows.push(["Could not be read", "Active users' addresses", "", "Not checked", `${nf(model.oddUsers)} active ${plural(model.oddUsers, "user's address", "users' addresses")} could not be read.`, "", "", model.oddUsers, "", "", "Check these users in Setup."]);
  if (model.stopped) rows.push(["Could not be read", "The check", "", "Not checked", "The check was stopped before it finished.", "", "", "", "", "", "Run it again."]);
  return rows;
}

export const csvText = (model) => toCsv(csvRows(model));

/** File name: no org name, so it is safe to share; `-not-complete` when it is not a full answer (the headline's rule: something unread, stopped, or decided when it runs). */
export function csvName(model, now = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
  return `email-senders-${stamp}${model.summary === "Not a full answer" ? "-not-complete" : model.summary === "Problem found" ? "-problem-found" : ""}.csv`;
}

export { flowName, plural, nf, joinWords };
