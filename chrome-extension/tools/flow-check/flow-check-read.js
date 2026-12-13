// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads what "Check a flow for common problems" needs. Read-only: every call is a GET (a SOQL query or the
// version list) through SfApi. Nothing is written to the org and nothing is stored; the flow contents live in a
// Map owned by one run, in memory.

import { useNewestVersion } from "../../shared/sfconn.js";
import { readFlowList, versionsToRead, readFlowVersion, readVersions, whyUnreadable } from "../../shared/flows-read.js";

export { readFlowList, whyUnreadable };

/** The newest API version the org offers: {newest: number | null, listFailed}. `newest` is null when the list could not be read
 *  (the check on old versions then says so; it never says "fine"). */
export async function readNewestVersion(api) {
  await useNewestVersion(api);
  if (api.versionListFailed) return { newest: null, listFailed: true };
  const n = Number(api.apiVersion);
  return Number.isFinite(n) && n > 0 ? { newest: n, listFailed: false } : { newest: null, listFailed: true };
}

/** The jobs for a run: one version of each flow. `scope` is {kind: "all"} (every active flow) or {kind: "one", def}.
 *  For one flow: its active version, or its latest version when it is not active. An active flow with no usable
 *  active version is still a job (versionId null), so it is listed as "could not be checked", never dropped. */
export function jobsFor(defs, scope) {
  if (scope?.kind === "one") {
    const all = versionsToRead([scope.def], { includeInactive: true });
    const pick = all.find((j) => j.versionKind === "active") || all.find((j) => j.versionKind === "latest");
    if (pick) return [pick];
    return [{ def: scope.def, versionId: null, versionKind: scope.def.isActive ? "active" : "latest", missing: true }];
  }
  const active = defs.filter((d) => d.isActive);
  const have = new Map(versionsToRead(active).map((j) => [j.def, j]));
  return active.map((d) => have.get(d) || { def: d, versionId: null, versionKind: "active", missing: true });
}

/** Read the contents of the jobs, 5 at a time. `control.cancel = true` stops starting new reads (the ones in flight finish);
 *  a flow that was not started is returned with status "stopped". A 401 stops the run and is thrown after the rest settles.
 *  Returns {entries: [{def, versionId, versionKind, status: "read" | "unreadable" | "stopped", meta?, plain?, raw?}], cancelled}. */
export async function readFlowContents(api, jobs, { control = { cancel: false }, onProgress } = {}) {
  const cache = new Map();
  let authError = null;
  const read = async (id) => {
    if (control.cancel) return { stopped: true };
    try {
      return await readFlowVersion(api, id);
    } catch (e) {
      if (e?.status === 401) { authError = e; control.cancel = true; }
      throw e;
    }
  };
  await readVersions(read, jobs, cache, { onProgress });
  if (authError) throw authError;
  const entries = jobs.map((job) => {
    const got = job.versionId ? cache.get(job.versionId) : null;
    if (got?.stopped) return { def: job.def, versionId: job.versionId, versionKind: job.versionKind, status: "stopped" };
    if (job.missing) {
      return { def: job.def, versionId: null, versionKind: job.versionKind, status: "unreadable", plain: "Salesforce did not say which version of this flow to read.", raw: "" };
    }
    const why = whyUnreadable(job, got);
    if (why) return { def: job.def, versionId: job.versionId, versionKind: job.versionKind, status: "unreadable", plain: why.plain, raw: why.raw };
    return { def: job.def, versionId: job.versionId, versionKind: job.versionKind, status: "read", meta: got.metadata };
  });
  return { entries, cancelled: !!control.cancel };
}

/** A plain message and the raw text for "Technical details". */
export function plainProblem(e, what) {
  const raw = String(e?.detail || e?.message || e || "");
  if (e?.status === 401) return { message: "Your Salesforce session has expired. Reload the Salesforce tab, then try again.", raw, auth: true };
  if (e?.status === 403) return { message: `You may not be allowed to read ${what}.`, raw };
  if (e && e.name === "TypeError") return { message: `${what[0].toUpperCase()}${what.slice(1)} could not be read: Salesforce could not be reached. Check your connection and the Salesforce tab, then try again.`, raw };
  return { message: `${what[0].toUpperCase()}${what.slice(1)} could not be read.`, raw };
}
