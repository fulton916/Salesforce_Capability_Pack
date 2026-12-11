// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Why can't this user log in?": the words and rules for the two buttons "Unfreeze this user" and "Unlock this user".
// Pure: no page, no network, no storage. The page part is login-check-change.js; the one code that can send a change is
// shared/org-write.js (the named actions "unfreezeUser" and "unlockUser"), which this file only names.

import { whenStamp } from "./login-check-logic.js";

export const FIXES = Object.freeze([
  Object.freeze({ key: "frozen", action: "unfreezeUser", field: "IsFrozen", verb: "unfreeze", button: "Unfreeze this user", done: "is no longer frozen", still: "is still frozen", already: "is already unfrozen" }),
  Object.freeze({ key: "locked", action: "unlockUser", field: "IsPasswordLocked", verb: "unlock", button: "Unlock this user", done: "is no longer locked out", still: "is still locked out", already: "is already unlocked" }),
]);

const LOGIN_ID = /^0Yw[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
export const SETTINGS_LINE = "To unfreeze or unlock a user from this page, turn on \"Allow changes to Salesforce\" in the extension's Settings.";
export const FOOTER_READ_ONLY = "Read-only: this page only reads from your org and never changes anything. Nothing about the user is saved.";
export const FOOTER_CHANGES = "This page reads from your org. Because \"Allow changes to Salesforce\" is on in Settings, it can also unfreeze or unlock the user you looked up, but only after a preview and your confirmation. It never changes anything else about the user. Nothing about the user is saved here.";
export const CHECKING_TEXT = "Checking whether you may do this…";
export const PREVIEW_TEXT = "Preparing the preview…";
export const READING_AGAIN_TEXT = "Reading the user again…";
export const READ_AGAIN_HINT = "Press \"Find out why\" to read it again.";
/** The line over the answer (headline and advice) while its facts are out of date: the user could not be read again after a change was tried. */
export const STALE_LINE = `Out of date: this answer was read before a change was tried on this user, and the user could not be read again, so it may no longer be true. ${READ_AGAIN_HINT}`;
export const SETUP_HINT = "You can still do it in Setup (Users, then the user), or ask an admin who may.";

/** Which of the two states were really read as true. Anything else (not read, unreadable, a system user) offers nothing. */
export function statesToFix(facts) {
  const ul = facts?.userLogin;
  if (!ul || ul.state !== "read") return [];
  return FIXES.filter((f) => (f.key === "frozen" ? ul.isFrozen === true : ul.isPasswordLocked === true));
}

/** What the page draws for the buttons.
 *  `allowed`: the switch (true only when exactly true). `access`: null while not asked, otherwise { state: "checking" | "read" | "unreadable", byAction: { unfreezeUser: {ok, why}, ... } }.
 *  Returns { quiet, rows: [{ key, action, field, button, state: "button" | "checking" | "cannot", why }] }. */
export function fixView(facts, { allowed, access, outOfDate = false }) {
  if (outOfDate) return { quiet: "", rows: [] }; // facts that are known to be old offer nothing: no button, no "You can unfreeze them here"
  const fixes = statesToFix(facts);
  if (!fixes.length) return { quiet: "", rows: [] };
  if (allowed !== true) return { quiet: SETTINGS_LINE, rows: [] };
  const hasId = typeof facts.userLogin.id === "string" && LOGIN_ID.test(facts.userLogin.id);
  return {
    quiet: "",
    rows: fixes.map((f) => {
      const row = { key: f.key, action: f.action, field: f.field, button: f.button, state: "button", why: "" };
      if (!hasId) return { ...row, state: "cannot", why: `This cannot be done from here: the record that holds this state could not be identified. ${SETUP_HINT}` };
      if (!access || access.state === "checking") return { ...row, state: "checking", why: CHECKING_TEXT };
      const can = access.state === "read" ? access.byAction?.[f.action] : null;
      if (!can || can.ok !== true) return { ...row, state: "cannot", why: `You cannot ${f.verb} this user from here. ${can?.why || "Whether you may could not be read."} ${SETUP_HINT}` };
      return row;
    }),
  };
}

/** After a change was tried and the user was read again (`after`): the page's facts are out of date when that read failed (whatever the result of the save was:
 *  saved, unknown, changed or failed may all have changed the state). They stay out of date until the user is really read again (Find out why, or another user). */
export const isOutOfDate = (after) => !after;

/** Everything the page draws about the buttons and the answer's age, from the facts, the switch, the access answer and "out of date". */
export function pageView(facts, { allowed, access, outOfDate = false }) {
  return { ...fixView(facts, { allowed, access, outOfDate }), stale: outOfDate ? STALE_LINE : "" };
}

/** The switch "Allow changes to Salesforce" was turned off or on. Does the focus have to be put on what replaces the preview that is dropped now?
 *  `midPreview`: a preview is being made, or a panel not yet used was drawn. `lost`: the focus is on nothing (the page body, or something gone or hidden).
 *  `holders`: where the focus is now, { host, rows, quiet, status } (true for the part that holds it). All of these places are taken away by the redraw,
 *  and the line "Preparing the preview…" (`status`) is where the focus was put when the button was pressed. A person who moved the focus elsewhere keeps it. */
export function refocusAfterSwitch({ midPreview, lost = false, holders = {} }) {
  return !!midPreview && (!!lost || !!(holders.host || holders.rows || holders.quiet || holders.status));
}

/** The sentence when the preview finds nothing to change because the user is already in the new state. */
export const alreadyWords = (fix, name) => `${name} ${fix.already}. This page did not change anything. ${READ_AGAIN_HINT}`;

/** The sentence over the buttons for one state that is true. */
export const stateLine = (key, name) => (key === "frozen" ? `${name} is frozen. You can unfreeze them here.` : `${name} is locked out. You can unlock them here.`);

/** Is the preview about the user on this page? (`target` is what shared/org-write.js read from the record itself.) */
export const sameUser = (target, userId) => !!target && typeof target.userId === "string" && typeof userId === "string" && target.userId.slice(0, 15) === userId.slice(0, 15);

/** The text after a save has ended and the user was read again.
 *  `fix`: one of FIXES. `status`: the result row's status ("saved", "failed", "changed", "unknown", "notsent", "skipped"). `reason`/`message`: what the save said.
 *  `stopped`: why the save stopped, or null. `after`: the user's facts read again, or null when that failed. `name`: the user's name.
 *  Returns plain sentences, in the order to show them. Never says the change was saved when the user still shows the old state. */
export function afterWords({ fix, status, reason = "", message = "", stopped = null, after, name }) {
  const out = [];
  const read = after?.userLogin?.state === "read";
  const stillSet = read ? (fix.key === "frozen" ? after.userLogin.isFrozen === true : after.userLogin.isPasswordLocked === true) : null;
  const end = (t) => (/[.!?…]["')]*$/.test(t) ? t : `${t}.`);
  const why = [reason, message && !String(reason).includes(message) ? `Salesforce says: ${message}` : ""].filter(Boolean).map((t) => end(String(t).trim())).join(" ");
  const notSaved = (extra = "") => `${status === "changed" ? "Not saved: the state changed since the preview." : "Not saved."}${why && status !== "changed" ? " " + why : ""}${stopped ? ` The save stopped because ${stopped}.` : ""}${extra}`;
  if (status === "saved") {
    if (stillSet === false) out.push(`Saved. ${name} ${fix.done}.`);
    else if (stillSet === true) out.push(`Salesforce said this was saved, but when ${name} was read again they still show as ${fix.key === "frozen" ? "frozen" : "locked out"}. Check in Setup.`);
    else out.push(`The change was saved, but ${name} could not be read again, so the answer above is out of date. ${READ_AGAIN_HINT}`);
  } else if (status === "unknown") {
    // The answer was lost: this page cannot say whether it made the change, so it never says it did or did not.
    const was = fix.key === "frozen" ? "frozen" : "locked out";
    if (stillSet === false) out.push(`${name} ${fix.done}. The answer from Salesforce did not arrive, so this page cannot say whether it made the change. Nothing was sent again.`);
    else if (stillSet === true) out.push(`We do not know whether this was saved: the answer from Salesforce did not arrive. Read again, ${name} still shows as ${was}, so it may not have been saved, or the save may still be arriving. Nothing was sent again.`);
    else out.push(`We do not know whether this was saved: the answer from Salesforce did not arrive. The user could not be read again either, so the answer above is out of date. Check in Setup, or ${READ_AGAIN_HINT.replace(/^Press/, "press")} Nothing was sent again.`);
  } else if (stillSet === false) {
    out.push(`${name} ${fix.done}, but this page did not make the change. ${why || (status === "changed" ? "It had already changed since the preview." : "")}`.trim());
  } else {
    out.push(notSaved(read ? "" : ` The user could not be read again, so the answer above may be out of date. ${READ_AGAIN_HINT}`));
  }
  if (read) out.push(`The answer above was read again just now${stillSet === false ? " and shows the new state" : ""}.`);
  if (status === "saved" || stillSet === false) {
    if (fix.key === "frozen") {
      out.push(`Unfreezing does not make an inactive user active and does not reset a password.${after?.user?.isActive === false ? ` ${name} is still inactive, so they still cannot sign in until someone activates them.` : ""}`);
    } else {
      out.push("Unlocking does not change the password. If a wrong password is typed again, the user is locked out again.");
    }
    out.push("Other reasons this page found still apply.");
  }
  return out;
}

/** The sentence over the Unfreeze button. `info`: { at: ISO date text, by: name } from the user's login record, or null when it could not be read
 *  (then the sentence is left out). It says "last changed", not "frozen by": another change may have been the last one. */
export const FROZEN_ON_PURPOSE = "A user is often frozen on purpose, for example when someone is leaving or an account may be misused, so ask first if you do not know why.";
export function lastChangedLine(info, timeZone) {
  const d = info && typeof info.at === "string" ? new Date(info.at) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  const by = typeof info.by === "string" && info.by.trim() ? ` by ${info.by.trim()}` : "";
  return `The login record of this user was last changed on ${whenStamp(d, timeZone)}${by}. That change may not be the freezing.`;
}
export const frozenNote = (info, timeZone) => [FROZEN_ON_PURPOSE, lastChangedLine(info, timeZone)].filter(Boolean).join(" ");
