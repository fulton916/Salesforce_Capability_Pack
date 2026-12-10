// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Development page for shared/change-panel.js. Not in the released extension (dev/ is left out of the zip).
//   ?demo=1  a fake org in memory (dev/fake-org.js): each scenario shows one way a save can go.
//   ?live=1  the real org behind a dev server started with --allow-changes (a throwaway Developer Edition org only).
// The browser has no extension storage here, so the page stands in for the "Allow changes to Salesforce" switch with a box on
// the page. That stand-in is refused inside the real extension (see useDevStorage in shared/menu-settings.js).
import { useDevStorage } from "../shared/menu-settings.js";
import { SfApi } from "../shared/sfconn.js";
import { planUpdate, planCreate, WriteError } from "../shared/org-write.js";
import { mountChangePanel } from "../shared/change-panel.js";
import { createFakeOrg, fakeId } from "./fake-org.js";

const params = new URLSearchParams(location.search);
const LIVE = params.has("live");
const $ = (id) => document.getElementById(id);
const store = { on: true, async get() { return { allowChanges: store.on }; }, async set() {} };
useDevStorage(store);
// The browser tells an open panel when the switch changes through its storage change event; this page has none, so it stands one in.
const storageListeners = new Set();
if (!globalThis.chrome) globalThis.chrome = { storage: { onChanged: { addListener: (f) => storageListeners.add(f), removeListener: (f) => storageListeners.delete(f) } } };
$("switch").addEventListener("change", () => { store.on = $("switch").checked; for (const f of storageListeners) f({ allowChanges: { newValue: store.on } }, "local"); });
$("m-demo").setAttribute("aria-current", LIVE ? "false" : "page");
$("m-live").setAttribute("aria-current", LIVE ? "page" : "false");
$("where").textContent = LIVE ? "Live: through this dev server" : "Demo: a fake org in memory";
$("demo-controls").hidden = LIVE;
$("live-controls").hidden = !LIVE;

let mounted = null, current = null;
const fail = (e) => { const b = $("error"); b.textContent = e instanceof WriteError ? e.plain : `Something went wrong: ${e?.message || e}`; b.hidden = false; };
async function show(plan) {
  $("error").hidden = true;
  mounted?.destroy();
  current = plan;
  mounted = await mountChangePanel($("panel"), plan);
}

const n = (k, extra) => Array.from({ length: k }, (_, i) => ({ Name: `ZZ Write ${i + 1}`, Phone: `100${i}`, ...extra }));
const phones = (org, to = "555") => [...org.records.keys()].map((id) => ({ id, values: { Phone: to, Industry: "Energy" } }));
// Each scenario builds a fake org, makes the preview, and may then disturb the org (as another person would) before saving.
const SCENARIOS = {
  "Success (30 records, sandbox)": async () => { const o = createFakeOrg({ records: n(30) }); return [o, await planUpdate(o.api, { object: "Account", changes: phones(o) })]; },
  "Validation rule refuses some records": async () => { const o = createFakeOrg({ records: n(6) }); const ids = [...o.records.keys()]; return [o, await planUpdate(o.api, { object: "Account", changes: ids.map((id, i) => ({ id, values: { Phone: i % 2 ? "BAD 1" : "555" } })) })]; },
  "Required field refused": async () => { const o = createFakeOrg({ records: n(3), refuse: (r, v) => (v.Description === "x" ? { statusCode: "REQUIRED_FIELD_MISSING", message: "Required fields are missing: [Rating]", fields: ["Rating"] } : null) }); return [o, await planUpdate(o.api, { object: "Account", changes: [...o.records.keys()].map((id) => ({ id, values: { Description: "x" } })) })]; },
  "A record is locked": async () => { const o = createFakeOrg({ records: [...n(3), { Name: "ZZ Write locked", locked: true }] }); return [o, await planUpdate(o.api, { object: "Account", changes: phones(o) })]; },
  "Changed by someone since the preview": async () => { const o = createFakeOrg({ records: n(5) }); const p = await planUpdate(o.api, { object: "Account", changes: phones(o) }); const ids = [...o.records.keys()]; o.records.get(ids[1]).Phone = "someone else"; o.records.get(ids[3]).SystemModstamp = "2026-06-01T10:00:00.000+0000"; return [o, p]; },
  "Salesforce's answer is lost": async () => { const o = createFakeOrg({ records: n(450), script: ["lose"] }); return [o, await planUpdate(o.api, { object: "Account", changes: phones(o) })]; },
  "Three groups in a row fail (800 records)": async () => { const o = createFakeOrg({ records: n(800) }); return [o, await planUpdate(o.api, { object: "Account", changes: phones(o, "BAD 2") })]; },
  "Production org (asks for its name)": async () => { const o = createFakeOrg({ records: n(12), sandbox: false, orgName: "Acme Corp" }); return [o, await planUpdate(o.api, { object: "Account", changes: phones(o) })]; },
  "Several errors for one record": async () => { const o = createFakeOrg({ records: n(3), refuse: (r, v) => (v.Phone === "BAD 1" ? [{ statusCode: "FIELD_CUSTOM_VALIDATION_EXCEPTION", message: "Phone must be a real number.", fields: ["Phone"] }, { statusCode: "FIELD_CUSTOM_VALIDATION_EXCEPTION", message: "Industry is needed for Energy.", fields: ["Industry"] }] : null) }); return [o, await planUpdate(o.api, { object: "Account", changes: [...o.records.keys()].map((id, i) => ({ id, values: { Phone: i ? "555" : "BAD 1", Industry: "Energy" } })) })]; },
  "Developer Edition org (asks for its name)": async () => { const o = createFakeOrg({ records: n(4), sandbox: false, edition: "Developer Edition", orgName: "Acme Dev" }); return [o, await planUpdate(o.api, { object: "Account", changes: phones(o) })]; },
  "Access check could not be read": async () => { const o = createFakeOrg({ records: n(4), noAccessRead: true }); return [o, await planUpdate(o.api, { object: "Account", changes: phones(o) })]; },
  "1,234 records (type 1,234 or 1234)": async () => { const o = createFakeOrg({ records: n(1234) }); return [o, await planUpdate(o.api, { object: "Account", changes: phones(o) })]; },
  "Values refused (date, number, time)": async () => { const o = createFakeOrg({ records: n(4) }); const ids = [...o.records.keys()]; return [o, await planUpdate(o.api, { object: "Account", changes: [{ id: ids[0], values: { RenewalDate__c: "09/12/2026" } }, { id: ids[1], values: { AnnualRevenue: "1,234" } }, { id: ids[2], values: { LastCall__c: "2026-09-12T10:00:00" } }, { id: ids[3], values: { AnnualRevenue: "1.005", Phone: " 555 " } }] })]; },
  "2,000 records": async () => { const o = createFakeOrg({ records: n(2000) }); return [o, await planUpdate(o.api, { object: "Account", changes: phones(o) })]; },
  "More than 2,000 records (refused)": async () => { const o = createFakeOrg({ records: n(5) }); const c = phones(o); while (c.length < 2001) c.push({ id: fakeId("001", 5000 + c.length), values: { Phone: "1" } }); return [o, await planUpdate(o.api, { object: "Account", changes: c })]; },
  "Create 5 records": async () => { const o = createFakeOrg({}); return [o, await planCreate(o.api, { object: "Account", records: [...n(4), { Phone: "no name" }] })]; },
  "A blocked object (User)": async () => { const o = createFakeOrg({}); return [o, await planUpdate(o.api, { object: "User", changes: [{ id: fakeId("005", 1), values: { Name: "x" } }] })]; },
};
for (const name of Object.keys(SCENARIOS)) $("scenario").append(new Option(name, name));
$("make").addEventListener("click", async () => {
  try { const [, plan] = await SCENARIOS[$("scenario").value](); await show(plan); } catch (e) { mounted?.destroy(); fail(e); }
});

if (LIVE) {
  const api = new SfApi({ apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf` });
  let on = false;
  try { on = (await (await fetch("/__changes")).json()).allowChanges === true; } catch { /* not a dev server */ }
  store.on = on && $("switch").checked;
  $("switch").checked = store.on;
  $("switch").disabled = !on;
  $("live-status").textContent = on ? "" : "This dev server was not started with --allow-changes, so changes are off.";
  $("live-make").addEventListener("click", async () => {
    try {
      const list = JSON.parse($("json").value);
      const plan = await ($("kind").value === "create" ? planCreate(api, { object: $("object").value.trim(), records: list }) : planUpdate(api, { object: $("object").value.trim(), changes: list }));
      await show(plan);
    } catch (e) { mounted?.destroy(); fail(e instanceof SyntaxError ? new Error("That is not valid JSON.") : e); }
  });
}
