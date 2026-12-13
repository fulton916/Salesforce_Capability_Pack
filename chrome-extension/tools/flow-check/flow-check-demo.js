// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The made-up org for ?demo=1: a stand-in for fetch that answers the same GET requests the page sends (the list of
// API versions, the FlowDefinitionView query and the one-flow-at-a-time Tooling query for a flow's contents), from
// samples/flow_check_demo.json, so the real reader and the real checks run on invented data.
// Every name, Id and address in the sample is made up. Pure: no browser, no network.

export const DEMO_ORG = { name: "Demo org (made up)", host: "demo.invalid" };

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) });
const fail = (status, message, errorCode) => reply(status, [{ message, errorCode }]);

/** `sample` is the parsed samples/flow_check_demo.json. `delayMs` slows each answer so the progress line and Stop can be tried. */
export function createDemoFetch(sample, { delayMs = 0 } = {}) {
  return async function demoFetch(url) {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    const u = new URL(url, "https://demo.invalid");
    const p = u.pathname.replace(/^\/sf(?=\/services\/)/, "");
    if (p === "/services/data/") return reply(200, (sample.versions || []).map((v) => ({ version: v, label: v, url: `/services/data/v${v}` })));
    const rest = p.replace(/^\/services\/data\/v[\d.]+/, "");
    const q = decodeURIComponent(String(u.searchParams.get("q") || "").replace(/\+/g, " "));
    if (rest === "/query/" && /FROM FlowDefinitionView/.test(q)) {
      const records = sample.flows.map((f) => f.def);
      return reply(200, { done: true, totalSize: records.length, records });
    }
    if (rest === "/tooling/query/") {
      const m = /FROM Flow WHERE Id = '([^']+)'/.exec(q);
      if (!m) return fail(400, "The demo answers only the flow contents query.", "INVALID_QUERY");
      const flow = sample.flows.find((f) => f.def.ActiveVersionId === m[1] || f.def.LatestVersionId === m[1]);
      if (flow?.readError) return fail(flow.readError.status, flow.readError.message, flow.readError.errorCode);
      const records = flow ? [{ Id: m[1], Metadata: flow.metadata }] : [];
      return reply(200, { done: true, totalSize: records.length, records });
    }
    return fail(404, `The demo does not answer ${rest}.`, "NOT_FOUND");
  };
}
