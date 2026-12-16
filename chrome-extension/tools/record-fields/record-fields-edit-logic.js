// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "All fields of this record", changing a value (only with "Allow changes to Salesforce" on): the page wording and the save follow-up that only
// this page uses. The rules for a field are in shared/field-edit-logic.js. Nothing here sends anything.
import { sameValue } from "../../shared/org-write.js";

export const EDIT_OFF_NOTE = "Editing can be turned on in the extension's Settings (\"Allow changes to Salesforce\").";
export const SWITCHED_OFF_NOTE = "Changes to Salesforce were turned off in Settings, so editing was closed and the changes that were not saved were dropped. No save was running at that moment.";
export const SWITCHED_OFF_SAVING_NOTE = "Changes to Salesforce were turned off in Settings. A save that was already under way may still finish: its result is shown here when it ends. No more editing is possible.";
export const NOT_SENT_OFF_NOTE = "Changes to Salesforce were turned off in Settings just as you pressed Save, so nothing was sent. The changes that were not saved were dropped.";
export const OFF_AFTER_SAVE_NOTE = "Changes to Salesforce were turned off in Settings meanwhile, so there is no more editing and the changes that were not saved were dropped.";
export const SAVED_READING_NOTE = "Your change WAS saved. The record is being read again.";
export const REREAD_NOTE = "The record was read again while the preview was being made, so the preview was dropped. Review your changes again.";
/** Every sentence the page writes only because the switch went off (a later switch-on clears these and nothing else). */
export const OFF_NOTES = [SWITCHED_OFF_NOTE, SWITCHED_OFF_SAVING_NOTE, NOT_SENT_OFF_NOTE];
/** The status after the switch went off with no save running. `status`: what is shown now; `lastSave`: the first sentence of the last save's result.
 *  The result of a save (also a refused or unknown one) stays, with the switched-off sentence after it; anything else is replaced by that sentence. "Your changes are kept below" is dropped from it: they are not kept any more. */
export const statusAfterSwitchOff = (status, lastSave) => (lastSave && status.includes(lastSave) ? [...status.filter((t) => !OFF_NOTES.includes(t) && t !== OFF_AFTER_SAVE_NOTE).map((t) => t.replace(/ ?Your changes are kept below(?:: correct them and review again)?\./, "")), SWITCHED_OFF_NOTE] : [SWITCHED_OFF_NOTE]);
/** The labels of fields that were changed too, each with its API name in brackets when another field has the same label. */
export const labelsWithNames = (names, fields) => names.map((n) => { const f = fields.find((x) => x.name === n), l = f?.label || n; return f && fields.filter((x) => (x.label || x.name) === l).length > 1 ? `${l} (${n})` : l; });
export const ALTERED_NOTE = "Your changes were altered, so review them again.";
export const SAVED_NOT_READ_NOTE = "Your change WAS saved. The record could not be read again, so the values below are from before the save and may be out of date. Reload the Salesforce tab if you have been away a while, then press Refresh to see what Salesforce has now.";
/** Of the pending changes taken when the review began (`snapshot`: [{name, ...}]), the ones the plan really held. A save is judged by this, never by what is pending later. */
export function sentFromPlan(snapshot, plan) {
  const names = new Set((plan?.rows?.[0]?.fields || []).map((f) => f.field));
  return snapshot.filter((p) => names.has(p.name));
}
const AUTOMATION_SKIP = /^(LastModifiedById|LastModifiedDate|SystemModstamp|LastViewedDate|LastReferencedDate|LastActivityDate)$/;

/** A pending change as one line: "Phone: 555 -> 777". */
export const pendingLine = (p, oldText) => `${p.label}: ${oldText} → ${p.display}${p.stored ? ` (${p.stored})` : ""}`;

// ---------- before and after a save ----------
const differs = (type, a, b) => (typeof a === "object" && a !== null) || (typeof b === "object" && b !== null) ? JSON.stringify(a) !== JSON.stringify(b) : !sameValue(type, a, b);
/** After a save and a new read. `sent`: [{name, type, value}]. Returns {typed: Map(name -> "same" | "different"), automation: [field names]}
 *  (automation: other fields that are not what they were before the save, apart from the stamps). */
export function afterSave(sent, before, after, fields) {
  const typed = new Map(sent.map((s) => [s.name, sameValue(s.type, after[s.name], Array.isArray(s.value) ? s.value.join(";") : s.value) ? "same" : "different"]));
  const automation = fields.filter((f) => !typed.has(f.name) && !AUTOMATION_SKIP.test(f.name) && f.name in before && f.name in after && differs(f.type, before[f.name], after[f.name])).map((f) => f.name);
  return { typed, automation };
}
