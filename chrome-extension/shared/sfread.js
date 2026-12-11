// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads shared by several tools. Read-only: one SOQL query.

/** The org's name, edition and sandbox flag, as shown in each page's header. `trial` is true when the org has a trial end date
 *  (a trial or scratch org); a page that must tell a real production org from the others needs `edition` and `trial` with `isSandbox`.
 *  If the org does not answer for the trial date, the shorter query is asked and `trial` is null (not known). */
export async function readOrg(api, apiHost) {
  let o;
  let trial = null;
  try {
    ({ records: [o = {}] } = await api.query("SELECT Id, Name, IsSandbox, InstanceName, OrganizationType, TrialExpirationDate FROM Organization"));
    trial = !!o.TrialExpirationDate;
  } catch {
    ({ records: [o = {}] } = await api.query("SELECT Id, Name, IsSandbox, InstanceName, OrganizationType FROM Organization"));
  }
  return { id: o.Id, name: o.Name, isSandbox: o.IsSandbox === true, instance: o.InstanceName, edition: o.OrganizationType, trial, host: apiHost };
}
