// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The made-up orgs for ?demo=1: a stand-in for fetch that answers the same GET requests the page sends (the version list and the
// queries for names and for one item), from one org of samples/compare_component_demo.json, so the real reader and the real
// comparison run on invented data. Every name, Id and address in the sample is made up. Pure: no browser, no network.

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) });
const fail = (status, message, errorCode) => reply(status, [{ message, errorCode }]);

const one = (q, re) => { const m = re.exec(q); return m ? m[1].replace(/\\'/g, "'") : null; };
const nsOf = (q) => (/NamespacePrefix = null/.test(q) ? "" : one(q, /NamespacePrefix = '((?:[^'\\]|\\.)*)'/) ?? "");
const sameNs = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();

const page = (records) => reply(200, { done: true, totalSize: records.length, records });
const body = (b) => (Array.isArray(b) ? b.join("\n") + "\n" : String(b ?? ""));

/** `org` is one entry of the sample's `orgs`. `delayMs` slows each answer a little so the "reading" state can be seen. */
export function createDemoFetch(sample, org, { delayMs = 0 } = {}) {
  return async function demoFetch(url) {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    const u = new URL(url, "https://demo.invalid");
    const p = u.pathname.replace(/^\/sf2?(?=\/services\/)/, "");
    if (p === "/services/data/") return reply(200, (sample.versions || []).map((v) => ({ version: v, label: v, url: `/services/data/v${v}` })));
    const rest = p.replace(/^\/services\/data\/v[\d.]+/, "");
    const q = String(u.searchParams.get("q") || "");
    const tooling = rest === "/tooling/query/";
    if (rest !== "/query/" && !tooling) return fail(404, `The demo does not answer ${rest}.`, "NOT_FOUND");

    if (!tooling && /FROM ApexClass/.test(q)) {
      const name = one(q, /Name = '((?:[^'\\]|\\.)*)'/);
      if (name === null) return page((org.classes || []).map((c) => ({ Name: c.name, NamespacePrefix: c.namespace || null })));
      const c = (org.classes || []).find((x) => x.name.toLowerCase() === name.toLowerCase() && sameNs(x.namespace, nsOf(q)));
      if (c?.readError) return fail(c.readError.status, c.readError.message, c.readError.errorCode);
      return page(c ? [{ Name: c.name, NamespacePrefix: c.namespace || null, Body: c.body.length === 1 && c.body[0] === "(hidden)" ? "(hidden)" : body(c.body), ApiVersion: c.apiVersion, Status: c.status }] : []);
    }
    if (!tooling && /FROM ApexTrigger/.test(q)) {
      const name = one(q, /Name = '((?:[^'\\]|\\.)*)'/);
      if (name === null) return page((org.triggers || []).map((t) => ({ Name: t.name, NamespacePrefix: t.namespace || null, TableEnumOrId: t.object })));
      const t = (org.triggers || []).find((x) => x.name.toLowerCase() === name.toLowerCase() && sameNs(x.namespace, nsOf(q)));
      if (!t) return page([]);
      const ev = (w) => (t.events || []).includes(w);
      return page([{
        Name: t.name, NamespacePrefix: t.namespace || null, Body: body(t.body), TableEnumOrId: t.object, ApiVersion: t.apiVersion, Status: t.status,
        UsageBeforeInsert: ev("before insert"), UsageAfterInsert: ev("after insert"), UsageBeforeUpdate: ev("before update"), UsageAfterUpdate: ev("after update"),
        UsageBeforeDelete: ev("before delete"), UsageAfterDelete: ev("after delete"), UsageAfterUndelete: ev("after undelete"),
      }]);
    }
    if (!tooling && /FROM FlowDefinitionView/.test(q)) {
      const names = /ApiName IN \(([^)]*)\)/.exec(q);
      const want = names ? [...names[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1].toLowerCase()) : null;
      const rows = (org.flows || []).filter((f) => !want || want.includes(f.apiName.toLowerCase()));
      return page(rows.map((f) => ({
        Id: `3ddDEMO${f.apiName.length}`, DurableId: `300DEMO${f.apiName.length}`, ApiName: f.apiName, Label: f.label, ProcessType: "AutolaunchedFlow",
        IsActive: f.isActive, ActiveVersionId: f.activeVersionId || null, LatestVersionId: f.latestVersionId || null, NamespacePrefix: f.namespace || null,
        ManageableState: f.managed ? "installed" : "unmanaged",
      })));
    }
    if (tooling && /FROM Flow WHERE Id = /.test(q)) {
      const id = one(q, /Id = '([^']+)'/);
      for (const f of org.flows || []) {
        const v = (f.versions || []).find((x) => x.id === id);
        if (v) return page([{ Id: v.id, VersionNumber: v.number, Status: v.status, Metadata: v.metadata }]);
      }
      return page([]);
    }
    if (tooling && /FROM ValidationRule/.test(q)) {
      const name = one(q, /ValidationName = '((?:[^'\\]|\\.)*)'/);
      if (name === null) return page((org.rules || []).map((r) => ({ ValidationName: r.name, NamespacePrefix: r.namespace || null, Active: r.active, EntityDefinition: { QualifiedApiName: r.object } })));
      const obj = one(q, /EntityDefinition\.QualifiedApiName = '((?:[^'\\]|\\.)*)'/);
      const r = (org.rules || []).find((x) => x.name.toLowerCase() === name.toLowerCase() && x.object.toLowerCase() === String(obj).toLowerCase() && sameNs(x.namespace, nsOf(q)));
      return page(r ? [{ Id: `03dDEMO${r.name.length}`, ValidationName: r.name, Metadata: {
        active: r.active, description: r.description, errorConditionFormula: r.errorConditionFormula, errorDisplayField: r.errorDisplayField, errorMessage: r.errorMessage,
        shouldEvaluateOnClient: null, urls: null,
      } }] : []);
    }
    return fail(400, "The demo does not answer this query.", "INVALID_QUERY");
  };
}
