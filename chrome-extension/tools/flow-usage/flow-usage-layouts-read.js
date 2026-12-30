// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The place reader "pageLayouts" for a STANDARD field (issue #282): every page layout and every compact layout, one by one.
// Salesforce's dependency list does not cover standard fields, and the REST layout describe misses layouts (it missed 1 of 5
// Account layouts in a developer org), so this reads the Tooling API instead: `SELECT Id, Name, TableEnumOrId FROM Layout`
// (ALL layouts, not only the target object's) and then one `SELECT Id, Metadata FROM Layout WHERE Id = ...` per layout.
// Compact layouts: `SELECT Id, DeveloperName, SobjectType FROM CompactLayout`, then one Metadata read each.
//
// What counts (matching rules; the page shows "uses it" / "may use it", so a `why` never repeats the verb):
// - A layout on the target's object that lists the field (sections, highlights panel, mini layout, multiline fields), or a compact
//   layout on that object whose `fields` has it: "uses" ("shows it").
// - A compound field: Contact/Lead Name stands for FirstName, LastName, MiddleName, Salutation and Suffix; BillingAddress,
//   ShippingAddress, MailingAddress, OtherAddress and a Lead's Address stand for their street, city, state ... parts. A layout
//   that shows the compound field "may" show the part: "may".
// - A related list column on ANY layout (a layout of Account lists Opportunity columns). A column cannot be mapped to a field
//   for sure, so a match is always "may" (`related list <list>: column <token> may be <Object>.<Field>`). Issue #300 (tokens
//   read from every layout of a developer org: 1,032 columns, 199 distinct tokens) found three styles of column token:
//   A. old style with an object prefix: "OPPORTUNITY.STAGE_NAME", "CASES.STATUS", "TASK.DUE_DATE", "CORE.USERS.FULL_NAME";
//   B. old style with no prefix, the object comes from the old-style list name: "FULL_NAME" on RelatedContactList;
//   C. new style, plain API names: "Status", "Product2" (a lookup by its relationship name = Product2Id), on a list named by a
//      child relationship of the layout's object ("ServiceAppointments") or "Object.LookupField" ("Widget__c.Account__c").
//   How a column is mapped (columnInfo, then columnVerdict):
//   1. The column's object(s). With a prefix: a leading "CORE." is dropped; of three or more parts the last two are object and
//      field ("CONTACT.ACCOUNT.NAME" shows Account.Name through the Contact's lookup: may Account.Name); the prefix goes through
//      PREFIX_OBJECTS (CASES -> Case, TASK and ACTIVITY -> Task and Event, ...); a prefix not in that table is the target's object
//      only when it equals it (capitals and underscores ignored), otherwise the object is unknown. With no prefix: a list
//      "X.Y" is object X (Activity = Task and Event); else LIST_OBJECTS (old-style list names, and new-style list names that are
//      not a child relationship name); else, for a style C token only, the child relationship of that name in the layout
//      object's describe. That describe is read ONLY for a column whose token could be the target field (Name for Name,
//      Product2 for Product2Id): any other style C token is the API name of another field and can never be the target.
//      On Contact a token that starts with CNTC_ (the old style of the contact name columns: CNTC_FIRST_NAME, CNTC_LAST_NAME)
//      stands for the field the rest names (contactToken); a rest that is no field of Contact stays "could not be mapped".
//   2. The field. The token itself, its Id field (Product2 -> Product2Id, Foo__r -> Foo__c) and FIELD_ALIASES (FULL_NAME ->
//      Name, PHONE1 -> Phone, DUE_DATE -> ActivityDate, ...; an alias can point to another object, "Contact.Email" for
//      ContactEmail on a contact role list). "Name" with no alias also stands for the object's record name field
//      (WorkOrderNumber on WorkOrder, from the describe's nameField). Capitals and underscores are ignored.
//   3. The verdict: the target's object among the column's objects and the field is the target: a "may" find. The column's
//      objects known and the target's object not among them: not the target. The target's object among them but the token is
//      another field (an alias, or a field or relationship name in the object's describe; a style C token always is): not the
//      target. Anything else (object unknown, or a token that is no field of the object) "could not be mapped": counted, and
//      the result carries a note that lists every such token with its list and how many layouts have it, so "none found"
//      never hides a column that was not checked. NOT_A_FIELD lists tokens that show no API field at all; they are skipped.
//      COLUMN_TOKEN_FIELDS lists whole tokens that stand for a fixed field: ACTIVITY.TASK is the "Task" tick on the open
//      activities and activity history lists, IsTask on OpenActivity and ActivityHistory (both describes have it; checked in a
//      developer org on 2026-12-17): a "may" find for those two targets, "other" (never counted) for any other target.
//      Issue #316: the picker also offers OpenActivity and ActivityHistory (not queryable), so for those two targets only the
//      columns of RelatedActivityList / RelatedHistoryList (Task and Event) also stand for them (ACTIVITY_VIEW_LISTS), and
//      CORE.USERS.FULL_NAME on those two lists may be OwnerId. Every other target is unchanged.
// - A layout's table: TableEnumOrId is an object name or a 01I Id, except "UserAlt" (the "User Profile Layout"), which is a
//   layout of User (LAYOUT_TABLE_OBJECTS). It was the only "...Alt" value among 250 distinct values in a developer org on
//   2026-12-17, so it is the only one mapped.
// - A layout that Salesforce will not return ("Cannot retrieve layout from object", seen on many layouts of objects nobody
//   uses) is listed under `unread` with a plain reason and counts in "X of Y". It is never dropped.
// - The Dynamic Related List component on a Lightning page names its columns with the same tokens, on a list that is always a
//   child relationship name ("Guest_Reviews__r"), so flow-usage-pages-read.js uses the same verdict with `capsByRelationship`: an
//   old-style token with no prefix ("NAME") then takes its object from that relationship too. Page layouts never pass it (#367).
//   It also passes `compounds`: a compound column (Contact.NAME for FirstName, an address for its parts, compoundOf) is then a
//   "may" find for the part. Page layout related lists do not.
// Compact layouts were NOT seen live (a developer org had none: system default compact layouts are not rows), so that part is
// written defensively and proved with synthetic data only.
//
// Read-only: Tooling SOQL through the `api` the page passes in, and describes (cached by the page) for the related list columns.
// In ?demo=1 `api` is null and the synthetic data under "readers"
// in samples/flow_usage.json goes through the SAME matching.

import { soqlString } from "../../shared/sfconn.js";
import { pool, reasonOf, rawOf, errorResult, describeBook, describeSource, resolveWithBook, appliesToStandardField, whyWith, unreadName } from "./flow-usage-formula-read.js";

export const lc = (s) => String(s ?? "").toLowerCase();
export const same = (a, b) => lc(a).trim() === lc(b).trim() && lc(a).trim() !== "";
export const id15 = (s) => String(s ?? "").slice(0, 15);
export const isCustomObjectId = (s) => /^01I[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/.test(String(s ?? ""));
export const chunks = (list, n = 200) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));
const RANK = { uses: 0, mentions: 1, may: 2 };

/** A Tooling query. The only way these readers ask Salesforce anything. */
export const toolingQuery = (api) => (soql) => api.query(soql, { tooling: true });

/** One Tooling Metadata object by Id, or null when the row has no Metadata. A refused read throws. */
export async function toolingMetadata(api, type, id) {
  const { records } = await toolingQuery(api)(`SELECT Id, Metadata FROM ${type} WHERE Id = ${soqlString(id)}`);
  const m = records[0]?.Metadata;
  return m && typeof m === "object" ? m : null;
}

/** Resolve object Ids (01I...) to {name, label}, soft: a failure leaves them out. `load(ids)` returns EntityDefinition rows.
 *  Returns a Map keyed by the first 15 characters. */
export async function objectsById(load, ids) {
  const out = new Map();
  const todo = [...new Set(ids.filter(isCustomObjectId).map(id15))];
  for (const part of chunks(todo)) {
    try { for (const r of await load(part)) out.set(id15(r.DurableId), { name: r.QualifiedApiName, label: r.Label || r.QualifiedApiName }); } catch { /* soft */ }
  }
  return out;
}
export const entityRows = (api) => async (ids) => (await toolingQuery(api)(`SELECT DurableId, QualifiedApiName, Label FROM EntityDefinition WHERE DurableId IN (${ids.map(soqlString).join(", ")})`)).records;

/** Combine several finds on one item into one: the strongest "how", every distinct why. */
export function combine(finds) {
  const list = finds.filter(Boolean);
  if (!list.length) return null;
  const how = list.map((f) => f.how).sort((a, b) => RANK[a] - RANK[b])[0];
  const whys = [...new Set(list.map((f) => f.why).filter(Boolean))];
  return { how, why: whys.join("; ") };
}

/** The compound field a part belongs to on an object ("FirstName" on Contact -> "Name"), or null. */
export function compoundOf(object, field) {
  const o = lc(object);
  const f = String(field ?? "");
  if ((o === "contact" || o === "lead") && /^(FirstName|LastName|MiddleName|Salutation|Suffix)$/i.test(f)) return "Name";
  const part = "(Street|City|State|PostalCode|Country|Latitude|Longitude|GeocodeAccuracy)";
  const prefixed = { account: ["Billing", "Shipping"], contact: ["Mailing", "Other"] }[o] || [];
  for (const p of prefixed) if (new RegExp(`^${p}${part}$`, "i").test(f)) return `${p}Address`;
  if (o === "lead" && new RegExp(`^${part}$`, "i").test(f)) return "Address";
  return null;
}

/** Does a field name listed on a form (layout, compact layout, quick action) on the target's object mean the target?
 *  Returns null or {how: "uses" | "may", why}. `where` is plain words for where it is listed (" in the highlights panel"). */
export function matchListedField(listed, target, where = "") {
  if (same(listed, target.field)) return { how: "uses", why: `shows it${where}` };
  const c = compoundOf(target.object, target.field);
  if (c && same(listed, c)) return { how: "may", why: `shows ${c}${where}, which includes ${target.field}` };
  return null;
}

const norm = (s) => lc(s).replace(/_/g, "").trim();

// ---------- related list columns (issue #300; the rules are in the file header) ----------
// Every table below was built from the real tokens of a developer org's layouts (checked against its describes and the object
// reference). Keys are compared with capitals and underscores ignored.

/** Old-style column prefixes and the object(s) they stand for. A prefix that is the object's own name is listed too, so it is
 *  "known" whatever the target is (a prefix not listed is only taken to be the target's object when it equals it). */
export const PREFIX_OBJECTS = {
  ACCOUNT: ["Account"],
  ACTIVITY: ["Task", "Event"], // ACTIVITY.SUBJECT on RelatedEmailStatusList; list "Activity.Widget__c"
  TASK: ["Task", "Event"], // TASK.SUBJECT, TASK.DUE_DATE ... on RelatedActivityList and RelatedHistoryList (tasks and events)
  ASSET: ["Asset"],
  CAMPAIGN: ["Campaign"],
  CASES: ["Case"],
  CM: ["CampaignMember"], // CM.STATUS on RelatedCampaignList
  CONTACT: ["Contact"],
  CREATEDBY_USER: ["User"], // CREATEDBY_USER.NAME
  USERS: ["User"], // CORE.USERS.FULL_NAME, CORE.USERS.ALIAS
  EMAIL_STATUS: ["EmailStatus"],
  LEAD: ["Lead"],
  LINEITEM: ["ContractLineItem"], // on RelatedContractLineItemList
  MODEL: ["Territory2Model"],
  MT: ["MilestoneType"], // MT.MILESTONE, MT.DESCRIPTION on an entitlement's RelatedMilestoneList
  OPPORTUNITY: ["Opportunity"],
  PARTNER: ["Partner"],
  PRODUCT: ["Product2"],
  QUOTE_DOC: ["QuoteDocument"],
  QUOTE_LI: ["QuoteLineItem"],
  SOLUTION: ["Solution"],
  TERRITORY: ["Territory2"],
};

/** Related list names whose columns have no prefix, and the object(s) of their rows. Old-style names (RelatedCaseList), and
 *  new-style names that are not a child relationship name of the layout's object (so a describe would not find them). */
export const LIST_OBJECTS = {
  RelatedAccountList: ["Account"],
  RelatedActivityList: ["Task", "Event"],
  RelatedHistoryList: ["Task", "Event"],
  RelatedCampaignHierarchyList: ["Campaign"],
  RelatedCampaignList: ["CampaignMember"],
  RelatedCampaignMemberList: ["CampaignMember"],
  RelatedCaseList: ["Case"],
  RelatedContactList: ["Contact"],
  RelatedContactListIndividual: ["Contact"],
  RelatedLeadListIndividual: ["Lead"],
  RelatedContactRoleList: ["OpportunityContactRole"],
  RelatedContractLineItemList: ["ContractLineItem"],
  RelatedEmailMessagePeopleList: ["EmailMessageRelation"],
  RelatedEmailStatusList: ["EmailStatus"],
  RelatedEntitlementContactList: ["EntitlementContact"],
  RelatedLineItemList: ["OpportunityLineItem"],
  RelatedOpportunityList: ["Opportunity"],
  RelatedOrderItemList: ["OrderItem"],
  RelatedPartnerList: ["Partner"],
  RelatedProcessHistoryList: ["ProcessInstanceHistory"],
  RelatedQuoteDocumentList: ["QuoteDocument"],
  RelatedQuoteLineItemList: ["QuoteLineItem"],
  RelatedSolutionList: ["Solution"],
  ServiceResourceSkills: ["ServiceResourceSkill"],
  UserAssignedTerritory2sRelatedList: ["UserTerritory2Association"],
  RelatedFeedback: ["ThreatDetectionFeedback"],
  AppointmentInvitees: ["AppointmentInvitee"],
  AuthorizationFormTextRelatedList: ["AuthorizationFormText"],
  AuthorizationFormConsentRelatedList: ["AuthorizationFormConsent"],
  AuthorizationFormDataUseRelatedList: ["AuthorizationFormDataUse"],
  DataUsePurposeRelatedList: ["DataUsePurpose"],
  DuplicateRecordItem: ["DuplicateRecordItem"],
  FulfillmentOrderShipments: ["Shipment"],
  ShipmentItems: ["ShipmentItem"],
  LocationGroupAssignments: ["LocationGroupAssignment"],
  AssignedResources: ["AssignedResource"],
  ServiceTerritoryRelatedList: ["ServiceTerritoryMember"],
  ServiceTerritoryMembers: ["ServiceTerritoryMember"],
  ServiceResourceShifts: ["Shift"],
  ServiceTerritoryShifts: ["Shift"],
  ServiceTerritoryWorkType: ["ServiceTerritoryWorkType"],
  WorkTypeGroupMember: ["WorkTypeGroupMember"],
  WebStoreBuyerGroups: ["WebStoreBuyerGroup"],
};

/** Column field tokens that are not the field's API name. "*" applies to every object; an object's own entry is tried first.
 *  A value "Object.Field" is a field of another object that the column shows (through a lookup). */
export const FIELD_ALIASES = {
  "*": { FULL_NAME: ["Name"], PHONE1: ["Phone"], CREATED_DATE_DATE_ONLY: ["CreatedDate"], LAST_UPDATE: ["LastModifiedDate"], OWNER_NAME: ["OwnerId"] },
  Account: {
    ADDRESS1_STREET: ["BillingStreet"], ADDRESS1_CITY: ["BillingCity"], ADDRESS1_STATE: ["BillingState"], ADDRESS1_ZIP: ["BillingPostalCode"], ADDRESS1_COUNTRY: ["BillingCountry"],
    ADDRESS2_STREET: ["ShippingStreet"], ADDRESS2_CITY: ["ShippingCity"], ADDRESS2_STATE: ["ShippingState"], ADDRESS2_ZIP: ["ShippingPostalCode"], ADDRESS2_COUNTRY: ["ShippingCountry"],
  },
  Contact: {
    ADDRESS1_STREET: ["MailingStreet"], ADDRESS1_CITY: ["MailingCity"], ADDRESS1_STATE: ["MailingState"], ADDRESS1_ZIP: ["MailingPostalCode"], ADDRESS1_COUNTRY: ["MailingCountry"],
    ADDRESS2_STREET: ["OtherStreet"], ADDRESS2_CITY: ["OtherCity"], ADDRESS2_STATE: ["OtherState"], ADDRESS2_ZIP: ["OtherPostalCode"], ADDRESS2_COUNTRY: ["OtherCountry"],
  },
  Task: { DUE_DATE: ["ActivityDate"], WHAT_NAME: ["WhatId"], WHO_NAME: ["WhoId"] },
  Event: { DUE_DATE: ["ActivityDate"], WHAT_NAME: ["WhatId"], WHO_NAME: ["WhoId"] },
  OpenActivity: { DUE_DATE: ["ActivityDate"], WHAT_NAME: ["WhatId"], WHO_NAME: ["WhoId"] }, // issue #316: same columns as Task
  ActivityHistory: { DUE_DATE: ["ActivityDate"], WHAT_NAME: ["WhatId"], WHO_NAME: ["WhoId"] },
  Case: { NAME: ["ContactId"] }, // the case list's "Contact Name" column
  Campaign: {
    CAMPAIGN_TYPE: ["Type"], TOTAL_NUM_LEADS: ["NumberOfLeads"], TOT_CONTACTS: ["NumberOfContacts"], TOT_CONVERTED_LEADS: ["NumberOfConvertedLeads"],
    TOT_NUM_RESPONSES: ["NumberOfResponses"], TOT_OPPORTUNITIES: ["NumberOfOpportunities"], TOT_WON_OPPORTUNITIES: ["NumberOfWonOpportunities"],
    // the campaign hierarchy list's totals (summed over the hierarchy; Salesforce has no API field for the totals themselves)
    TOT_ACTUAL_COST: ["ActualCost"], TOT_AMOUNT_ALL: ["AmountAllOpportunities"], TOT_AMOUNT_WON: ["AmountWonOpportunities"],
    TOT_BUDGETED_COST: ["BudgetedCost"], TOT_EXP_REVENUE: ["ExpectedRevenue"], TOT_NUM_SENT: ["NumberSent"],
  },
  CampaignMember: { RESPONDED: ["HasResponded"], MEMBER_TYPE: ["Type"], COMPANY: ["CompanyOrAccount"] },
  ContractLineItem: { NAME: ["LineItemNumber"] },
  Solution: { ISSUE: ["SolutionName"] },
  Partner: { PRIMARY: ["IsPrimary"] },
  MilestoneType: { MILESTONE: ["Name"] },
  EmailMessageRelation: { NAME: ["RelationId"], TYPE: ["RelationType"] },
  OpportunityContactRole: { ContactName: ["Contact.Name"], ContactEmail: ["Contact.Email"], ContactPhone: ["Contact.Phone"], ContactTitle: ["Contact.Title"], ContactAccountName: ["Account.Name"] },
  OrderItem: { ProductCode: ["Product2.ProductCode"] },
  ServiceResourceSkill: { SkillMasterLabel: ["Skill.MasterLabel"] },
  WebStoreBuyerGroup: { BUYER_GROUP_DESC: ["BuyerGroup.Description"], BUYER_GROUP_OWNER: ["BuyerGroup.OwnerId"] },
};

/** Tokens that show no API field of any object, so they are never a match and never counted as "could not be mapped":
 *  M.CRITERIA and M.MINUTES_TO_COMPLETE are a milestone's criteria and time in an entitlement process (process settings, not
 *  fields of an object). (ACTIVITY.TASK used to be here; it is COLUMN_TOKEN_FIELDS now, issue #307.) */
export const NOT_A_FIELD = ["M.CRITERIA", "M.MINUTES_TO_COMPLETE"];

/** Whole column tokens that stand for fixed fields ("Object.Field"), whatever the list. ACTIVITY.TASK is the "Task" tick on the
 *  open activities and activity history lists: IsTask (label "Task", boolean) on OpenActivity and ActivityHistory, seen in both
 *  describes of a developer org on 2026-12-17. For any other target the token is "other": never matched, never counted. */
export const COLUMN_TOKEN_FIELDS = { "ACTIVITY.TASK": ["OpenActivity.IsTask", "ActivityHistory.IsTask"] };

/** Issue #316: the columns of the open activities and activity history lists show tasks and events, and Salesforce builds
 *  OpenActivity and ActivityHistory from the same rows. So a column whose objects are Task or Event on one of these lists also
 *  stands for the list's view object, and on a list named "Activity.<lookup>" (a custom lookup on Activity; seen "Activity.SFTL_Widget__c" in a
 *  developer org on 2026-12-20; it is not known which of the two) for both. Only for a search for OpenActivity or ActivityHistory;
 *  never on another list (ACTIVITY.SUBJECT on RelatedEmailStatusList stays Task and Event) and never for another target. */
export const ACTIVITY_VIEW_LISTS = { RelatedActivityList: ["OpenActivity"], RelatedHistoryList: ["ActivityHistory"], "Activity.*": ["OpenActivity", "ActivityHistory"] };
/** On those two named lists CORE.USERS.FULL_NAME ("Assigned To") may also be OwnerId of the list's object (target only). */
export const ACTIVITY_OWNER_TOKEN = "CORE.USERS.FULL_NAME";

/** Layout TableEnumOrId values that are not an object name but belong to one object: "UserAlt" is the "User Profile Layout",
 *  a layout of User. The only "...Alt" value among 250 distinct TableEnumOrId values (281 layouts) in a developer org on
 *  2026-12-17; no other entry is guessed. */
export const LAYOUT_TABLE_OBJECTS = { UserAlt: "User" };

const keyed = (table) => new Map(Object.entries(table).map(([k, v]) => [norm(k), v]));
const PREFIX_MAP = keyed(PREFIX_OBJECTS);
const LIST_MAP = keyed(LIST_OBJECTS);
const ALIAS_MAP = new Map(Object.entries(FIELD_ALIASES).map(([o, t]) => [o === "*" ? "*" : lc(o), keyed(t)]));
const NOT_A_FIELD_SET = new Set(NOT_A_FIELD.map(norm));
const TOKEN_FIELD_MAP = keyed(COLUMN_TOKEN_FIELDS);
const isCaps = (t) => /^[A-Z][A-Z0-9_]*$/.test(t);

/** What a column token says on its own (pure, no describe): {token, field, objects (a list, or null when unknown), style,
 *  byRelationship (true: the objects come from the child relationship `list` of the layout's object, read later)}.
 *  style: "skip" (empty or NOT_A_FIELD), "prefix" (A), "caps" (B), "api" (C). `unknownPrefix` is a prefix not in the table.
 *  `capsByRelationship`: `list` is a child relationship name for a style B token too (a Dynamic Related List). */
export function columnInfo(token, list = "", { capsByRelationship = false } = {}) {
  const raw = String(token ?? "").trim();
  if (!raw || NOT_A_FIELD_SET.has(norm(raw))) return { token: raw, style: "skip", field: "", objects: null };
  let parts = raw.split(".").map((x) => x.trim()).filter(Boolean);
  if (parts.length > 2 && norm(parts[0]) === "core") parts = parts.slice(1);
  if (parts.length >= 2) {
    const [prefix, field] = parts.slice(-2);
    const objects = PREFIX_MAP.get(norm(prefix)) || null;
    return { token: raw, style: "prefix", field, objects, unknownPrefix: objects ? null : prefix };
  }
  const field = parts[0] || "";
  const style = isCaps(field) ? "caps" : "api";
  const listName = String(list ?? "").trim();
  const dot = listName.indexOf(".");
  if (dot > 0) {
    const x = listName.slice(0, dot);
    return { token: raw, style, field, objects: PREFIX_MAP.get(norm(x)) || [x] };
  }
  const fromList = LIST_MAP.get(norm(listName));
  if (fromList) return { token: raw, style, field, objects: fromList };
  return { token: raw, style, field, objects: null, byRelationship: (style === "api" || capsByRelationship) && !!listName };
}

/** The view objects a column of `list` also stands for when the target is one of them (see ACTIVITY_VIEW_LISTS), else []. */
function activityViews(list, target) {
  const name = String(list ?? "").trim();
  const dot = name.indexOf(".");
  const views = Object.hasOwn(ACTIVITY_VIEW_LISTS, name) ? ACTIVITY_VIEW_LISTS[name] : dot > 0 && norm(name.slice(0, dot)) === "activity" ? ACTIVITY_VIEW_LISTS["Activity.*"] : [];
  return views.some((v) => same(v, target.object)) ? views : [];
}

/** The token as `object` reads it: on Contact, "CNTC_FIRST_NAME" stands for "FIRST_NAME". */
const contactToken = (object, token) => (same(object, "Contact") && /^CNTC_./i.test(token) ? token.slice(5) : token);

/** The field names a token can stand for on `object`: [{object, field}] (an alias may point to another object). */
function fieldCandidates(object, written) {
  const token = contactToken(object, written);
  const out = [{ object, field: token }, { object, field: `${token}Id` }];
  if (/__r$/i.test(token)) out.push({ object, field: token.replace(/__r$/i, "__c") });
  for (const a of aliasesOf(object, token)) {
    const dot = a.indexOf(".");
    out.push(dot > 0 ? { object: a.slice(0, dot), field: a.slice(dot + 1) } : { object, field: a });
  }
  return out;
}
function aliasesOf(object, token) {
  return ALIAS_MAP.get(lc(object))?.get(norm(token)) || ALIAS_MAP.get("*").get(norm(token)) || [];
}
/** Could a style C token be the target field by its name alone (Name for Name, Product2 for Product2Id, Foo__r for Foo__c, or
 *  an alias of any object that points to the target, SkillMasterLabel for Skill.MasterLabel)? */
function couldBe(token, target) {
  if ([token, `${token}Id`, token.replace(/__r$/i, "__c")].some((t) => norm(t) === norm(target.field))) return true;
  for (const [o, t] of ALIAS_MAP) {
    for (const a of t.get(norm(token)) || []) {
      const dot = a.indexOf(".");
      if (dot > 0 ? same(a.slice(0, dot), target.object) && norm(a.slice(dot + 1)) === norm(target.field) : (o === "*" || o === lc(target.object)) && norm(a) === norm(target.field)) return true;
    }
  }
  return false;
}
/** The record name field of a describe (Name, or WorkOrderNumber on an object that has no Name): a "Name" column shows it. */
const nameFieldOf = (d) => (d?.fields || []).find((f) => f?.nameField)?.name || null;
const isNameToken = (t) => norm(t) === "name";
/** Is `token` a field or relationship name in a describe (or "Name" on an object whose record name field has another name)? */
const inDescribe = (d, token) => (isNameToken(token) && !!nameFieldOf(d)) || (d.fields || []).some((f) => norm(f?.name) === norm(token) || norm(f?.relationshipName) === norm(token) || norm(f?.name) === norm(`${token}Id`));
/** "Name" on the target's object whose record name field is the target (WorkOrderNumber): needs the target object's describe.
 *  Returns true, false, or null when that describe is not there (not read yet, or failed: then false in the end). */
function nameColumnIsTarget(token, objects, target, lookup) {
  if (!isNameToken(token) || isNameToken(target.field) || !objects.some((o) => same(o, target.object))) return false;
  if (objects.some((o) => aliasesOf(o, token).length)) return false; // an alias says what it is (NAME on the case list = ContactId)
  const d = lookup(target.object);
  return d ? same(nameFieldOf(d), target.field) : null;
}

/** The verdict on one column for a target: {verdict: "match" | "other" | "unmapped", missing: [object names whose describe is
 *  needed]}. "other" = not the target (and not counted). `lookup(object)` returns a describe or null (not read yet, or failed:
 *  the caller reads what `missing` names and asks again, see resolveWithBook). */
export function columnVerdict(token, list, layoutObject, target, lookup = () => null, options = {}) {
  const own = fieldVerdict(token, list, layoutObject, target, lookup, options);
  const compound = options.compounds && own.verdict !== "match" ? compoundOf(target.object, target.field) : null;
  if (!compound) return own;
  const whole = fieldVerdict(token, list, layoutObject, { ...target, field: compound }, lookup, options);
  if (whole.verdict === "match") return { ...whole, compound };
  return { verdict: own.verdict, missing: [...new Set([...own.missing, ...whole.missing])] };
}

/** columnVerdict for exactly the target field. */
function fieldVerdict(token, list, layoutObject, target, lookup, options) {
  const info = columnInfo(token, list, options);
  const missing = [];
  if (info.style === "skip") return { verdict: "other", missing };
  const whole = TOKEN_FIELD_MAP.get(norm(info.token));
  if (whole) return { verdict: whole.some((f) => same(f.slice(0, f.indexOf(".")), target.object) && norm(f.slice(f.indexOf(".") + 1)) === norm(target.field)) ? "match" : "other", missing };
  let objects = info.objects;
  if (!objects && info.style === "prefix" && norm(info.unknownPrefix) === norm(target.object)) objects = [target.object];
  if (!objects && info.byRelationship) {
    if (info.style === "api" && !couldBe(info.field, target)) { // an API name says which field it is; an old-style token does not
      // "Name" could still be the target's record name field (WorkOrderNumber); that needs the target object's describe
      const n = isNameToken(info.field) && !isNameToken(target.field) ? lookup(target.object) : undefined;
      if (n === null) return { verdict: "other", missing: [target.object] };
      if (!n || !same(nameFieldOf(n), target.field)) return { verdict: "other", missing };
    }
    const d = lookup(layoutObject);
    if (!d) return { verdict: "unmapped", missing: [layoutObject] };
    const rel = (d.childRelationships || []).find((r) => norm(r?.relationshipName) === norm(list) && r?.childSObject);
    if (!rel) return { verdict: "unmapped", missing };
    objects = [rel.childSObject];
  }
  if (!objects) return { verdict: "unmapped", missing };
  const views = activityViews(list, target);
  if (views.length && objects.some((o) => /^(task|event)$/i.test(o))) objects = [...objects, ...views.filter((v) => !objects.some((o) => same(o, v)))];
  if (views.length && norm(info.token) === norm(ACTIVITY_OWNER_TOKEN) && ACTIVITY_VIEW_LISTS[String(list).trim()] && norm(target.field) === "ownerid") return { verdict: "match", missing };
  const cands = objects.flatMap((o) => fieldCandidates(o, info.field));
  if (cands.some((c) => same(c.object, target.object) && norm(c.field) === norm(target.field))) return { verdict: "match", missing };
  const byName = nameColumnIsTarget(info.field, objects, target, lookup);
  if (byName) return { verdict: "match", missing };
  if (byName === null) missing.push(target.object);
  if (!objects.some((o) => same(o, target.object))) return { verdict: "other", missing };
  // the target's object, another field?
  if (info.style === "api") return { verdict: "other", missing };
  if (objects.some((o) => aliasesOf(o, contactToken(o, info.field)).length)) return { verdict: "other", missing };
  const order = [target.object, ...objects.filter((o) => !same(o, target.object))];
  for (const o of order) {
    const d = lookup(o);
    if (!d) { if (!missing.includes(o)) missing.push(o); continue; }
    if (inDescribe(d, contactToken(o, info.field))) return { verdict: "other", missing };
  }
  return { verdict: "unmapped", missing };
}

/** Does a related list column token plausibly mean the target? (A convenience over columnVerdict.) */
export function matchColumnToken(token, target, { list = "", layoutObject = "", lookup } = {}) {
  return columnVerdict(token, list, layoutObject, target, lookup).verdict === "match";
}

/** Every field a layout lists on its own object: [{field, where}]. */
export function layoutListedFields(meta) {
  const out = [];
  for (const s of meta?.layoutSections || []) {
    for (const c of s?.layoutColumns || []) for (const i of c?.layoutItems || []) if (i?.field) out.push({ field: i.field, where: "" });
  }
  for (const i of meta?.summaryLayout?.summaryLayoutItems || []) if (i?.field) out.push({ field: i.field, where: " in the highlights panel" });
  const mini = meta?.miniLayout;
  const miniFields = Array.isArray(mini?.fields) ? mini.fields : [];
  for (const f of miniFields) if (typeof f === "string" && f) out.push({ field: f, where: " in the mini layout" });
  const multi = meta?.multilineLayoutFields;
  for (const f of Array.isArray(multi) ? multi : []) if (typeof f === "string" && f) out.push({ field: f, where: " in the multiline fields" });
  return out;
}

/** One page layout against the target: {found: {how, why} | null, unmapped: [{token, list}] (each once), missing: [object
 *  names whose describe would settle a column]}. `lookup(object)` returns a describe or null. */
export function checkLayout(meta, layoutObject, target, lookup = () => null) {
  const finds = [];
  if (same(layoutObject, target.object)) {
    for (const { field, where } of layoutListedFields(meta)) {
      const m = matchListedField(field, target, where);
      if (m) finds.push(m);
    }
  }
  const unmapped = new Map();
  const missing = new Set();
  const lists = [...(Array.isArray(meta?.relatedLists) ? meta.relatedLists : []), ...(Array.isArray(meta?.miniLayout?.relatedLists) ? meta.miniLayout.relatedLists : [])];
  for (const rl of lists) {
    const list = String(rl?.relatedList ?? "");
    for (const token of Array.isArray(rl?.fields) ? rl.fields : []) {
      if (typeof token !== "string") continue;
      const v = columnVerdict(token, list, layoutObject, target, lookup);
      for (const o of v.missing) missing.add(o);
      if (v.verdict === "match") finds.push({ how: "may", why: `related list ${list || "(unnamed)"}: column ${token} may be ${target.object}.${target.field}` });
      else if (v.verdict === "unmapped") unmapped.set(`${token}\u0000${list}`, { token, list });
    }
  }
  return { found: combine(finds), unmapped: [...unmapped.values()], missing: [...missing] };
}

/** The finds for one page layout: its own object's fields, and related list columns on any object. */
export function matchLayout(meta, layoutObject, target, lookup = () => null) {
  return checkLayout(meta, layoutObject, target, lookup).found;
}

/** The note for columns that could not be mapped: `counts` is [{token, list, layouts}], `unit` what they were counted on ("layout" or
 *  "page"). Null when there are none. */
export function unmappedNote(counts, unit = "layout") {
  const list = [...counts].sort((a, b) => a.token.localeCompare(b.token) || a.list.localeCompare(b.list));
  const n = list.reduce((s, c) => s + c.layouts, 0);
  if (!n) return null;
  const items = list.map((c) => `${c.token}${c.list ? ` in ${c.list}` : ""} (${c.layouts} ${c.layouts === 1 ? unit : `${unit}s`})`);
  return `${n} related-list ${n === 1 ? "column" : "columns"} could not be matched to a field, so ${n === 1 ? "it was" : "they were"} not checked: ${items.join(", ")}.`;
}

/** Columns that could not be mapped, each token (with its list) once, with how many layouts or pages have it: [{token, list, layouts}].
 *  `perItem`: one list of {token, list} per layout or page. */
export function countUnmapped(perItem) {
  const counts = new Map();
  for (const list of perItem) {
    for (const u of list || []) {
      const k = `${u.token}\u0000${u.list}`;
      counts.set(k, { ...u, layouts: (counts.get(k)?.layouts || 0) + 1 });
    }
  }
  return [...counts.values()];
}

/** The fields a compact layout lists ("fields" is a list of names; objects with a `field` are accepted too). */
export function compactFields(meta) {
  return (Array.isArray(meta?.fields) ? meta.fields : []).map((f) => (typeof f === "string" ? f : f?.field)).filter(Boolean);
}
export function matchCompactLayout(meta, object, target) {
  if (!same(object, target.object)) return null;
  return combine(compactFields(meta).map((f) => matchListedField(f, target)));
}

// ---------- the data source ----------

const LAYOUT_LIST = "SELECT Id, Name, TableEnumOrId FROM Layout";
const COMPACT_LIST = "SELECT Id, DeveloperName, SobjectType FROM CompactLayout";

function layoutSource(api, demo) {
  if (!api) {
    const d = demo?.pageLayouts;
    if (!d || !Array.isArray(d.layouts)) return null;
    const pick = (list, id) => list.find((x) => x.id === id);
    const meta = async (list, id) => {
      const x = pick(list, id);
      if (!x) return null;
      if (x.error) throw new Error(x.error);
      return x.unreadable ? null : x.metadata;
    };
    return {
      layouts: async () => d.layouts.map((l) => ({ Id: l.id, Name: l.name, TableEnumOrId: l.table })),
      layoutMeta: (id) => meta(d.layouts, id),
      compacts: async () => (d.compactLayouts || []).map((c) => ({ Id: c.id, DeveloperName: c.developerName, SobjectType: c.object })),
      compactMeta: (id) => meta(d.compactLayouts || [], id),
      objects: async (ids) => (d.objects || []).filter((o) => ids.includes(id15(o.id))).map((o) => ({ DurableId: o.id, QualifiedApiName: o.name, Label: o.label })),
    };
  }
  const tq = toolingQuery(api);
  return {
    layouts: async () => (await tq(LAYOUT_LIST)).records,
    layoutMeta: (id) => toolingMetadata(api, "Layout", id),
    compacts: async () => (await tq(COMPACT_LIST)).records,
    compactMeta: (id) => toolingMetadata(api, "CompactLayout", id),
    objects: entityRows(api),
  };
}

/** Why a layout could not be read, in plain words (the raw text stays in `raw`). */
const unreadWhat = (e, what) => (/cannot retrieve layout/i.test(rawOf(e)) ? `${what}; Salesforce would not return it` : what);

/** Replace the API name in `objectLabel` of each found item by the object's label (soft: the API name stays without a describe). */
export async function fillObjectLabels(found, api, describe, demo) {
  if (!found.length) return;
  const getDescribe = describeSource(api, describe, demo);
  const book = describeBook((o) => getDescribe(o));
  await book.fill([...new Set(found.map((f) => f.objectLabel).filter(Boolean))]);
  for (const f of found) f.objectLabel = book.lookup(f.objectLabel)?.label || f.objectLabel;
}

export async function readPageLayouts(api, target, { describe, progress = () => {}, demo = null } = {}) {
  const src = layoutSource(api, demo);
  if (!src) return { state: "notChecked", reason: "failed", detail: "No page layout data to read.", raw: "no api and no demo data" };
  let layouts;
  try { layouts = await src.layouts(); } catch (e) { return errorResult(e, "the list of page layouts"); }
  const unread = [];
  let compacts = [];
  let compactListFailed = false;
  try { compacts = await src.compacts(); } catch (e) {
    compactListFailed = true;
    unread.push({ name: unreadName("compact layouts", "the list could not be read"), reason: reasonOf(e) });
  }
  const objects = await objectsById(src.objects, [...layouts.map((l) => l.TableEnumOrId), ...compacts.map((c) => c.SobjectType)]);
  const objectName = (t) => (isCustomObjectId(t) ? objects.get(id15(t))?.name || String(t ?? "") : String(t ?? ""));
  // describes for the related list columns, read only when a column needs one (see columnVerdict)
  const getDescribe = describeSource(api, describe, demo);
  const book = describeBook((o) => getDescribe(o));
  const pageLayoutMatch = async (meta, object, t) => {
    const r = await resolveWithBook(book, (lookup) => {
      const c = checkLayout(meta, object, t, lookup);
      return { found: c, missing: c.missing };
    });
    return { m: r.found, unmapped: r.unmapped };
  };

  const items = [
    ...layouts.map((row) => ({ kind: "Page layout", what: "page layout", name: String(row.Name ?? row.Id), id: row.Id, object: objectName(Object.hasOwn(LAYOUT_TABLE_OBJECTS, row.TableEnumOrId) ? LAYOUT_TABLE_OBJECTS[row.TableEnumOrId] : row.TableEnumOrId), meta: src.layoutMeta, match: pageLayoutMatch })),
    ...compacts.map((row) => ({ kind: "Compact layout", what: "compact layout", name: String(row.DeveloperName ?? row.Id), id: row.Id, object: objectName(row.SobjectType), meta: src.compactMeta, match: async (m, o, t) => ({ m: matchCompactLayout(m, o, t), unmapped: [] }) })),
  ];
  const total = items.length + (compactListFailed ? 1 : 0);
  const results = new Array(items.length);
  let done = 0;
  progress(`Reading page layouts: 0 of ${total}`);
  await pool(items, async (it, i) => {
    try {
      const meta = await it.meta(it.id);
      if (meta == null) results[i] = { unread: { name: unreadName(it.name, `${it.what}; Salesforce returned no details`), reason: "noPermission" } };
      else {
        const { m, unmapped } = await it.match(meta, it.object, target);
        results[i] = { unmapped };
        if (m) results[i].found = { name: it.name, objectLabel: it.object, kind: it.kind, how: m.how, why: whyWith(it.what, m.why) };
      }
    } catch (e) {
      results[i] = { unread: { name: unreadName(it.name, unreadWhat(e, it.what)), reason: reasonOf(e), raw: rawOf(e) } };
    }
    progress(`Reading page layouts: ${++done} of ${total}`);
  });

  const found = results.flatMap((r) => (r?.found ? [r.found] : []));
  await fillObjectLabels(found, api, describe, demo);
  for (const r of results) if (r?.unread) unread.push({ name: r.unread.name, reason: r.unread.reason });
  const result = { state: "checked", found, read: total - unread.length, of: total, unread };
  const note = unmappedNote(countUnmapped(results.map((r) => r?.unmapped)));
  if (note) result.notes = [note];
  return result;
}

export const pageLayoutsReader = {
  place: "pageLayouts",
  applies: appliesToStandardField,
  read: (api, target, ctx) => readPageLayouts(api, target, ctx),
};
