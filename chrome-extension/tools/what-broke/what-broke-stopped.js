// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke: what the Background jobs and the Data loads sections say in the same words about something that was STOPPED
// before it finished (an aborted Apex job, an aborted Bulk API load). Often on purpose, so it is never counted as failed, but
// it is never hidden: it has its own entry in the list (so on the page, in the copied summary and in the CSV), and the section's
// headline says it once, in one short sentence. A section reports how many there were as `stopped` in its result.
import { countOf } from "./what-broke-logic.js";

/** The "State" of a stopped entry, on the page, in the copy and in the CSV. */
export const STOPPED_STATE = "Stopped before it finished, often on purpose (not counted as failed)";

/** The one sentence a section's headline carries: "1 load was stopped before it finished, not counted as failed."
 * `noun` is [one, many] with the verb: ["load was", "loads were"], ["Apex job was", "Apex jobs were"]. */
export function stoppedSentence(n, noun) {
  return `${countOf(n, noun)} stopped before ${n === 1 ? "it" : "they"} finished, not counted as failed.`;
}
