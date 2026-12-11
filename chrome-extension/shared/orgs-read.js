// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Find the other orgs a page can read live, for pages that compare two orgs ("User access summary and comparison",
// "Did everything reach production?"). Read-only: it asks each org for its name (one SELECT) and nothing else.
// The sessions live in memory for the page session only; nothing is saved and no session is ever shown.

import { SfApi, findSession } from "./sfconn.js";
import { readOrg } from "./sfread.js";
import { groupTabsByOrg, sameOrg, NO_SECOND_DEV_ORG_TEXT, SAME_DEV_ORG_TEXT } from "./orgs-logic.js";

/**
 * The orgs (other than the open one) that can be compared with, as choices {id, name, host, isSandbox, api?, ...demo fields}.
 * Returns {choices, skipped, message}: `skipped` is [{host, reason, unreadable?}] for the folded Technical details and
 * `message` is a plain sentence for the dev server cases.
 * - `demoOrgs`: made-up orgs of a demo page ({id, name, host, isSandbox, ...}); they are returned as they are.
 * - `dev`: the dev server holds the second login under /sf2/ (`--second-org`).
 * - otherwise `tabs` is the browser's tab list (the page calls `chrome.tabs.query({})`), or null when it is not available.
 */
export async function findOtherOrgs({ ownOrgId = null, demoOrgs = null, dev = false, tabs = null } = {}) {
  const skipped = [];
  const choices = [];
  let message = "";
  if (demoOrgs) {
    for (const o of demoOrgs) choices.push({ ...o });
  } else if (dev) {
    try {
      const res = await fetch(`${location.origin}/sf2/services/data/`);
      if (!res.ok) { message = NO_SECOND_DEV_ORG_TEXT; skipped.push({ host: "/sf2/", reason: `HTTP ${res.status}` }); } else {
        const api = new SfApi({ apiHost: location.host, sessionId: "dev", base: `${location.origin}/sf2` });
        const org = await readOrg(api, "second dev server org");
        choices.push({ id: org.id, name: org.name, host: "second dev server org", isSandbox: org.isSandbox, edition: org.edition, trial: org.trial, api });
      }
    } catch (e) {
      message = NO_SECOND_DEV_ORG_TEXT;
      skipped.push({ host: "/sf2/", reason: e?.message || String(e) });
    }
  } else if (tabs && typeof chrome !== "undefined" && chrome.cookies) {
    const g = await groupTabsByOrg(tabs, (h) => findSession(h, chrome.cookies), { skipOrgId: ownOrgId });
    skipped.push(...g.skipped);
    await Promise.all(g.orgs.map(async (o) => {
      try {
        const api = new SfApi(o.session);
        const org = await readOrg(api, o.apiHost);
        choices.push({ id: org.id || o.orgId, name: org.name, host: o.apiHost, isSandbox: org.isSandbox, edition: org.edition, trial: org.trial, api });
      } catch (e) {
        // The session was found but the org could not be read (for example it expired): the page names this org.
        skipped.push({ host: o.apiHost, reason: e?.message || String(e), unreadable: true });
      }
    }));
    choices.sort((x, y) => String(x.host).localeCompare(String(y.host)));
  } else {
    skipped.push({ host: "(this page)", reason: "The browser's tab list is not available here." });
  }
  // Never offer the org that is already open (by Id).
  const own = choices.filter((c) => sameOrg(c.id, ownOrgId));
  if (own.length && own.length === choices.length && dev) message = SAME_DEV_ORG_TEXT;
  return { choices: choices.filter((c) => !sameOrg(c.id, ownOrgId)), skipped, message };
}
