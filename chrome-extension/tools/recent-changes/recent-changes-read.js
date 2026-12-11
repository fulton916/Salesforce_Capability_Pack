// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads the components that changed in a period. Read-only: GET through SfApi (SOQL queries and one describe per
// object), nothing else. Every read first waits for the org's newest API version, because Salesforce silently leaves out
// rows of objects newer than the version asked for.

import { useNewestVersion, soqlString, chunk } from "../../shared/sfconn.js";
import { TYPES, buildComponent, isObjectId, nsName } from "./recent-changes-types.js";

export const CONCURRENCY = 4; // kinds of component read at the same time
const LOOKUP_CHUNK = 100;
const FULLNAME_PARALLEL = 5;

/** "2026-12-04T00:00:00Z", the form a SOQL date-time literal takes. */
export const soqlDate = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** The condition for one kind: the period (first moment included, last moment not), the person, and the kind's own fixed condition. */
export function buildWhere(spec, { fromMs, toMs, userId }) {
  const parts = [];
  if (spec.where) parts.push(`(${spec.where})`);
  if (Number.isFinite(fromMs)) parts.push(`LastModifiedDate >= ${soqlDate(fromMs)}`);
  if (Number.isFinite(toMs)) parts.push(`LastModifiedDate < ${soqlDate(toMs)}`);
  if (userId && !spec.noWho) parts.push(`LastModifiedById = ${soqlString(userId)}`);
  return parts.join(" AND ");
}

export function buildQuery(spec, opts) {
  const who = spec.noWho ? "" : ", LastModifiedBy.Name";
  const where = buildWhere(spec, opts);
  return `SELECT Id, ${spec.fields}${nsSelect(spec)}, LastModifiedDate${who} FROM ${spec.from}${where ? ` WHERE ${where}` : ""}`;
}

/** The namespace field to select, when it is not already among the fields. */
function nsSelect(spec) {
  if (spec.ns === false) return "";
  const f = spec.ns || "NamespacePrefix";
  return spec.fields.split(/,\s*/).includes(f) ? "" : `, ${f}`;
}

/** What to tell a person about a failed read, in plain words (the raw text goes to "Technical details"). */
export function plainProblem(e) {
  const msg = String(e?.message || e || "");
  if (e?.status === 401) return { message: "Your Salesforce session has expired. Reload the Salesforce tab, then try again.", raw: e.detail || msg };
  if (/not supported|is not valid|INVALID_TYPE|sObject type/i.test(msg)) return { message: "This org does not offer this kind of component to read.", raw: msg };
  if (/REQUEST_LIMIT_EXCEEDED|TotalRequests/i.test(msg)) return { message: "Salesforce's daily limit of requests for this org was reached.", raw: msg };
  if (e?.status === 403 || /INSUFFICIENT_ACCESS|insufficient access|not authorized/i.test(msg)) return { message: "Your user is not allowed to read this kind of component.", raw: msg };
  return { message: "Salesforce did not answer this read.", raw: msg };
}

function personId(userId) { return userId || ""; }

export const RETRY_WAITS = [400, 1200]; // a lost connection or a Salesforce 5xx is asked again twice; 401, 403 and other 4xx are not

/** True for a lost connection (no HTTP status) or a Salesforce server error. */
export const isTransient = (e) => e?.status === undefined || e.status === null || (e.status >= 500 && e.status <= 599);

/** The same reads, each asked again after a short wait when the connection was lost or Salesforce answered 5xx. Still only reads. */
function retrying(api, sleep, control) {
  const again = async (fn) => {
    for (let i = 0; ; i++) {
      try { return await fn(); } catch (e) {
        if (!isTransient(e) || i >= RETRY_WAITS.length || control.cancel) throw e;
        await sleep(RETRY_WAITS[i]);
      }
    }
  };
  return {
    query: (soql, o) => again(() => api.query(soql, o)),
    describe: (name) => again(() => api.describe(name)),
    describeGlobal: () => again(() => api.describeGlobal()),
  };
}

/**
 * Read every kind. Options: { fromMs, toMs, userId, types (ids; default all), control ({cancel}), onProgress(info), onKind(result) }.
 * Returns { components, kinds, apiVersion, versionListFailed, orgNs, cancelled }. `kinds` has one entry for every kind asked:
 * { id, label, status: "ok" | "incomplete" | "failed" | "cancelled", rows, problem, raw, note }.
 */
export async function readChanges(rawApi, opts = {}) {
  const control = opts.control || { cancel: false };
  const specs = (opts.types ? TYPES.filter((t) => opts.types.includes(t.id)) : TYPES);
  const apiVersion = await useNewestVersion(rawApi);
  const api = retrying(rawApi, opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms))), control);
  const ctx = makeContext();
  try {
    const { records } = await api.query("SELECT NamespacePrefix FROM Organization");
    ctx.orgNs = records[0]?.NamespacePrefix || "";
  } catch { ctx.orgNs = undefined; }

  const kinds = new Array(specs.length);
  const components = [];
  let next = 0;
  let done = 0;
  async function worker() {
    for (;;) {
      if (control.cancel) return;
      const i = next++;
      if (i >= specs.length) return;
      const spec = specs[i];
      let result;
      try {
        result = await readKind(api, spec, opts, ctx, control);
      } catch (e) {
        const p = plainProblem(e);
        result = { id: spec.id, label: spec.label, status: "failed", rows: [], problem: p.message, raw: p.raw };
      }
      kinds[i] = { id: spec.id, label: spec.label, status: result.status, count: result.rows.length, problem: result.problem || "", raw: result.raw || "", note: result.note || "" };
      components.push(...result.rows);
      done++;
      if (opts.onKind) opts.onKind(kinds[i], result.rows);
      if (opts.onProgress) opts.onProgress({ done, total: specs.length, label: spec.label });
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, specs.length) }, worker));
  for (let i = 0; i < specs.length; i++) {
    if (!kinds[i]) kinds[i] = { id: specs[i].id, label: specs[i].label, status: "cancelled", count: 0, problem: "Not read: the search was stopped.", raw: "", note: "" };
  }
  return { components, kinds, apiVersion, versionListFailed: rawApi.versionListFailed === true, orgNs: ctx.orgNs, cancelled: control.cancel === true };
}

// ---------- lookups shared by every kind (read once) ----------

function makeContext() {
  const objects = new Map(); // 15-char Id -> {api, label} or null
  const folders = new Map(); // Id -> the folder's path (Parent/Folder), or "private", "nameless", "namespaced" or "unfiled$public"
  const folderInfo = new Map(); // Id -> { name, parent, hidden, ns } as Salesforce holds it
  const hiddenFolders = new Set(); // Ids of folders that are not shared with anyone
  const labels = new Map(); // object -> Map(apiName -> label), or null when it could not be read
  return {
    orgNs: undefined, objects, folders, folderInfo, hiddenFolders, labels,
    objectApi: (id) => objects.get(String(id).slice(0, 15))?.api || "",
    objectLabel: (id) => objects.get(String(id).slice(0, 15))?.label || "",
    fieldLabel: (obj, apiName) => labels.get(obj)?.get(apiName) || "",
    folder: (id) => folders.get(id),
    folderHidden: (id) => hiddenFolders.has(id),
    globalNames: undefined, // Set of the org's object names, or null when the list could not be read
    objectInOrg(name) { return this.globalNames ? this.globalNames.has(name) : undefined; },
    /** The org's object names, read once (a shared promise, so kinds read side by side do not read it twice). null when it could not be read. */
    loadObjectNames(api) {
      this.namesPromise ||= (async () => {
        try { this.globalNames = new Set(((await api.describeGlobal()).sobjects || []).map((o) => o.name)); } catch { this.globalNames = null; }
        return this.globalNames;
      })();
      return this.namesPromise;
    },
  };
}

async function lookupObjects(api, ctx, ids) {
  const need = [...new Set(ids.map((i) => String(i).slice(0, 15)))].filter((i) => !ctx.objects.has(i));
  for (const part of chunk(need, LOOKUP_CHUNK)) {
    const { records } = await api.query(`SELECT DurableId, QualifiedApiName, Label FROM EntityDefinition WHERE DurableId IN (${part.map(soqlString).join(", ")})`);
    for (const r of records) ctx.objects.set(String(r.DurableId).slice(0, 15), { api: r.QualifiedApiName, label: r.Label });
    for (const i of part) if (!ctx.objects.has(i)) ctx.objects.set(i, null);
  }
}

const FOLDER_DEPTH = 10; // folders inside folders are followed this far up; Salesforce allows far fewer

/**
 * Folders of email templates, reports and dashboards. An item's name in a package.xml is Folder/Name, and for a folder inside another
 * folder Parent/Folder/Name (a retrieve gave every one of 67 dashboards and 1,242 reports that way and none with the folder name alone),
 * so every parent is read too. ctx.folders holds, for each folder Id, the path, or "private", "nameless", "namespaced", "unfiled$public";
 * ctx.hiddenFolders holds the Ids of folders Salesforce calls hidden (a folder, or a parent of it, that is not shared with anyone).
 */
async function lookupFolders(api, ctx, ids) {
  const need = [...new Set(ids.filter(Boolean))].filter((i) => !ctx.folders.has(i));
  for (const i of need) {
    if (i.startsWith("00D")) ctx.folders.set(i, "unfiled$public"); // the org Id stands for "Unfiled Public"
    else if (i.startsWith("005")) ctx.folders.set(i, "private");
  }
  const real = need.filter((i) => !i.startsWith("00D") && !i.startsWith("005"));
  let pending = real;
  for (let depth = 0; depth < FOLDER_DEPTH && pending.length; depth++) {
    const want = [...new Set(pending)].filter((i) => !ctx.folderInfo.has(i));
    const parents = [];
    for (const part of chunk(want, LOOKUP_CHUNK)) {
      const { records } = await api.query(`SELECT Id, DeveloperName, ParentId, AccessType, NamespacePrefix FROM Folder WHERE Id IN (${part.map(soqlString).join(", ")})`);
      for (const r of records) {
        ctx.folderInfo.set(r.Id, { name: r.DeveloperName || "", parent: r.ParentId || "", hidden: r.AccessType === "Hidden", ns: r.NamespacePrefix || "" });
        if (r.ParentId && !ctx.folderInfo.has(r.ParentId)) parents.push(r.ParentId);
      }
    }
    pending = parents;
  }
  for (const id of real) {
    const names = [];
    let hidden = false;
    let code = "";
    let cur = id;
    for (let n = 0; n < FOLDER_DEPTH + 1 && cur; n++) {
      const f = ctx.folderInfo.get(cur);
      if (!f) { code = "unknown"; break; }
      if (!f.name) { code = "nameless"; break; }
      if (f.ns) { code = "namespaced"; break; }
      if (f.hidden) hidden = true;
      names.unshift(f.name);
      cur = f.parent;
    }
    if (cur && !code) code = "unknown"; // deeper than this page follows
    if (code === "unknown") continue; // left unset: "could not look up the folder"
    ctx.folders.set(id, code || names.join("/"));
    if (hidden && !code) ctx.hiddenFolders.add(id);
  }
}

async function lookupFieldLabels(api, ctx, objects, control) {
  const need = [...new Set(objects)].filter((o) => o && !ctx.labels.has(o));
  let i = 0;
  async function worker() {
    for (;;) {
      if (control.cancel) return;
      const o = need[i++];
      if (!o) return;
      try {
        const d = await api.describe(o);
        ctx.labels.set(o, new Map((d.fields || []).map((f) => [f.name, f.label])));
      } catch { ctx.labels.set(o, null); }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, need.length) }, worker));
}

// ---------- one kind ----------

async function readKind(api, spec, opts, ctx, control) {
  const queryOpts = { tooling: spec.api === "tooling" };
  const sameQuery = { fromMs: opts.fromMs, toMs: opts.toMs, userId: personId(opts.userId) };
  const { records, totalSize } = await api.query(buildQuery(spec, sameQuery), queryOpts);
  let status = records.length < totalSize ? "incomplete" : "ok";
  let problem = status === "incomplete" ? `Salesforce said ${totalSize} but gave ${records.length}.` : "";
  const notes = [];
  if (control.cancel) return { id: spec.id, label: spec.label, status: "cancelled", rows: [], problem: "Not read: the search was stopped." };

  // the objects, folders and field labels the rows need
  const refs = [];
  for (const r of records) {
    if (spec.ownId) refs.push(r.Id);
    const raw = spec.objRef ? spec.objRef(r) : undefined;
    if (raw && isObjectId(raw)) refs.push(raw);
  }
  let lookupFailed = false;
  if (refs.length) {
    try { await lookupObjects(api, ctx, refs); } catch { lookupFailed = true; }
  }
  if (spec.folderOf) {
    try { await lookupFolders(api, ctx, records.map((r) => spec.folderOf(r))); } catch { lookupFailed = true; }
  }
  if (spec.id === "customField") {
    const objs = records.map((r) => (spec.objRef(r) && isObjectId(spec.objRef(r)) ? ctx.objectApi(spec.objRef(r)) : spec.objRef(r))).filter(Boolean);
    await lookupFieldLabels(api, ctx, objs, control);
  }
  if (spec.objRef && !spec.unlisted && records.length) {
    const names = await ctx.loadObjectNames(api);
    if (names === null) notes.push("The list of the org's objects could not be read, so nothing that belongs to an object can be ticked.");
  }
  if (lookupFailed) notes.push("Some names could not be looked up, so those rows cannot be ticked.");

  let rows = [];
  if (spec.flow) rows = flowRows(spec, records, ctx);
  else {
    for (const r of records) {
      const b = buildComponent(spec, r, ctx);
      rows.push(rowOf(spec, r, b, !spec.noWho));
    }
  }
  const unnamedRows = rows.filter((x) => x.unnamedObject);
  if (unnamedRows.length) {
    // installed-package rows are left out of the lists until the switch is ticked, so the number shown apart can be smaller: say so
    const pkg = unnamedRows.filter((x) => x.installed).length;
    notes.push(`${unnamedRows.length.toLocaleString("en-US")} of ${rows.length.toLocaleString("en-US")} belong to objects Salesforce does not name to this page, so this page cannot look up their names and does not offer them (they are listed apart${pkg ? `; ${pkg.toLocaleString("en-US")} of them come from installed packages and show only when you tick the switch for those` : ""}).`);
  }
  if (opts.userId && spec.noWho) rows.forEach((x) => { x.whoNote = "unknown"; });

  // names that only Salesforce can give: one read for each
  const need = rows.filter((x) => x.needsFullName);
  if (need.length) {
    let n = 0;
    let bad = 0;
    let refused = 0;
    async function worker() {
      for (;;) {
        if (control.cancel) return;
        const x = need[n++];
        if (!x) return;
        try {
          const res = await api.query(`SELECT FullName FROM ${spec.from} WHERE Id = ${soqlString(x.id)}`, { tooling: true });
          const fn = res.records[0]?.FullName;
          if (typeof fn === "string" && fn) x.member = fn;
          else { x.why = "Salesforce did not give this component's exact name."; bad++; }
        } catch (e) {
          // Salesforce says in so many words that it cannot retrieve a layout of this object: that is an answer, not a failed read
          if (spec.id === "layout" && /cannot retrieve layout/i.test(String(e?.message || ""))) { x.why = `Salesforce says a layout of this object cannot be retrieved (it answered: ${String(e.message).slice(0, 120)}).`; refused++; }
          else { x.why = "Salesforce did not give this component's exact name."; bad++; }
        }
        x.needsFullName = false;
      }
    }
    await Promise.all(Array.from({ length: Math.min(FULLNAME_PARALLEL, need.length) }, worker));
    if (control.cancel) { for (const x of need) if (x.needsFullName) { x.why = "Not read: the search was stopped."; x.needsFullName = false; } }
    if (bad) notes.push(`${bad} of ${need.length} exact names could not be read, so those rows cannot be ticked.`);
    if (refused) notes.push(`For ${refused} of ${need.length} layouts Salesforce answered that it cannot retrieve a layout of that object, so they cannot be ticked.`);
  }
  if (control.cancel) status = status === "ok" ? "incomplete" : status;
  if (control.cancel && !problem) problem = "The search was stopped before every name was read.";
  return { id: spec.id, label: spec.label, status, rows, problem, note: notes.join(" ") };
}

function rowOf(spec, r, b, hasWho) {
  const ms = Date.parse(String(r.LastModifiedDate || "").replace(/([+-])(\d{2})(\d{2})$/, "$1$2:$3"));
  return {
    type: spec.id, typeLabel: spec.label, meta: spec.meta, id: r.Id, label: b.label, name: b.name, object: b.object,
    member: b.member, why: b.member && !b.unsure ? "" : b.why || (b.needsFullName ? "" : "The name could not be built."), needsFullName: b.needsFullName,
    installed: b.installed, own: b.own, unsure: b.unsure, unnamedObject: b.unnamedObject === true, warn: b.warn || "", who: hasWho ? r.LastModifiedBy?.Name || "" : "", whoKnown: hasWho, ms: Number.isFinite(ms) ? ms : null, versions: 0,
  };
}

/** Flow versions become one component per flow (its newest changed version), counting the versions. */
function flowRows(spec, records, ctx) {
  const by = new Map();
  for (const r of records) {
    const dev = r.Definition?.DeveloperName;
    const key = `${r.Definition?.NamespacePrefix || ""}|${dev || `?${r.Id}`}`;
    const ms = Date.parse(String(r.LastModifiedDate || "").replace(/([+-])(\d{2})(\d{2})$/, "$1$2:$3"));
    const cur = by.get(key);
    if (!cur) by.set(key, { newest: r, ms, versions: 1 });
    else { cur.versions++; if (ms > cur.ms) { cur.newest = r; cur.ms = ms; } }
  }
  const rows = [];
  for (const { newest, ms, versions } of by.values()) {
    const b = buildComponent(spec, newest, ctx);
    if (newest.Definition?.DeveloperName) b.member = nsName(newest.Definition.NamespacePrefix || "", newest.Definition.DeveloperName);
    else b.why = "This flow version has no flow behind it; it cannot be named.";
    const row = rowOf(spec, newest, b, true);
    row.ms = Number.isFinite(ms) ? ms : null;
    row.versions = versions;
    rows.push(row);
  }
  return rows;
}

