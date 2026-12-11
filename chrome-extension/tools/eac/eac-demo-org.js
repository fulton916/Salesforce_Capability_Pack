// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Einstein Activity Capture": a made-up org in memory, for the demo (?demo=1&changes=1) and the offline tests. It answers the few requests that
// "Add these people from here" makes (the describe of UserEmailCalendarSync, the users, every assignment in pages, who is signed in, the one
// composite save), so the real code of shared/org-write.js and the shared panel run on it. It talks to no network. Every value is invented.
// What a real org answers to such a create has never been seen: this made-up org only plays the answers the tests and the demo need, and it says so
// in the demo's hints. Like the real object, every assignment it holds has the same placeholder Id, and a query with a WHERE or a COUNT() on it
// is answered wrongly on purpose (so any code that asks one is caught).
import { SfApi } from "../../shared/sfconn.js";

export const PLACEHOLDER_ID = "000000000000000AAA";
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) });
const key15 = (id) => String(id).slice(0, 15);
const F = (name, label, type, extra = {}) => ({ name, label, type, updateable: false, createable: false, nillable: true, nameField: false, queryable: true, length: 0, ...extra });

/** The describe of UserEmailCalendarSync as the org's field settings were read (2026-12-11): created and updated, not deleted. */
export const eacDescribe = (mayCreate = true) => ({
  name: "UserEmailCalendarSync", label: "User Email Calendar Sync", keyPrefix: "0fm", custom: false, customSetting: false, layoutable: false, queryable: true,
  createable: mayCreate, updateable: mayCreate, deletable: false,
  fields: [
    F("Id", "Record ID", "id", { nillable: false }), F("ExternalId", "External ID", "string", { createable: mayCreate, updateable: mayCreate, length: 255 }),
    F("AssignedId", "Assigned ID", "string", { createable: mayCreate, updateable: mayCreate, length: 18 }),
    F("ConfigurationId", "Configuration ID", "string", { createable: mayCreate, updateable: mayCreate, length: 18 }),
  ],
});

/** Options:
 *    users [{Id, Name, Username, IsActive, ProfileId}], assignments [{AssignedId, ConfigurationId}] (the Id of each is made the placeholder),
 *    mayCreate (the signed-in person's permission), pageSize (assignments come in pages of this size), orgName, sandbox, me (the signed-in user's Id),
 *    onCreate(user, request) -> "ok" | "silent" (accepted, placeholder Id, but not stored) | "refuse" | "lose" (stored, the answer is lost) | "lose-unsaved",
 *    script: one entry per composite request: undefined | "ok" | "lose" | "lose-unsaved" | { http, body } | { results: [...] } (these exact results),
 *    beforeRead(n, what) runs before the n-th read of "users" or "assignments" (a test can change the org "in between"), whenSent(n) runs when request n arrives. */
export function createEacOrg(opts = {}) {
  const users = [...(opts.users || [])];
  const assignments = (opts.assignments || []).map((a) => ({ Id: PLACEHOLDER_ID, AssignedId: a.AssignedId, ConfigurationId: a.ConfigurationId }));
  const log = [], reads = { users: 0, assignments: 0 }, pages = new Map();
  const state = { sends: 0, lost: false, script: [...(opts.script || [])], me: opts.me || "005DEMO00000900AAA" };
  let seq = 0;

  const serve = (rows, from, token, size) => {
    const end = size ? from + size : rows.length;
    const body = { totalSize: rows.length, done: end >= rows.length, records: rows.slice(from, end) };
    if (!body.done) body.nextRecordsUrl = `/services/data/v62.0/query/01g${token}-${end}`;
    return json(200, body);
  };
  function query(soql) {
    const m = /^SELECT (.+?) FROM (\w+)(?: WHERE (.*))?$/.exec(soql);
    if (!m) return json(400, [{ message: "bad query", errorCode: "MALFORMED_QUERY" }]);
    const [, sel, from, where = ""] = m;
    const fields = sel.split(",").map((s) => s.trim());
    const pick = (rows) => rows.map((r) => Object.fromEntries(fields.map((f) => [f, r[f] ?? null])));
    if (from === "Organization") return json(200, { totalSize: 1, done: true, records: [{ Id: "00D000000000001AAA", Name: opts.orgName || "Demo org (made up)", IsSandbox: opts.sandbox === true, OrganizationType: opts.edition || "Enterprise Edition", TrialExpirationDate: null }] });
    if (from === "User") {
      reads.users++;
      const ids = [...where.matchAll(/'([^']*)'/g)].map((x) => x[1]);
      opts.beforeRead?.(reads.users, "users", ids);
      const found = pick(ids.map((id) => users.find((u) => key15(u.Id) === key15(id))).filter(Boolean));
      return json(200, { totalSize: found.length, done: true, records: found });
    }
    if (from === "UserEmailCalendarSync") {
      if (where || /COUNT\(/i.test(sel)) return json(where ? 500 : 200, where ? [{ message: "An unexpected error occurred (made up: a WHERE on this object)", errorCode: "UNKNOWN_EXCEPTION" }] : { totalSize: 0, done: true, records: [] }); // the real object answers these wrongly
      reads.assignments++;
      opts.beforeRead?.(reads.assignments, "assignments");
      const token = String(++seq);
      pages.set(token, pick(assignments));
      return serve(pages.get(token), 0, token, opts.pageSize || 0);
    }
    return json(400, [{ message: `sObject type '${from}' is not supported`, errorCode: "INVALID_TYPE" }]);
  }

  async function fetchImpl(url, init = {}) {
    const u = new URL(url), p = u.pathname.replace(/^\/services\/data\/v\d+\.\d/, "");
    const read = init.body === undefined; // a read has no body; a save is the one composite request
    log.push({ read, path: u.pathname, q: u.searchParams.get("q"), body: init.body, headers: init.headers });
    if (read) {
      const next = /^\/query\/01g(\d+)-(\d+)$/.exec(p);
      if (next) return serve(pages.get(next[1]), Number(next[2]), next[1], opts.pageSize || 0);
      if (p === "/sobjects/UserEmailCalendarSync/describe/") return json(200, eacDescribe(opts.mayCreate !== false));
      if (p === "/query/" || p === "/query") return query(u.searchParams.get("q"));
      if (p === "/chatter/users/me") return json(200, { id: state.me, username: "admin@example.test" });
      return json(404, [{ message: "no such path", errorCode: "NOT_FOUND" }]);
    }
    if (p !== "/composite/sobjects") return json(405, [{ message: "method not allowed here", errorCode: "METHOD_NOT_ALLOWED" }]);
    const n = ++state.sends, step = state.script.shift() ?? "ok";
    opts.whenSent?.(n);
    if (step?.http) return json(step.http, step.body ?? [{ message: "refused", errorCode: "ERROR" }]);
    const body = JSON.parse(init.body);
    let lost = step === "lose" || step === "lose-unsaved";
    const results = body.records.map((r) => {
      const user = users.find((x) => key15(x.Id) === key15(r.AssignedId));
      const how = step === "lose-unsaved" ? "lose-unsaved" : opts.onCreate?.(user, r) || "ok";
      if (how === "refuse") return { id: null, success: false, errors: [{ statusCode: "FIELD_CUSTOM_VALIDATION_EXCEPTION", message: "Made-up refusal: this person cannot be added to a configuration.", fields: ["AssignedId"] }] };
      if (how === "lose-unsaved") { lost = true; return { id: null, success: false, errors: [] }; }
      if (how !== "silent") assignments.push({ Id: PLACEHOLDER_ID, AssignedId: r.AssignedId, ConfigurationId: r.ConfigurationId });
      if (how === "lose") lost = true;
      return { id: PLACEHOLDER_ID, success: true, errors: [] };
    });
    if (lost) throw new TypeError("the answer was lost (made up)");
    return json(200, step?.results ?? results);
  }

  const api = new SfApi({ apiHost: "demo.my.salesforce.com", sessionId: "demo-session", fetchImpl, base: "https://demo.my.salesforce.com" });
  return {
    api, users, assignments, log, reads, state,
    sends: () => log.filter((l) => !l.read),
    /** The assignments as the page's reader returns them (every one has the placeholder Id). */
    assignmentRows: () => assignments.map((a) => ({ ...a })),
  };
}

// ---------- the demo: made-up people for every result ----------
const CONFIG_SALES = "063DEMO00000001AAA", CONFIG_EXEC = "063DEMO00000002AAA";
const user = (n, Name, Username, IsActive = true) => ({ Id: `005DEMO00000${String(100 + n).padStart(3, "0")}AAA`, Name, Username, Email: Username, IsActive });
/** People that exist only in the demo. Their names decide what the made-up org does with them (see DEMO_HINTS). */
export const DEMO_EXTRA_USERS = [
  user(1, "Pia Placeholder", "pia.placeholder@example.com"), user(2, "Sam Silent", "sam.silent@example.com"), user(3, "Rex Refused", "rex.refused@example.com"),
  user(4, "Lou Lost", "lou.lost@example.com"), user(5, "Cal Changed", "cal.changed@example.com"), user(6, "Ivy Inactive", "ivy.inactive@example.com", false),
  user(7, "Alma Already", "alma.already@example.com"), user(8, "Oscar Other", "oscar.other@example.com"), user(9, "Una Unmoved", "una.unmoved@example.com"),
];
/** Made-up people who are active but have no Einstein Activity Capture access: the page leaves them out of the Add list unless the person ticks the box. */
export const DEMO_NO_ACCESS_USERS = [
  user(21, "Nora Noaccess", "nora.noaccess@example.com"), user(22, "Nils Nopermission", "nils.nopermission@example.com"), user(23, "Neta Nothing", "neta.nothing@example.com"),
];
const DEMO_EXTRA_ASSIGNMENTS = [{ AssignedId: DEMO_EXTRA_USERS[6].Id, ConfigurationId: CONFIG_SALES }, { AssignedId: DEMO_EXTRA_USERS[7].Id, ConfigurationId: CONFIG_EXEC }];
export const DEMO_HINTS = [
  "To try \"Add these people from here\" with the made-up org: turn on changes with &changes=1 on the address, paste the usernames below, choose Add and the configuration \"Sales Team Standard\", and press Preview.",
  "pia.placeholder@example.com: Salesforce accepts it and answers with the placeholder Id 000000000000000AAA; she then shows up in the configuration (added).",
  "sam.silent@example.com: Salesforce accepts it, but she does not show up in the configuration afterwards.",
  "rex.refused@example.com: Salesforce refuses with a message.",
  "lou.lost@example.com: if he is in the run, the answer to the whole save is lost (he was not saved, the others were), so nobody's result is known from the answer.",
  "cal.changed@example.com: someone else puts him into another configuration between the preview and the save, so he is not sent.",
  "ivy.inactive@example.com, alma.already@example.com and oscar.other@example.com: not added (inactive; already in the configuration; in another configuration). una.unmoved@example.com: an ordinary success.",
  "nora.noaccess@example.com, nils.nopermission@example.com and neta.nothing@example.com: no Einstein Activity Capture access. Pasted together with the others, they are left out of the Add list with the reason; the box \"Add these people anyway\" brings them in, and the results then mark them.",
  "This is only a made-up org. What a real org answers has never been seen.",
];

/** The demo org: the sample's users and assignments plus the made-up people above. `raw` is the page's sample (eac_all_demo.json). */
export function createDemoEacOrg(raw) {
  const named = (u) => u?.Name;
  let calReads = 0, calMoved = false, sawCal = false;
  const users = [...(raw.users || []), ...DEMO_EXTRA_USERS, ...DEMO_NO_ACCESS_USERS];
  const org = createEacOrg({
    users, assignments: [...(raw.assignments || []), ...DEMO_EXTRA_ASSIGNMENTS],
    onCreate: (u) => ({ "Sam Silent": "silent", "Rex Refused": "refuse", "Lou Lost": "lose-unsaved" })[named(u)] || "ok",
    beforeRead: (n, what, ids) => { // Cal Changed: the first run that includes him reads him twice (preview, then right before sending); on the second read someone has put him elsewhere
      const cal = DEMO_EXTRA_USERS[4].Id;
      if (what === "users") { sawCal = ids.some((id) => key15(id) === key15(cal)); return; }
      if (!sawCal) return;
      sawCal = false;
      if (++calReads >= 2 && !calMoved) { calMoved = true; org.assignments.push({ Id: PLACEHOLDER_ID, AssignedId: cal, ConfigurationId: CONFIG_EXEC }); }
    },
  });
  return org;
}

/** What the page's lists read from the demo org: the sample with the made-up people and the org's assignments as they are now. */
export function demoRawFrom(raw, org) {
  return { ...raw, users: org.users, assignments: org.assignmentRows(), accessUserIds: [...new Set([...(raw.accessUserIds || []), ...DEMO_EXTRA_USERS.map((u) => u.Id)])] };
}
