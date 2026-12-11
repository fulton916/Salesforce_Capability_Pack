// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Made-up facts for "Will this email be delivered?" (`?demo=1`, and the tests). Every name, address and Id here is invented
// (example-*.com style); nothing comes from a real org. Pure.
//
// The made-up org has: a verified domain (an active DKIM key), a subdomain under a wildcard key only ("Could not tell": Salesforce
// does not say whether that counts), a domain with only a "Unified Messaging" key ("Could not tell"), a domain verified only by an
// Authorized Email Domain entry, an unverified domain used by a flow and an email alert, a subdomain of a verified domain, a
// public provider, a domain whose DKIM key is not active, a domain whose authorized entry is not verified, a flow whose sender
// is decided when it runs, a scheduled flow with no sender, a flow that could not be looked into and an alert that could not.

import { FACTS_SCHEMA } from "./email-check-logic.js";

export const DEMO_VARIANTS = [
  { id: "all", label: "Every list could be read" },
  { id: "unreadable", label: "The DKIM keys and authorized domains could not be read" },
  { id: "nostatus", label: "The DKIM key Status column is missing in this org" },
];

const flow = (apiName, label) => ({ key: `|${apiName}`, label, apiName, namespace: "" });
const address = (a) => ({ kind: "address", address: a, domain: a.split("@")[1] });
const runtime = (why, detail = "") => ({ kind: "runtime", why, detail });

/** The made-up facts. `variant` is one of DEMO_VARIANTS ids. */
export function demoFacts({ variant = "all", now = new Date() } = {}) {
  const unreadable = variant === "unreadable";
  const noStatus = variant === "nostatus";
  const bad = (what) => ({ state: "unreadable", raw: `${what}: INSUFFICIENT_ACCESS: You do not have access to this object. (made-up error text)` });

  const flows = {
    state: "read", total: 6, activeCount: 6, readCount: 5, stopped: false,
    steps: [
      { flow: flow("Send_Welcome_Email", "Send welcome email"), step: "Email the new customer", action: "emailSimple", sender: address("help@example-unverified.org") },
      { flow: flow("Send_Welcome_Email", "Send welcome email"), step: "Email the account owner", action: "emailSimple", sender: address("help@example-unverified.org") },
      { flow: flow("Notify_Owner", "Notify the record owner"), step: "Send the notice", action: "emailSimple", sender: address("noreply@example-verified.com") },
      { flow: flow("Quote_Reminder", "Quote reminder"), step: "Remind the customer", action: "emailSimple", sender: runtime("reference", "varFromAddress") },
      { flow: flow("Daily_Digest", "Daily digest"), step: "Send the digest", action: "emailSimple", sender: runtime("automated") },
      { flow: flow("Order_Updates", "Order updates"), step: "Tell the customer", action: "sendEmailMessage", sender: { kind: "record", id: "35a000000000001AAA" } },
      { flow: flow("Order_Updates", "Order updates"), step: "Tell the warehouse", action: "emailSimple", sender: runtime("person") },
      { flow: flow("Partner_Notice", "Partner notice"), step: "Email the partner", action: "emailSimple", sender: address("partners@mail.example-verified.com") },
    ],
    alertCalls: [{ flow: flow("Case_Escalation", "Case escalation"), step: "Escalation alert", alert: "Account.Unverified_Alert" }],
    unread: [{ flow: flow("Packaged_Flow", "Packaged flow"), plain: "This flow comes from an installed package, and Salesforce does not let us look inside it.", raw: "", stopped: false }],
  };
  flows.readCount = 5;

  return {
    schema: FACTS_SCHEMA, readAt: now.toISOString(), apiVersion: "68.0", stopped: false,
    keys: unreadable ? bad("EmailDomainKey") : {
      state: "read", missingColumns: noStatus ? ["Status"] : [],
      rows: [
        { id: "09P000000000001AAA", domain: "example-verified.com", match: "DomainOnly", pattern: "example-verified.com", isActive: true, status: "Active", platform: "Salesforce Messaging" },
        { id: "09P000000000002AAA", domain: "example-wide.com", match: "DomainAndSubdomains", pattern: "*.example-wide.com,example-wide.com", isActive: true, status: "Active", platform: "Salesforce Messaging" },
        { id: "09P000000000003AAA", domain: "example-inactive.net", match: "DomainOnly", pattern: "example-inactive.net", isActive: false, status: "Inactive", platform: "Salesforce Messaging" },
        { id: "09P000000000004AAA", domain: "example-unified.com", match: "DomainOnly", pattern: "example-unified.com", isActive: true, status: "Active", platform: "Unified Messaging" },
      ].map((r) => (noStatus ? { ...r, status: "" } : r)),
    },
    authorized: unreadable ? bad("AuthorizedEmailDomain") : {
      state: "read",
      rows: [
        { domain: "example-auth.com", ownershipVerified: true, verificationRequired: false },
        { domain: "example-pending.org", ownershipVerified: false, verificationRequired: true },
      ],
    },
    owas: {
      state: "read",
      rows: [
        { id: "0D2000000000001AAA", address: "noreply@example-verified.com", isVerified: true },
        { id: "0D2000000000002AAA", address: "help@example-unverified.org", isVerified: true },
        { id: "0D2000000000003AAA", address: "info@example-inactive.net", isVerified: false },
        { id: "0D2000000000004AAA", address: "team@gmail.com", isVerified: true },
        { id: "0D2000000000005AAA", address: "billing@example-auth.com", isVerified: true },
        { id: "0D2000000000006AAA", address: "sales@example-auth.com", isVerified: false },
        { id: "0D2000000000007AAA", address: "news@example-unified.com", isVerified: true },
      ],
    },
    users: {
      state: "read", total: 165, counted: 160, skipped: 5, noAddress: 0,
      domains: { "example-verified.com": 120, "example-unverified.org": 6, "gmail.com": 3, "mail.example-verified.com": 4, "example-wide.com": 20, "sub.example-wide.com": 5, "example-pending.org": 2 },
      addresses: ["avery.singh@example-verified.com", "kim.lee@example-unverified.org", "sam.ortiz@example-unverified.org"],
    },
    senderRecords: { state: "read", rows: [{ id: "35a000000000001AAA", username: "info", keyId: "09P000000000003AAA" }] },
    alerts: {
      state: "read",
      rows: [
        { id: "01W000000000001AAA", fullName: "Account.Unverified_Alert", senderType: "OrgWideEmailAddress", managed: false, namespace: "", address: "help@example-unverified.org", meta: "read", raw: "" },
        { id: "01W000000000002AAA", fullName: "Case.Verified_Alert", senderType: "OrgWideEmailAddress", managed: false, namespace: "", address: "noreply@example-verified.com", meta: "read", raw: "" },
        { id: "01W000000000003AAA", fullName: "Opportunity.Owner_Alert", senderType: "CurrentUser", managed: false, namespace: "", address: undefined, meta: "skipped", raw: "" },
        { id: "01W000000000004AAA", fullName: "Lead.Package_Alert", senderType: "OrgWideEmailAddress", managed: true, namespace: "pkg", address: undefined, meta: "unreadable", raw: "No access to this alert's settings (made-up error text)." },
      ],
    },
    flows,
    settings: { state: "read", found: false, key: "", value: null, dkimSwitch: true, apiVersion: "68.0" },
    limits: { state: "read", rows: [{ name: "SingleEmail", max: 5000, remaining: 4980 }, { name: "MassEmail", max: 5000, remaining: 5000 }, { name: "DailyWorkflowEmails", max: 2000000, remaining: 1999000 }] },
    timings: null,
  };
}
