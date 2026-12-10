// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke since yesterday?: the connection, made again for every reading. A page left open for a day outlives the
// login, so each Refresh finds the session again (and builds a new SfApi: a failed version list or a lost login of an
// earlier reading is not remembered). The session id is used for the one SfApi only: never stored, never shown.
// Everything the page needs is passed in, so the tests can fake it.

/** Said when the browser is now logged in to another org than the one this page was opened for. */
export function otherOrgText(host) {
  return `The Salesforce tab${host ? ` for ${host}` : ""} is now logged in to a different org than the one this page was reading, so nothing was read and nothing is mixed. Log back in to the first org in this browser, then press Refresh, or open this tool again from the other org.`;
}

/** What is said when the session cannot be found at all (the login is gone). */
export function noSessionText(host) {
  return `No Salesforce session found${host ? ` for ${host}` : ""}. Log in to the org in this browser, then press Refresh.`;
}

export const CONNECT_FAILED_TEXT = "Could not connect to the org. Reload the Salesforce tab, then press Refresh.";

/**
 * `next()` gives {api} for a reading, or {problem: {message, raw}} when the page cannot read now. It never throws.
 * The first session found fixes the org (the part of the session id before "!", `orgId`); a later one for another org is refused.
 * `dev`: the local dev server stands in for the org (no cookies). `makeApi(session)` builds the SfApi.
 */
export function createConnector({ dev = false, host = "", cookies = null, findSession, makeApi, devSession = null }) {
  let orgId = null;
  return {
    get orgId() { return orgId; },
    async next() {
      let session;
      try {
        if (dev) session = devSession;
        else if (host && cookies) session = await findSession(host, cookies);
        else return { problem: { message: "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab.", raw: "" } };
      } catch (e) {
        const raw = e?.message || String(e);
        return { problem: { message: /No Salesforce session found/i.test(raw) ? noSessionText(host) : CONNECT_FAILED_TEXT, raw } };
      }
      if (session?.orgId) {
        if (orgId && session.orgId !== orgId) return { problem: { message: otherOrgText(host), raw: "" } };
        orgId = session.orgId;
      }
      return { api: makeApi(session) };
    },
  };
}
