// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads for "Will this email be delivered?". GET only: SOQL (data and Tooling), the limits list and the version list,
// all through SfApi. Nothing is written and nothing is stored; the flow contents are dropped as soon as their email steps
// are taken out.
//
// `readEmailFacts(api, {progress, shouldStop})` returns the facts email-check-logic.js `analyze` turns into the answer.
// Every list is read on its own: one that cannot be read becomes {state: "unreadable", raw} and the answer says so; it is never
// shown as fine, and no domain is called "not verified" while the DKIM keys or the Authorized Email Domains are unread.
// Only a 401 (the session is gone) stops everything.

import { soqlString, useNewestVersion } from "../../shared/sfconn.js";
import { readFlowList, versionsToRead, readFlowVersion, readVersions, whyUnreadable } from "../../shared/flows-read.js";
import { flowEmailSteps, parseAddress } from "./email-check-senders.js";
import { FACTS_SCHEMA } from "./email-check-logic.js";

const rawOf = (e) => (e?.status === 401 ? "" : e?.message || String(e || ""));

/** Run one part of the read; a failure is returned as {state: "unreadable", raw}, never thrown (a 401 is: the session is gone). */
async function part(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e?.status === 401) throw e;
    return { state: "unreadable", raw: rawOf(e) };
  }
}

/** Ask for a list of columns; when the org says one of the optional ones is not there, ask again without it. */
async function queryDropping(api, build, required, optional, opts = {}, dropped = []) {
  let cols = [...required, ...optional];
  for (let attempt = 0; ; attempt++) {
    try {
      return (await api.query(build(cols), opts)).records;
    } catch (e) {
      const msg = `${e?.errorCode || ""} ${e?.message || ""}`;
      if (!/INVALID_FIELD|No such column/i.test(msg) || attempt >= optional.length) throw e;
      const named = msg.match(/column '([\w.]+)'/i)?.[1]?.toLowerCase();
      const drop = optional.find((c) => c.toLowerCase() === named) || optional.find((c) => cols.includes(c));
      if (!drop || !cols.includes(drop)) throw e;
      cols = cols.filter((c) => c !== drop);
      dropped.push(drop); // the caller says so: a dropped column is never silent
    }
  }
}

export const DKIM_SWITCH = "enableVerifyEmailDomainByDkim";
export const owaQuery = "SELECT Id, Address, IsVerified FROM OrgWideEmailAddress";
export const userQuery = "SELECT Email, UserType FROM User WHERE IsActive = true";
export const settingsQuery = "SELECT Id, Metadata FROM EmailAdministrationSettings";
export const alertQuery = (cols) => `SELECT ${cols.join(", ")} FROM WorkflowAlert`;
export const alertMetaQuery = (id) => `SELECT Id, Metadata FROM WorkflowAlert WHERE Id = ${soqlString(id)}`;
export const senderRecordQuery = "SELECT Id, Username, EmailDomainKeyId FROM SenderEmailAddress";
export const limitsPath = (version) => `/services/data/v${version}/limits/`;

/** User types that do not send email as a person: not counted in "active users". */
export const NON_PERSON_TYPES = ["Guest", "AutomatedProcess", "CloudIntegrationUser", "SignupRequest"];

async function readKeys(api) {
  const missingColumns = [];
  const rows = await queryDropping(api, (c) => `SELECT ${c.join(", ")} FROM EmailDomainKey`, ["Id", "Domain", "IsActive"], ["DomainMatch", "DomainMatchPattern", "Status", "PlatformType"], {}, missingColumns);
  // The match columns say whether a key covers subdomains, and PlatformType whether it is a "Unified Messaging" key: the answer
  // (email-check-logic.js) says "could not tell" where it depends on a column the org did not have.
  return {
    state: "read", missingColumns,
    rows: rows.map((r) => ({ id: r.Id, domain: String(r.Domain || ""), match: r.DomainMatch || "", pattern: r.DomainMatchPattern || "", isActive: r.IsActive === true, status: r.Status || "", platform: r.PlatformType || "" })),
  };
}

async function readAuthorized(api) {
  const rows = await queryDropping(api, (c) => `SELECT ${c.join(", ")} FROM AuthorizedEmailDomain`, ["DomainName", "IsDomainOwnershipVerified"], ["IsEmailVerificationRequired"], { tooling: true });
  return {
    state: "read",
    rows: rows.map((r) => ({ domain: String(r.DomainName || ""), ownershipVerified: r.IsDomainOwnershipVerified === true, verificationRequired: r.IsEmailVerificationRequired === true })),
  };
}

async function readOwas(api) {
  const { records } = await api.query(owaQuery);
  return { state: "read", rows: records.map((r) => ({ id: r.Id, address: r.Address || "", isVerified: r.IsVerified === true })) };
}

/** Active users, folded into counts per email domain (their addresses are kept in memory only, for the look-up box). */
async function readUsers(api) {
  const { records } = await api.query(userQuery);
  const domains = {};
  const addresses = [];
  let skipped = 0;
  let noAddress = 0;
  let counted = 0;
  for (const r of records) {
    if (NON_PERSON_TYPES.includes(r.UserType)) { skipped++; continue; }
    const a = parseAddress(r.Email);
    if (!a) { noAddress++; continue; }
    counted++;
    domains[a.domain] = (domains[a.domain] || 0) + 1;
    addresses.push(a.address);
  }
  return { state: "read", total: records.length, counted, skipped, noAddress, domains, addresses };
}

/** The "use a substitute address" switch, if the org's email settings show one. Metadata keys are looked at by name; nothing is guessed from other switches. */
async function readSettings(api) {
  const { records } = await api.query(settingsQuery, { tooling: true });
  const m = records[0]?.Metadata;
  if (!m || typeof m !== "object") return { state: "unreadable", raw: "The email settings were not returned." };
  const key = Object.keys(m).find((k) => /substitut/i.test(k));
  const value = key !== undefined && typeof m[key] === "boolean" ? m[key] : null;
  // `enableVerifyEmailDomainByDkim` is shown as read and never used in an answer: Salesforce's documentation for it could not be checked.
  const dkimSwitch = typeof m[DKIM_SWITCH] === "boolean" ? m[DKIM_SWITCH] : null;
  return { state: "read", found: key !== undefined && value !== null, key: key || "", value, dkimSwitch, apiVersion: api.apiVersion };
}

async function readLimits(api) {
  const body = await api.get(limitsPath(api.apiVersion));
  if (!body || typeof body !== "object") throw new Error("The limits were not returned.");
  const rows = ["SingleEmail", "MassEmail", "DailyWorkflowEmails"].filter((k) => body[k]).map((k) => ({ name: k, max: Number(body[k].Max), remaining: Number(body[k].Remaining) }));
  return { state: "read", rows };
}

/** Email alerts: the list (Tooling), then, for each alert with an org-wide sender only, its Metadata (the address; one request per alert). */
async function readAlerts(api, { progress, shouldStop }) {
  // FullName cannot be asked for on many rows at once (Salesforce: "no more than one row"), so the name is built: Object.AlertName.
  const records = await queryDropping(api, alertQuery, ["Id", "DeveloperName", "SenderType", "EntityDefinitionId"], ["EntityDefinition.QualifiedApiName", "ManageableState", "NamespacePrefix"], { tooling: true });
  const rows = records.map((r) => {
    const object = r.EntityDefinition?.QualifiedApiName || r.EntityDefinitionId || "";
    const dev = `${r.NamespacePrefix ? `${r.NamespacePrefix}__` : ""}${r.DeveloperName || ""}`;
    return {
      id: r.Id, fullName: object ? `${object}.${dev}` : dev, senderType: r.SenderType || "", managed: r.ManageableState === "installed",
      namespace: r.NamespacePrefix || "", address: undefined, meta: r.SenderType === "OrgWideEmailAddress" ? "pending" : "skipped", raw: "",
    };
  });
  const todo = rows.filter((r) => r.meta === "pending");
  let done = 0;
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const row = todo[next++];
      if (shouldStop()) { row.meta = "unreadable"; row.raw = "Not read because you pressed Stop."; continue; }
      try {
        const { records: m } = await api.query(alertMetaQuery(row.id), { tooling: true });
        const meta = m[0]?.Metadata;
        if (!meta || typeof meta !== "object") { row.meta = "unreadable"; row.raw = "The alert's settings were not returned."; }
        else { row.meta = "read"; row.address = meta.senderAddress ?? null; }
      } catch (e) {
        if (e?.status === 401) throw e;
        row.meta = "unreadable";
        row.raw = rawOf(e);
      }
      done++;
      progress(`Reading the email alerts (${done} of ${todo.length} with an org-wide sender)…`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(5, todo.length) }, worker));
  return { state: "read", rows };
}

/** Flows: the list, then the contents of each active flow's active version, a few at a time. Only the email steps are kept. */
async function readFlows(api, { progress, shouldStop }) {
  const defs = await readFlowList(api);
  const jobs = versionsToRead(defs.filter((d) => d.isActive), {});
  const cache = new Map();
  let stopped = false;
  const read = async (id) => {
    if (shouldStop()) { stopped = true; const e = new Error("Not read because you pressed Stop."); e.stopped = true; throw e; }
    return readFlowVersion(api, id);
  };
  await readVersions(read, jobs, cache, { onProgress: (done, total) => progress(`Reading the flows (${done} of ${total})…`) });
  const steps = [];
  const alertCalls = [];
  const unread = [];
  let readCount = 0;
  for (const job of jobs) {
    const def = job.def;
    const flow = { key: `${def.namespace}|${def.apiName}`, label: def.label, apiName: def.apiName, namespace: def.namespace };
    const entry = job.versionId ? cache.get(job.versionId) : null;
    const why = whyUnreadable(job, entry);
    if (why) {
      unread.push({ flow, plain: entry?.error?.stopped ? "Not looked into because you pressed Stop." : why.plain, raw: entry?.error?.stopped ? "" : why.raw, stopped: entry?.error?.stopped === true });
      continue;
    }
    readCount++;
    const found = flowEmailSteps(def, entry.metadata);
    for (const s of found.steps) steps.push({ flow, step: s.step, action: s.action, sender: s.sender });
    for (const c of found.alertCalls) alertCalls.push({ flow, step: c.step, alert: c.alert });
    entry.metadata = null; // the contents are not kept
  }
  return { state: "read", total: defs.length, activeCount: jobs.length, readCount, steps, alertCalls, unread, stopped };
}

/** The sender records (SenderEmailAddress) flows point to: only asked for when a flow step names one. */
async function readSenderRecords(api, ids) {
  const wanted = new Set(ids);
  const { records } = await api.query(senderRecordQuery);
  return { state: "read", rows: records.filter((r) => wanted.has(r.Id)).map((r) => ({ id: r.Id, username: r.Username || "", keyId: r.EmailDomainKeyId || "" })) };
}

/** Read everything the page needs. Returns facts (schema "sf-email-check/1"). */
export async function readEmailFacts(api, opts = {}) {
  const progress = opts.progress || (() => {});
  const shouldStop = opts.shouldStop || (() => false);
  const now = opts.now || new Date();
  const t0 = Date.now();
  const timings = {};
  const timed = (name, fn) => async () => {
    const t = Date.now();
    try { return await fn(); } finally { timings[name] = Date.now() - t; }
  };
  await useNewestVersion(api); // Salesforce leaves out rows newer than the version asked for

  progress("Reading the DKIM keys, authorized domains, org-wide addresses, users and settings…");
  const [keys, authorized, owas, users, settings, limits] = await Promise.all([
    part(timed("keys", () => readKeys(api))),
    part(timed("authorized", () => readAuthorized(api))),
    part(timed("owas", () => readOwas(api))),
    part(timed("users", () => readUsers(api))),
    part(timed("settings", () => readSettings(api))),
    part(timed("limits", () => readLimits(api))),
  ]);

  progress("Reading the flows…");
  const flows = await part(timed("flows", () => readFlows(api, { progress, shouldStop })));
  progress("Reading the email alerts…");
  const alerts = await part(timed("alerts", () => readAlerts(api, { progress, shouldStop })));

  const recordIds = flows.state === "read" ? [...new Set(flows.steps.filter((s) => s.sender.kind === "record").map((s) => s.sender.id))] : [];
  const senderRecords = recordIds.length
    ? await part(timed("senderRecords", () => readSenderRecords(api, recordIds)))
    : { state: "none", rows: [] };

  const stopped = (flows.state === "read" && flows.stopped === true) || (alerts.state === "read" && alerts.rows.some((r) => r.meta === "unreadable" && /pressed Stop/.test(r.raw))) || shouldStop();
  timings.total = Date.now() - t0;
  return {
    schema: FACTS_SCHEMA, readAt: now.toISOString(), apiVersion: api.apiVersion, versionListFailed: api.versionListFailed === true,
    stopped, keys, authorized, owas, users, settings, limits, flows, alerts, senderRecords, timings,
  };
}
