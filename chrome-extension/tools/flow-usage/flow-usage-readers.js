// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The slot a place reader plugs into. "Where is it used?" lists every place a field can be used (PLACES in
// flow-usage-coverage.js). Until a place has a reader, a standard field shows it as "Not checked: not built yet", and so does a
// custom field when Salesforce's dependency list does not cover the place.
//
// To add a place (for example validation rules), write a reader in its OWN new file, import it here and add it to READERS
// with one line. Nothing in the page (flow-usage.js) or in flow-usage-coverage.js changes.
//
// A reader is a plain object:
//
//   {
//     place: "validationRules",                 // an id from PLACES in flow-usage-coverage.js
//     applies(target) { return true; },         // false = this reader is skipped. target: {kind: "field", object, field, objectLabel, fieldLabel}
//                                               // or {kind: "text", text}. Use appliesToStandardField, or appliesToField (standard and custom)
//                                               // for a place the dependency list does not cover, or covers only in part, for custom fields
//     async read(api, target, { describe, progress, demo, stopped }) { ... },
//   }
//
//   api       the page's SfApi (GET and SOQL only: query, describe, describeGlobal). In demo mode it is null.
//   describe  describe(objectApiName) -> the object's describe (cached by the page), or null
//   progress  progress("Reading validation rules: 3 of 12") shows a line while it works
//   demo      demo data from samples/flow_usage.json "readers" (only in ?demo=1; null in an org). Return it as the result.
//   stopped   stopped() is true once the person pressed Stop (or a newer search replaced this one). A long reader checks it
//             between requests and returns "checked" with what it read, `read`/`of`, and the rest in `unread` with reason "stopped".
//             A reader not yet started when Stop is pressed is not run: its result is {state: "notChecked", reason: "stopped"}.
//
// read() returns one of:
//
//   {state: "checked",
//    found:  [{id?, name, objectLabel?, kind?, how: "uses" | "mentions" | "may" | "contains", why?}],
//                                              // "uses" = a sure use, "mentions" = the name appears in text, "may" = it might, "contains" = the text of a text search is in it
//                                              // id = the component's Salesforce Id (the same one the dependency list gives). Only used to join the two
//                                              // lists; it is never shown on the page, in the ticket text or in the CSV. A reader for custom fields gives it when it has one
//    read:   X,                                // how many were read ...
//    of:     Y,                                // ... of how many there are (omit both when everything was read and the count is not interesting)
//    unread: [{name, reason}],                 // the ones that could not be read, reason as below
//    notes:  ["plain words"]}                  // optional: lines shown under the place (for example why a find is only "mentions")
//
//   {state: "notChecked", reason: "notBuilt" | "noPermission" | "failed" | "tooMany" | "needsNewRead" | "hidden" | "stopped" | "notDescribable" | "objectNotAvailable", detail?: "plain words", raw?: "technical text"}
//
// found: [] with nothing unread means "Checked: none found". Any unread item (or read < of) makes the line "Checked X of Y".
// A reader never has to catch its own errors: runReaders turns a throw, a rejected promise or an unusable answer into
// notChecked / failed. A reader's answer overrides the "not built yet" default for its place; for a custom field it is
// merged with Salesforce's dependency list, each item once: by Id when both have one (the first 15 characters; the names can differ, a
// button is listed there by its label), else by kind + name.
//
// Org text (names, labels) is shown only through textContent by the page. A reader must stay read-only.

import { normalizeReaderResult } from "./flow-usage-coverage.js";
import { validationRulesReader, formulaFieldsReader } from "./flow-usage-formula-read.js";
import { lookupFiltersReader, workflowRulesReader } from "./flow-usage-rules-read.js";
import { pageLayoutsReader } from "./flow-usage-layouts-read.js";
import { lightningPagesReader, quickActionsReader } from "./flow-usage-pages-read.js";
import { buttonsReader } from "./flow-usage-buttons-read.js";
import { apexReader, apexTextReader, visualforceReader, lightningComponentsReader, emailTemplatesReader } from "./flow-usage-code-read.js";
import { routingRulesReader } from "./flow-usage-routing-read.js";
import { reportsReader } from "./flow-usage-reports-read.js";
import { listViewsReader } from "./flow-usage-listviews-read.js";

/** Every registered place reader. Today: validation rules, formula fields, lookup filters and workflow rules (#281); page layouts, Lightning pages and quick actions (#282); buttons and links (#367); Apex, Visualforce, Lightning components and email templates (#283); assignment, escalation and sharing rules (#286); reports and list views (#284, last: they are the slowest).
 *  All of them for a standard field. For a custom field: workflow rules, buttons and links, Apex, Lightning components, routing and sharing rules, and list views (#367). For a text search: Apex only. */
export const READERS = [validationRulesReader, formulaFieldsReader, lookupFiltersReader, workflowRulesReader, pageLayoutsReader, lightningPagesReader, quickActionsReader, buttonsReader, apexReader, apexTextReader, visualforceReader, lightningComponentsReader, emailTemplatesReader, routingRulesReader, reportsReader, listViewsReader];

/** Run every reader that applies to `target`, one after the other (so one failure never stops the rest).
 *  Returns [{place, result}] with each result in the normalised shape. Never throws. */
export async function runReaders(api, target, ctx = {}, readers = READERS) {
  const out = [];
  const stopped = () => { try { return !!ctx.stopped?.(); } catch { return false; } };
  for (const rd of readers) {
    let applies = false;
    try { applies = !!rd.applies(target); } catch { applies = false; }
    if (!applies) continue;
    if (stopped()) { out.push({ place: rd.place, result: normalizeReaderResult({ state: "notChecked", reason: "stopped" }) }); continue; }
    let raw;
    try {
      raw = await rd.read(api, target, { describe: ctx.describe, progress: ctx.progress || (() => {}), demo: ctx.demo ?? null, stopped });
    } catch (e) {
      raw = { state: "notChecked", reason: "failed", detail: "This place could not be read.", raw: String(e?.message || e) };
    }
    out.push({ place: rd.place, result: normalizeReaderResult(raw) });
  }
  // The readers' progress lines would stay on the page for good (the flow search has already cleared its own): clear it.
  try { (ctx.progress || (() => {}))(""); } catch { /* the page's callback must not break the result */ }
  return out;
}
