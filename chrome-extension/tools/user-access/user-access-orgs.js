// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Which other orgs can the page compare with? The general two-org code (grouping open tabs by org, the same-org
// check, choice labels, the org list messages, side names) lives in shared/orgs-logic.js and is re-exported here, so
// the page and its tests keep their imports. What stays here is wording about persons and custom settings.

import { orgSideNames } from "../../shared/orgs-logic.js";

export {
  NO_OTHER_ORG_TEXT, SAME_ORG_TEXT, NO_SECOND_DEV_ORG_TEXT, SAME_DEV_ORG_TEXT, id15, sameOrg, hostOfTab, groupTabsByOrg,
  choiceLabel, unreadableOrgText, orgListMessage, orgSideNames,
} from "../../shared/orgs-logic.js";

export const CROSS_ORG_NOTE = "Items are matched by API name, not Id. If the same item has a different name (label) in each org, it is flagged as named differently. A custom setting only shows when its value differs from that org's own default.";

/** The two picker labels in cross-org mode; same-named orgs are told apart exactly as in the results. */
export function crossPickerLabels(orgA, chosen) {
  if (!chosen) return { a: `Person in ${orgA?.name || "this org"}`, b: "The same person in the other org" };
  const n = orgSideNames(orgA || { name: "this org" }, chosen);
  return { a: `Person in ${n.a}`, b: `The same person in ${n.b}` };
}

/** Reason "Show access" waits when comparing across orgs and the person in the other org is not picked yet. */
export function otherPersonReason(orgA, chosen) {
  const n = orgSideNames(orgA || { name: "this org" }, chosen);
  return `Choose the person in ${n.b} from the list.`;
}
