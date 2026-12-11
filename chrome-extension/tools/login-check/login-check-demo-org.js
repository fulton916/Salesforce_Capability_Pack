// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Why can't this user log in?": a made-up org in memory for the demo (?demo=1&changes=1) and the offline tests. It answers the few requests that
// the unfreeze / unlock buttons make (describe UserLogin, a few queries, the one composite save), so the real code of shared/org-write.js and the
// shared panel run on it. It talks to no network. Every value is invented. Special users of the demo (matched by their made-up names):
//   "Rex Refused"        Salesforce refuses the save.
//   "Cal Changed"        someone else unfreezes the user after the preview, so the save finds the state changed.
//   "Lou Lost"           Salesforce's answer to the save is lost, and the user is no longer frozen when read afterwards (nobody can say who did it).
//   "Nina Notallowed"    the signed-in admin's permissions do not allow this change (the field is not editable for them).
import { SfApi } from "../../shared/sfconn.js";

const ME = "005000000000900AAA";
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) });
const F = (name, label, type, extra = {}) => ({ name, label, type, updateable: false, createable: false, nillable: true, nameField: false, queryable: true, length: 0, ...extra });
const stamp = (n) => new Date(Date.UTC(2026, 11, 1, 10, 0, 0) + n * 1000).toISOString().replace("Z", "+0000");

export const demoDescribe = (mayEdit = true) => ({
  name: "UserLogin", label: "User Login", keyPrefix: "0Yw", custom: false, customSetting: false, layoutable: false, queryable: true, updateable: mayEdit, createable: false,
  fields: [
    F("Id", "User Login ID", "id", { nillable: false }), F("UserId", "User ID", "reference", { nillable: false }),
    F("IsFrozen", "Frozen", "boolean", { updateable: mayEdit, nillable: false }), F("IsPasswordLocked", "Password locked", "boolean", { updateable: mayEdit, nillable: false }),
    F("LastModifiedDate", "Last Modified Date", "datetime"), F("LastModifiedById", "Last Modified By ID", "reference"), F("SystemModstamp", "System Modstamp", "datetime"),
  ],
});

/** `facts`: the demo's facts by user id (from demoModel). Returns { api, viewing(userId), reread(userId), records }. */
export function createDemoOrg(facts) {
  const logins = new Map(), users = new Map();
  let clock = 1;
  for (const f of Object.values(facts)) {
    users.set(f.user.id, f.user);
    if (f.userLogin?.state === "read" && f.userLogin.id) logins.set(f.userLogin.id, { Id: f.userLogin.id, UserId: f.user.id, IsFrozen: f.userLogin.isFrozen, IsPasswordLocked: f.userLogin.isPasswordLocked, stamp: stamp(0), reads: 0 });
  }
  const nameOf = (rec) => users.get(rec.UserId)?.name;
  let viewingUser = null;
  const mayEdit = () => nameOf({ UserId: viewingUser }) !== "Nina Notallowed";

  function query(soql) {
    const m = /^SELECT (.+?) FROM (\w+)(?: WHERE (.*))?$/.exec(soql);
    if (!m) return json(400, [{ message: "bad query", errorCode: "MALFORMED_QUERY" }]);
    const [, sel, from, where = ""] = m;
    const fields = sel.split(",").map((s) => s.trim()), ids = [...where.matchAll(/'([^']*)'/g)].map((x) => x[1]);
    let rows;
    if (from === "Organization") rows = [{ Id: "00D000000000001AAA", Name: "Demo org (made up)", IsSandbox: false, OrganizationType: "Enterprise Edition", TrialExpirationDate: null }];
    else if (from === "UserRecordAccess") rows = ids.slice(1).map((id) => ({ RecordId: id, HasEditAccess: true }));
    else if (from === "User") rows = ids.map((id) => users.get(id)).filter(Boolean).map((u) => ({ Id: u.id, Name: u.name, Username: u.username, IsActive: u.isActive }));
    else if (from === "UserLogin") {
      const peek = fields.includes("LastModifiedBy.Name"); // the sentence over the Unfreeze button: it is not a read of the state
      rows = ids.map((id) => logins.get(id)).filter(Boolean).map((rec) => {
        if (peek) return { Id: rec.Id, LastModifiedDate: rec.stamp, "LastModifiedBy.Name": "Pat Example (made up)" };
        rec.reads++;
        if (nameOf(rec) === "Cal Changed" && rec.reads >= 2 && rec.IsFrozen) { rec.IsFrozen = false; rec.stamp = stamp(++clock); } // someone else unfreezes between the preview and the save
        const out = { Id: rec.Id, UserId: rec.UserId, IsFrozen: rec.IsFrozen, IsPasswordLocked: rec.IsPasswordLocked, LastModifiedDate: rec.stamp, SystemModstamp: rec.stamp };
        if (nameOf(rec) === "Lou Lost" && rec.lostSend && rec.IsFrozen) { rec.IsFrozen = false; rec.stamp = stamp(++clock); } // seen frozen once after the lost answer, unfrozen by someone else after that
        return out;
      });
    } else return json(400, [{ message: `sObject type '${from}' is not supported`, errorCode: "INVALID_TYPE" }]);
    rows = rows.map((r) => {
      const o = {};
      for (const f of fields) { const [a, b] = f.split("."); if (b) (o[a] ||= {})[b] = r[f] ?? null; else o[f] = r[f] ?? null; }
      return o;
    });
    return json(200, { totalSize: rows.length, done: true, records: rows });
  }

  async function fetchImpl(url, init = {}) {
    const u = new URL(url), p = u.pathname.replace(/^\/services\/data\/v\d+\.\d/, "");
    if (init.body === undefined) { // a read: it has no body
      if (p === "/sobjects/UserLogin/describe/") return json(200, demoDescribe(mayEdit()));
      if (p === "/query/" || p === "/query") return query(u.searchParams.get("q"));
      if (p === "/chatter/users/me") return json(200, { id: ME, username: "admin@example.test" });
      return json(404, [{ message: "no such path", errorCode: "NOT_FOUND" }]);
    }
    if (p !== "/composite/sobjects") return json(405, [{ message: "method not allowed here", errorCode: "METHOD_NOT_ALLOWED" }]);
    const body = JSON.parse(init.body);
    return json(200, body.records.map(({ attributes, id, ...values }) => {
      const rec = logins.get(id);
      if (!rec) return { id, success: false, errors: [{ statusCode: "ENTITY_IS_DELETED", message: "entity is deleted", fields: [] }] };
      if (nameOf(rec) === "Lou Lost") { rec.lostSend = true; throw new TypeError("the answer was lost (made up)"); } // nothing was saved; the answer never arrives
      if (nameOf(rec) === "Rex Refused") return { id, success: false, errors: [{ statusCode: "INSUFFICIENT_ACCESS_OR_READONLY", message: "insufficient access rights on object id", fields: [] }] };
      Object.assign(rec, values, { stamp: stamp(++clock) });
      return { id, success: true, errors: [] };
    }));
  }

  const api = new SfApi({ apiHost: "demo.my.salesforce.com", sessionId: "demo-session", fetchImpl, base: "https://demo.my.salesforce.com" });
  return {
    api, records: logins,
    /** The user the page shows now (the demo's describe answers for this user's permissions). */
    viewing(userId) { viewingUser = userId; },
    /** The facts of this user as they are now (the lock state from this made-up org). */
    reread(userId) {
      const f = structuredClone(facts[userId]);
      const rec = [...logins.values()].find((r) => r.UserId === userId);
      if (rec && f.userLogin.state === "read") { f.userLogin.isFrozen = rec.IsFrozen; f.userLogin.isPasswordLocked = rec.IsPasswordLocked; }
      return f;
    },
  };
}
