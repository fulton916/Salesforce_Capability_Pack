// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The made-up org for ?demo=1: components that show every name trap, one kind that could not be read and one read only in part.
// Nothing here is real: every name, person and Id is invented. Pure.

import { TYPES, UNNAMED_OBJECT_WHY, UNFILED_REPORT_WARN, HIDDEN_FOLDER_WARN } from "./recent-changes-types.js";

export const DEMO_ORG = { name: "Demo org (made up)", apiVersion: "68.0" };

export const DEMO_USERS = [
  { id: "005DEMO00000001AAA", name: "Priya Shah", username: "priya.shah@demo.example", email: "priya.shah@demo.example", isActive: true, profile: "System Administrator" },
  { id: "005DEMO00000002AAA", name: "Tom Becker", username: "tom.becker@demo.example", email: "tom.becker@demo.example", isActive: true, profile: "Standard User" },
  { id: "005DEMO00000003AAA", name: "Mina Okafor", username: "mina.okafor@demo.example", email: "mina.okafor@demo.example", isActive: true, profile: "System Administrator" },
];

const H = 3600 * 1000;
const D = 24 * H;

/** The demo components as a flat list. `hoursAgo` places each in time before `now` (a Date). */
export function demoComponents(now) {
  const t = now.getTime();
  const at = (hoursAgo) => t - hoursAgo * H;
  const spec = (id) => TYPES.find((x) => x.id === id);
  const mk = (type, o) => ({
    type, typeLabel: spec(type).label, meta: spec(type).meta, id: o.id, label: o.label, name: o.name || o.label, object: o.object || "",
    member: o.member === undefined ? null : o.member, why: o.why || "", needsFullName: false, unnamedObject: !!o.unnamedObject, warn: o.warn || "", installed: !!o.installed, own: !!o.own,
    who: o.who === undefined ? "" : o.who, whoKnown: o.whoKnown !== false, ms: at(o.h), versions: o.versions || 0,
  });
  const P = "Priya Shah";
  const T = "Tom Becker";
  const M = "Mina Okafor";
  return [
    // Fields and rules: the object is named by API name even when the record held an Id
    mk("customField", { id: "f1", label: "Region", name: "Region__c", object: "ZZ_Invoice__c", member: "ZZ_Invoice__c.Region__c", who: P, h: 3 }),
    mk("customField", { id: "f2", label: "Phone Verified", name: "Phone_Verified__c", object: "Account", member: "Account.Phone_Verified__c", who: T, h: 30 }),
    mk("customField", { id: "f7", label: "Visit reason", name: "Visit_Reason__c", object: "Activity", member: "Activity.Visit_Reason__c", who: T, h: 31 }),
    mk("customField", { id: "f3", label: "Score", name: "Score__c", object: "Contact", member: "Contact.Score__c", who: P, h: 50 }),
    mk("customObject", { id: "o1", label: "Invoice", name: "ZZ_Invoice", member: "ZZ_Invoice__c", object: "ZZ_Invoice__c", who: P, h: 5 }),
    mk("validationRule", { id: "v1", label: "Needs_Phone", name: "Needs_Phone", object: "Account", member: "Account.Needs_Phone", who: T, h: 29 }),
    mk("recordType", { id: "r1", label: "Support Case", name: "Support_Case", object: "Case", member: "Case.Support_Case", who: M, h: 70 }),
    mk("workflowRule", { id: "w1", label: "Big deal alert rule", name: "Big_deal_alert_rule", object: "Opportunity", member: "Opportunity.Big_deal_alert_rule", who: M, h: 71 }),
    mk("workflowFieldUpdate", { id: "w2", label: "Set stage to Review", name: "Set stage to Review", object: "Opportunity", member: "Opportunity.Set_stage_to_Review", who: M, h: 71.5 }),
    mk("workflowAlert", { id: "w3", label: "Big deal email", name: "Big_Deal_Email", object: "Opportunity", member: "Opportunity.Big_Deal_Email", who: M, h: 72 }),
    // Layouts: the name has the object in front, and special characters are written the way Salesforce writes them
    mk("layout", { id: "l1", label: "Case (Support) Layout", name: "Case (Support) Layout", object: "Case", member: "Case-Case %28Support%29 Layout", who: P, h: 8 }),
    mk("layout", { id: "l2", label: "D&B Company Layout", name: "D&B Company Layout", object: "DandBCompany", member: "DandBCompany-D%26B Company Layout", who: P, h: 9 }),
    mk("layout", { id: "l3", label: "View Case Layout", name: "View Case Layout", object: "CssDetail", why: "Salesforce says a layout of this object cannot be retrieved (it answered: Cannot retrieve layout from object: CssDetail).", who: "", h: 90 }),
    mk("layout", { id: "l4", label: "Global Layout", name: "Global Layout", object: "Global", member: "Global-Global Layout", who: P, h: 10 }),
    // Profiles: the name in a package.xml is not always the label
    mk("profile", { id: "p1", label: "System Administrator", name: "System Administrator", member: "Admin", who: M, h: 12 }),
    mk("profile", { id: "p2", label: "Custom: Sales Profile", name: "Custom: Sales Profile", member: "Custom%3A Sales Profile", who: T, h: 14 }),
    mk("permissionSet", { id: "ps1", label: "Invoice Approver", name: "Invoice_Approver", member: "Invoice_Approver", who: P, h: 6 }),
    mk("permissionSetGroup", { id: "pg1", label: "Finance Team", name: "Finance_Team", member: "Finance_Team", who: P, h: 6.5 }),
    // A flow with three changed versions is one component
    mk("flow", { id: "fl1", label: "Invoice approval", name: "Invoice_Approval", member: "Invoice_Approval", who: P, h: 2, versions: 3 }),
    mk("flow", { id: "fl2", label: "Case routing", name: "Case_Routing", member: "Case_Routing", who: T, h: 40, versions: 1 }),
    // Email templates need their folder
    mk("emailTemplate", { id: "e1", label: "Welcome mail", name: "Welcome_Mail", member: "unfiled$public/Welcome_Mail", who: M, h: 20 }),
    mk("emailTemplate", { id: "e2", label: "Quote mail", name: "Quote_Mail", member: "Sales_Templates/Quote_Mail", who: T, h: 21 }),
    mk("emailTemplate", { id: "e3", label: "Renewal mail", name: "Renewal_Mail", member: "Sales_Templates/Renewals/Renewal_Mail", warn: HIDDEN_FOLDER_WARN, who: T, h: 22 }),
    // A quick action may belong to an object or be global
    mk("quickAction", { id: "q1", label: "Log a visit", name: "Log_Visit", object: "Account", member: "Account.Log_Visit", who: P, h: 15 }),
    mk("quickAction", { id: "q2", label: "New task", name: "NewTask", member: "NewTask", who: P, h: 16 }),
    mk("apexClass", { id: "a1", label: "InvoiceService", name: "InvoiceService", member: "InvoiceService", who: P, h: 1 }),
    mk("apexClass", { id: "a2", label: "InvoiceServiceTest", name: "InvoiceServiceTest", member: "InvoiceServiceTest", who: P, h: 1.2 }),
    mk("apexTrigger", { id: "t1", label: "InvoiceTrigger", name: "InvoiceTrigger", member: "InvoiceTrigger", who: P, h: 1.5 }),
    mk("customLabel", { id: "cl1", label: "Invoice due text", name: "Invoice_Due_Text", member: "Invoice_Due_Text", who: P, h: 4 }),
    mk("lwc", { id: "lw1", label: "Invoice list", name: "invoiceList", member: "invoiceList", who: P, h: 2.5 }),
    mk("customTab", { id: "ct1", label: "Invoices", name: "ZZ_Invoice__c", member: "ZZ_Invoice__c", who: P, h: 7 }),
    // Installed packages: the namespace comes first, with two underscores. Left out by default.
    mk("apexClass", { id: "a3", label: "Helper", name: "acme__Helper", member: "acme__Helper", installed: true, who: "Package installer", h: 100 }),
    mk("apexClass", { id: "a4", label: "Gateway", name: "acme__Gateway", member: "acme__Gateway", installed: true, who: "Package installer", h: 100 }),
    mk("customField", { id: "f4", label: "acme__Rating", name: "acme__Rating__c", object: "Account", member: "Account.acme__Rating__c", installed: true, who: "Package installer", h: 100 }),
    // Fields of objects Salesforce gives no name for (listed apart), and a report in Unfiled Public (offered, with a warning)
    mk("customField", { id: "f5", label: "KQ_Id", name: "KQ_Id__c", why: UNNAMED_OBJECT_WHY, unnamedObject: true, who: "Package installer", h: 18 }),
    mk("customField", { id: "f6", label: "SfdcOrganizationId", name: "SfdcOrganizationId__c", why: UNNAMED_OBJECT_WHY, unnamedObject: true, who: "Package installer", h: 18.5 }),
    mk("report", { id: "rp1", label: "Open invoices", name: "Open_Invoices", member: "unfiled$public/Open_Invoices", warn: UNFILED_REPORT_WARN, who: T, h: 19 }),
    mk("report", { id: "rp2", label: "Pipeline", name: "Pipeline", member: "Sales_Reports/Pipeline", who: M, h: 23 }),
    mk("report", { id: "rp3", label: "Margin by region", name: "Margin_by_Region", member: "Finance_Reports/Margin_by_Region", warn: HIDDEN_FOLDER_WARN, who: P, h: 24 }),
    mk("report", { id: "rp4", label: "My draft", name: "My_Draft", why: "It is in a private folder (one person's own). This page found no name a package.xml accepts for such a component: no name form that was tried came back in a retrieve.", who: T, h: 25 }),
    // Lightning pages have a changed date but no "changed by"
    mk("flexiPage", { id: "fp1", label: "Invoice record page", name: "Invoice_Record_Page", member: "Invoice_Record_Page", who: "", whoKnown: false, h: 11 }),
    mk("flexiPage", { id: "fp2", label: "Account home", name: "Account_Home", member: "Account_Home", who: "", whoKnown: false, h: 60 }),
  ];
}

/** The kinds of the demo org: every kind is read, except one that fails and one that is read in part. */
export function demoKinds(components) {
  const counts = new Map();
  for (const c of components) counts.set(c.type, (counts.get(c.type) || 0) + 1);
  return TYPES.map((t) => {
    if (t.id === "namedCredential") return { id: t.id, label: t.label, status: "failed", count: 0, problem: "Your user is not allowed to read this kind of component.", raw: "INSUFFICIENT_ACCESS (made up for the demo)", note: "" };
    if (t.id === "remoteSite") return { id: t.id, label: t.label, status: "incomplete", count: 0, problem: "Salesforce said 12 but gave 9.", raw: "", note: "" };
    const unnamed = t.id === "customField" ? components.filter((c) => c.unnamedObject).length : 0;
    const note = unnamed ? `${unnamed} of ${counts.get(t.id)} belong to objects Salesforce does not name to this page, so this page cannot look up their names and does not offer them (they are listed apart).` : "";
    return { id: t.id, label: t.label, status: "ok", count: counts.get(t.id) || 0, problem: "", raw: "", note };
  });
}

/**
 * What a read of the demo org gives: the components in the period (first moment included, last not), for everyone, or for one
 * person (components last changed by them, plus the components with no recorded person, which Salesforce cannot match).
 */
export function demoRead(now, { fromMs, toMs, personName } = {}) {
  const all = demoComponents(now).filter((c) => (!Number.isFinite(fromMs) || c.ms >= fromMs) && (!Number.isFinite(toMs) || c.ms < toMs));
  const components = personName ? all.filter((c) => !c.whoKnown || c.who === personName) : all;
  const kinds = demoKinds(components);
  return { components, kinds, apiVersion: DEMO_ORG.apiVersion, versionListFailed: false, orgNs: "", cancelled: false };
}
