// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads what "Compare one flow, class or rule between two orgs" needs. Read-only: every call is a GET (a SOQL or Tooling SOQL
// query through SfApi). Nothing is written to the org and nothing is stored. Items are found in each org by API name
// (namespace + name; for a validation rule namespace + object + rule name), never by Id: an Id from one org is never used in the other.

import { useNewestVersion, soqlString } from "../../shared/sfconn.js";
import { versionsToRead, whyUnreadable } from "../../shared/flows-read.js";
import { isHiddenBody, flowKey } from "./compare-component-logic.js";

const nsCondition = (ns) => (ns ? `NamespacePrefix = ${soqlString(ns)}` : "NamespacePrefix = null");

/** A plain reason and the raw text for "Technical details". `what` is a phrase such as "the class". */
export function plainReason(e, what) {
  const raw = String(e?.detail || e?.message || e || "");
  if (e?.status === 401) return { plain: "Your Salesforce session has expired. Reload the Salesforce tab, then try again.", raw, auth: true };
  if (e?.status === 403) return { plain: `You may not be allowed to read ${what}.`, raw };
  if (e && e.name === "TypeError") return { plain: `Salesforce could not be reached, so ${what} could not be read. Check your connection and the Salesforce tab, then try again.`, raw };
  return { plain: `Salesforce would not let us read ${what}.`, raw };
}

const unreadable = (e, what) => ({ state: "unreadable", ...plainReason(e, what) });
const missing = () => ({ state: "missing" });

// ---------- the lists of names (for the picker) ----------

const LISTS = {
  class: { tooling: false, soql: "SELECT Name, NamespacePrefix FROM ApexClass" },
  trigger: { tooling: false, soql: "SELECT Name, NamespacePrefix, TableEnumOrId FROM ApexTrigger" },
  flow: { tooling: false, soql: "SELECT ApiName, Label, NamespacePrefix, IsActive FROM FlowDefinitionView" },
  rule: { tooling: true, soql: "SELECT ValidationName, NamespacePrefix, Active, EntityDefinition.QualifiedApiName FROM ValidationRule" },
};

const listItem = (kindId, r) => {
  if (kindId === "rule") {
    const object = r.EntityDefinition?.QualifiedApiName || "";
    return { name: r.ValidationName || "", namespace: r.NamespacePrefix || "", object, label: object ? `${object}: ${r.ValidationName}` : String(r.ValidationName || "") };
  }
  if (kindId === "flow") return { name: r.ApiName || "", namespace: r.NamespacePrefix || "", object: "", label: r.Label || r.ApiName || "" };
  if (kindId === "trigger") return { name: r.Name || "", namespace: r.NamespacePrefix || "", object: r.TableEnumOrId || "", label: r.TableEnumOrId ? `${r.Name} (on ${r.TableEnumOrId})` : String(r.Name || "") };
  return { name: r.Name || "", namespace: r.NamespacePrefix || "", object: "", label: r.Name || "" };
};

/**
 * The names of one kind in one org: {status: "ok" | "partial" | "failed", items, reason?, raw?}. "partial" when Salesforce announced more
 * rows than were read: then "is it in this org?" is not answered by the list. Never throws; a session that ended is `auth: true`.
 */
export async function readNames(api, kindId) {
  const def = LISTS[kindId];
  try {
    await useNewestVersion(api);
    const { records, totalSize } = await api.query(def.soql, { tooling: def.tooling });
    const items = records.map((r) => listItem(kindId, r)).filter((i) => i.name);
    return { status: records.length >= totalSize ? "ok" : "partial", items, total: totalSize };
  } catch (e) {
    return { status: "failed", items: [], ...plainReason(e, `the list of ${kindId === "class" ? "Apex classes" : kindId === "trigger" ? "Apex triggers" : kindId === "flow" ? "flows" : "validation rules"}`) };
  }
}

// ---------- one item ----------

async function readClass(api, ref) {
  const { records } = await api.query(`SELECT Name, NamespacePrefix, Body, ApiVersion, Status FROM ApexClass WHERE Name = ${soqlString(ref.name)} AND ${nsCondition(ref.namespace)}`);
  if (!records.length) return missing();
  if (records.length > 1) return { state: "unreadable", plain: "More than one class has this name, so the page cannot tell which one to read.", raw: `${records.length} rows` };
  const r = records[0];
  if (isHiddenBody(r.Body)) return { state: "unreadable", hidden: true, plain: "", raw: "" };
  if (typeof r.Body !== "string") return { state: "unreadable", plain: "Salesforce did not return the code of this class.", raw: "" };
  return { state: "ok", kind: "class", body: r.Body, details: [["API version", r.ApiVersion != null ? Number(r.ApiVersion).toFixed(1) : ""], ["Status", r.Status || ""]] };
}

const EVENTS = [["UsageBeforeInsert", "before insert"], ["UsageAfterInsert", "after insert"], ["UsageBeforeUpdate", "before update"], ["UsageAfterUpdate", "after update"], ["UsageBeforeDelete", "before delete"], ["UsageAfterDelete", "after delete"], ["UsageAfterUndelete", "after undelete"]];

async function readTrigger(api, ref) {
  const cols = ["Name", "NamespacePrefix", "Body", "TableEnumOrId", "ApiVersion", "Status", ...EVENTS.map((e) => e[0])];
  const { records } = await api.query(`SELECT ${cols.join(", ")} FROM ApexTrigger WHERE Name = ${soqlString(ref.name)} AND ${nsCondition(ref.namespace)}`);
  if (!records.length) return missing();
  if (records.length > 1) return { state: "unreadable", plain: "More than one trigger has this name, so the page cannot tell which one to read.", raw: `${records.length} rows` };
  const r = records[0];
  if (isHiddenBody(r.Body)) return { state: "unreadable", hidden: true, plain: "", raw: "" };
  if (typeof r.Body !== "string") return { state: "unreadable", plain: "Salesforce did not return the code of this trigger.", raw: "" };
  const events = EVENTS.filter(([f]) => r[f] === true).map(([, w]) => w);
  return {
    state: "ok", kind: "trigger", body: r.Body,
    details: [["Object", r.TableEnumOrId || ""], ["Runs", events.length ? events.join(", ") : "(no event)"], ["API version", r.ApiVersion != null ? Number(r.ApiVersion).toFixed(1) : ""], ["Status", r.Status || ""]],
  };
}

async function readRule(api, ref) {
  if (!ref.object) return { state: "unreadable", plain: "Salesforce did not say which object this rule belongs to, so it cannot be found in the other org by name.", raw: "" };
  const where = `ValidationName = ${soqlString(ref.name)} AND EntityDefinition.QualifiedApiName = ${soqlString(ref.object)} AND ${nsCondition(ref.namespace)}`;
  const { records } = await api.query(`SELECT Id, ValidationName, Metadata FROM ValidationRule WHERE ${where}`, { tooling: true });
  if (!records.length) return missing();
  if (records.length > 1) return { state: "unreadable", plain: "More than one rule has this name on this object, so the page cannot tell which one to read.", raw: `${records.length} rows` };
  const m = records[0].Metadata;
  if (!m || typeof m !== "object") return { state: "unreadable", plain: "Salesforce did not return the contents of this rule (rules from installed packages are often hidden).", raw: "" };
  return {
    state: "ok", kind: "rule",
    rule: { active: m.active, description: m.description, errorConditionFormula: m.errorConditionFormula, errorDisplayField: m.errorDisplayField, errorMessage: m.errorMessage },
  };
}

const FLOW_COLS = ["Id", "DurableId", "ApiName", "Label", "ProcessType", "IsActive", "ActiveVersionId", "LatestVersionId", "NamespacePrefix", "ManageableState"];

async function readFlow(api, ref) {
  const names = ref.namespace ? [ref.name, `${ref.namespace}__${ref.name}`] : [ref.name];
  const { records } = await api.query(`SELECT ${FLOW_COLS.join(", ")} FROM FlowDefinitionView WHERE ApiName IN (${names.map(soqlString).join(", ")})`);
  // The namespace is matched here, so the answer does not depend on how Salesforce spells the API name of a packaged flow.
  const bare = (r) => {
    const ns = String(r.NamespacePrefix || "");
    const n = String(r.ApiName || "");
    return flowKey(ns, ns && n.toLowerCase().startsWith(`${ns.toLowerCase()}__`) ? n.slice(ns.length + 2) : n);
  };
  const hits = records.filter((r) => bare(r) === flowKey(ref.namespace, ref.name));
  if (!hits.length) return missing();
  const r = hits[0];
  const def = {
    id: r.DurableId || r.Id, apiName: r.ApiName || "", label: r.Label || r.ApiName || "", isActive: !!r.IsActive,
    activeVersionId: r.ActiveVersionId || null, latestVersionId: r.LatestVersionId || null, namespace: r.NamespacePrefix || "", managed: r.ManageableState === "installed",
  };
  const jobs = versionsToRead([def], { includeInactive: true });
  const job = jobs.find((j) => j.versionKind === "active") || jobs.find((j) => j.versionKind === "latest");
  if (!job) return { state: "unreadable", plain: "Salesforce did not say which version of this flow to read.", raw: "" };
  if (!job.versionId) {
    const why = whyUnreadable(job, null);
    return { state: "unreadable", plain: why.plain, raw: why.raw };
  }
  let rec;
  try {
    ({ records: [rec] } = await api.query(`SELECT Id, VersionNumber, Status, Metadata FROM Flow WHERE Id = ${soqlString(job.versionId)}`, { tooling: true }));
  } catch (e) {
    if (e?.status === 401) throw e;
    return unreadable(e, "this flow");
  }
  const meta = rec?.Metadata;
  const why = whyUnreadable(job, { metadata: meta && typeof meta === "object" ? meta : null });
  if (why) return { state: "unreadable", plain: why.plain, raw: why.raw };
  return {
    state: "ok", kind: "flow", metadata: meta, versionNumber: rec.VersionNumber ?? null, versionKind: job.versionKind, versionStatus: rec.Status || "",
    // Whether the flow is on in this org is part of the answer to "is it the same?", so it is compared apart from the text.
    details: [["Active in this org", job.versionKind === "active" ? "yes" : "no (showing the latest version)"]],
  };
}

const READERS = { class: readClass, trigger: readTrigger, rule: readRule, flow: readFlow };
const WHAT = { class: "this class", trigger: "this trigger", rule: "this rule", flow: "this flow" };

/**
 * Read one item from one org, found by `ref` ({name, namespace, object}). Returns a side:
 *   {state: "ok", kind, ...} | {state: "missing"} (the question was answered: nothing with this name) |
 *   {state: "unreadable", plain, raw, hidden?} (the question could not be answered).
 * A 401 is thrown, so the page can say the session ended; every other failure becomes "unreadable".
 */
export async function readSide(api, kindId, ref) {
  try {
    await useNewestVersion(api);
    return await READERS[kindId](api, ref);
  } catch (e) {
    if (e?.status === 401) throw e;
    return unreadable(e, WHAT[kindId]);
  }
}
