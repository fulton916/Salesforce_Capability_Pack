// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Record Finder: the org reads. GET only, through SfApi: the list of objects, one object's fields, and the search
// itself, page by page. Every read first asks the org for its newest API version, because an older one silently leaves
// out objects and rows that only newer versions know.

import { useNewestVersion } from "../../shared/sfconn.js";
import { objectInfo, orderObjects, pathFor } from "./record-finder-logic.js";

/** Every object that can be queried: [{name, label}], the usual ones first. */
export async function readObjects(api) {
  await useNewestVersion(api);
  const body = await api.describeGlobal();
  if (!Array.isArray(body?.sobjects)) throw new Error("The answer had no list of objects.");
  return orderObjects(body.sobjects
    .filter((o) => o && typeof o.name === "string" && o.queryable !== false)
    .map((o) => ({ name: o.name, label: o.label || o.name })));
}

/** What one object offers (see objectInfo). */
export async function readObjectInfo(api, object) {
  await useNewestVersion(api);
  const describe = await api.describe(object);
  if (!Array.isArray(describe?.fields)) throw new Error("The answer had no list of fields.");
  return objectInfo(describe);
}

/**
 * Run a planned search into `collector`, following every page until there are more matches than are shown or nothing is
 * left. Returns {status, error?}: "complete", "stopped" (`control.stop` was set; nothing more is asked or kept) or
 * "failed". An answer that is cut short is a failure, never the end. It never throws for a failed read.
 */
export async function runSearch(api, plan, collector, { control = {}, onPage } = {}) {
  await useNewestVersion(api);
  for (let i = 0; i < plan.queries.length; i++) {
    const { soql, loose } = plan.queries[i];
    let url = pathFor(api.apiVersion, soql);
    let checked = 0;
    while (url) {
      if (control.stop) return { status: "stopped" };
      let page;
      try {
        page = await api.get(url);
      } catch (error) {
        return control.stop ? { status: "stopped" } : { status: "failed", error };
      }
      if (control.stop) return { status: "stopped" };
      if (!Array.isArray(page?.records)) return { status: "failed", error: new Error("The answer had no records list.") };
      collector.add(page.records, loose);
      checked += page.records.length;
      if (collector.full) return { status: "complete" };
      url = page.done === false ? page.nextRecordsUrl || null : null;
      if (!url && (page.done === false || checked < page.totalSize)) {
        return { status: "failed", error: new Error(`The answer was cut short: ${checked} of ${page.totalSize} rows.`) };
      }
      if (url || i + 1 < plan.queries.length) onPage?.({ part: i + 1, parts: plan.queries.length, checked, total: page.totalSize });
    }
  }
  return { status: "complete" };
}
