// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The one list of tools. The toolbar menu (menu.js) and the Settings page (settings.js) both read it.
// The order here is the default order of the menu (people can change their own order in Settings): the
// main tools in three sections (SECTIONS, each tool's `section`), then the developer tools. Page details and
// Error Tracer sit in "Problems and tickets".
// `description` and `noRecordDescription` are one short line (12 words or fewer, plain words). `keywords` is
// an optional string of plain words people may type in the menu's filter box; nothing else reads it.
// To add a tool: add an entry here and ship its page. `id` is the tool's folder name under tools/;
// it is what the Settings page remembers, so never rename one.
// An entry may carry `group: "developer"`: it then shows (in the menu, under its own heading, and in
// Settings) only after the person turns on "Show developer tools in the menu". Entries without `group`
// are the main tools, as before. See "Adding a tool" in CLAUDE.md for every place a new tool is registered.
export const SECTIONS = [
  { id: "access", label: "Who can see or do what" },
  { id: "problems", label: "Problems and tickets" },
  { id: "setup", label: "Records, fields and setup" },
];

export const TOOLS = [
  {
    id: "record-access",
    page: "tools/record-access/record-access.html",
    title: "Why can a user see this record?",
    section: "access",
    description: "Explain who can see the record open in this tab, and why",
    keywords: "sharing visibility record",
    // Needs the record open in this tab: its Id goes in the address of the page.
    needsRecord: true,
    noRecordDescription: "Open a record first, or paste its Id on the page.",
  },
  {
    id: "who-grants",
    page: "tools/who-grants/who-grants.html",
    title: "Where does a user get this permission?",
    section: "access",
    description: "Find where a user gets one permission: profile, set or group.",
    keywords: "profile permission set group",
  },
  {
    id: "field-visibility",
    page: "tools/field-visibility/field-visibility.html",
    title: "Why can't this user see this field?",
    section: "access",
    description: "Find the one thing that hides a field from a user.",
    keywords: "field hidden layout record type",
  },
  {
    id: "who-has",
    page: "tools/who-has/who-has.html",
    title: "Who has this permission?",
    section: "access",
    description: "List every active user who has one permission, and how.",
    keywords: "permission audit users",
  },
  {
    id: "user-access",
    page: "tools/user-access/user-access.html",
    title: "User access summary and comparison",
    section: "access",
    description: "See what a user can access, or compare two users or orgs.",
    keywords: "permissions user compare",
  },
  {
    id: "compare-groups",
    page: "tools/compare-groups/compare-groups.html",
    title: "Compare profiles, permission sets or groups",
    section: "access",
    description: "See what a group, set or profile gives, or how two differ.",
    keywords: "permission set group profile psg",
  },
  {
    id: "login-check",
    page: "tools/login-check/login-check.html",
    title: "Why can't this user log in?",
    section: "access",
    description: "Find why a user cannot sign in, and what to do.",
    keywords: "login locked frozen inactive password",
  },
  {
    id: "what-broke",
    page: "tools/what-broke/what-broke.html",
    title: "What broke since yesterday?",
    section: "problems",
    description: "See what failed in this org and what needs attention now.",
    keywords: "errors failed flows jobs deployment",
  },
  {
    id: "error-tracer",
    page: "tools/error-tracer/error-tracer.html",
    title: "Why did this fail?",
    section: "problems",
    description: "Read a debug log: what failed, where, and for which user.",
    keywords: "error log apex debug",
  },
  {
    id: "case-routing",
    page: "tools/case-routing/case-routing.html",
    title: "Why does this case have this owner?",
    section: "problems",
    description: "Find out why a case went to its owner or queue.",
    keywords: "assignment rule queue omni-channel",
    // Starts from the case open in this tab: its Id goes in the address of the page (a case number can also be typed there).
    needsRecord: true,
    noRecordDescription: "Open a case first, or type its case number on the page.",
  },
  {
    id: "email-check",
    page: "tools/email-check/email-check.html",
    title: "Will this email be delivered?",
    section: "problems",
    description: "Find sender addresses Salesforce will not send from, and what uses them.",
    keywords: "email sender domain deliverability",
  },
  {
    id: "leaver-check",
    page: "tools/leaver-check/leaver-check.html",
    title: "What breaks if this person leaves?",
    section: "problems",
    description: "Before deactivating someone, see what stops working and needs a new owner.",
    keywords: "deactivate offboarding",
  },
  {
    id: "go-live-check",
    page: "tools/go-live-check/go-live-check.html",
    title: "Did everything reach production?",
    section: "problems",
    description: "After a go-live, list what is missing or switched off in production.",
    keywords: "deployment release compare orgs",
  },
  {
    id: "page-details",
    page: "tools/page-details/page-details.html",
    title: "Page details for a ticket",
    section: "problems",
    description: "Copy who you are, which org and which page, for a ticket.",
    keywords: "support ticket url",
    withPageAddress: true,
  },
  {
    id: "record-finder",
    page: "tools/record-finder/record-finder.html",
    title: "Record Finder",
    section: "setup",
    description: "Find a record from part of a name, number or phone.",
    keywords: "search find lookup phone number partial",
  },
  {
    id: "record-fields",
    page: "tools/record-fields/record-fields.html",
    title: "All fields of this record",
    section: "setup",
    description: "See every field of this record, even ones not on the layout.",
    keywords: "field values api names edit",
    // Starts from the record open in this tab: its Id goes in the address of the page (an Id or address can also be pasted there).
    needsRecord: true,
    noRecordDescription: "Open a record first, or paste its Id on the page.",
  },
  {
    id: "related-edit",
    page: "tools/related-edit/related-edit.html",
    title: "Edit a related list",
    section: "setup",
    description: "Change one related list of a record in place, then save together.",
    keywords: "related list contacts children edit bulk change table",
    // Starts from the record open in this tab: its Id goes in the address of the page (an Id or address can also be pasted there).
    needsRecord: true,
    noRecordDescription: "Open a record first, or paste its Id on the page.",
  },
  {
    id: "owner-change",
    page: "tools/owner-change/owner-change.html",
    title: "What happens if I change this account's owner?",
    section: "setup",
    description: "Before changing an account's owner: see what moves, stays or is removed.",
    keywords: "account owner transfer reassign team opportunity",
    // Starts from the account open in this tab: its Id goes in the address of the page (an Id or address can also be pasted there).
    needsRecord: true,
    noRecordDescription: "Open an account first, or paste its Id on the page.",
  },
  {
    id: "merge-check",
    page: "tools/merge-check/merge-check.html",
    title: "What happens if I merge these accounts?",
    section: "setup",
    description: "Before merging duplicate accounts: see what is lost, moved or refused.",
    keywords: "merge duplicate accounts dedupe combine",
    // Starts from the account open in this tab, which becomes the first of the accounts (Ids or addresses can also be pasted there).
    needsRecord: true,
    noRecordDescription: "Open an account first, or paste the Ids on the page.",
  },
  {
    id: "flow-usage",
    page: "tools/flow-usage/flow-usage.html",
    title: "Where is it used?",
    section: "setup",
    description: "Find the flows, Apex and layouts that use an object or field.",
    keywords: "where used dependency flow apex",
    context: true, // the page can start from the object or field of the Salesforce page that is open
  },
  {
    id: "field-list",
    page: "tools/field-list/field-list.html",
    title: "Field list for Excel",
    section: "setup",
    description: "Every field of one or more objects, ready for Excel.",
    keywords: "fields objects export documentation",
    context: true, // the page can start from the object of the Salesforce page that is open
  },
  {
    id: "stage-map",
    page: "tools/stage-map/stage-map.html",
    title: "Opportunity stage map",
    section: "setup",
    description: "Every stage, its probability, and which record types use it.",
    keywords: "opportunity stages sales process forecast category record type pipeline",
  },
  {
    id: "forecast-check",
    page: "tools/forecast-check/forecast-check.html",
    title: "Forecast setup check",
    section: "setup",
    description: "Find forecast gaps: missing managers, missing quotas, inactive users.",
    keywords: "forecasting quota manager hierarchy territory role",
  },
  {
    id: "audit-trail",
    page: "tools/audit-trail/audit-trail.html",
    title: "Search the Setup Audit Trail",
    section: "setup",
    description: "Find who changed what in Setup, without downloading a file.",
    keywords: "setup changes history",
  },
  {
    id: "hierarchy",
    page: "tools/hierarchy/hierarchy.html",
    title: "Territory & role hierarchy",
    section: "setup",
    description: "See the whole territory or role tree; export it for Excel.",
    keywords: "territory role tree",
  },
  {
    id: "territory-check",
    page: "tools/territory-check/territory-check.html",
    title: "Why is this account in this territory, or not?",
    section: "setup",
    description: "See which territory rule matched an account, or which line failed.",
    keywords: "territory assignment rule account",
    // Starts from the account open in this tab: its Id goes in the address of the page (an Id or link can also be pasted there).
    needsRecord: true,
    noRecordDescription: "Open an account first, or paste its Id on the page.",
  },
  {
    id: "eac",
    page: "tools/eac/eac.html",
    title: "Einstein Activity Capture (email and calendar)",
    section: "setup",
    description: "See who is connected to email and calendar sync, and add people.",
    keywords: "einstein activity capture sync",
  },
  {
    id: "query",
    page: "tools/query/query.html",
    title: "Run a query (SOQL)",
    description: "Write a query with help, see rows, get them into Excel.",
    keywords: "soql sql data",
    group: "developer",
    context: true, // the page can start from the object of the Salesforce page that is open
  },
  {
    id: "import-records",
    page: "tools/import-records/import-records.html",
    title: "Import or update records",
    description: "Update or create records from Excel or CSV, after a preview.",
    keywords: "data loader upload csv",
    group: "developer",
  },
  {
    id: "recent-changes",
    page: "tools/recent-changes/recent-changes.html",
    title: "What changed recently, with package.xml",
    description: "List what changed in a period and by whom; copy a package.xml.",
    keywords: "deployment metadata changes",
    group: "developer",
  },
  {
    id: "flow-check",
    page: "tools/flow-check/flow-check.html",
    title: "Check a flow for common problems",
    description: "Find risky steps in one flow or all active flows.",
    keywords: "flow lint problems loop",
    group: "developer",
  },
  {
    id: "compare-component",
    page: "tools/compare-component/compare-component.html",
    title: "Compare one flow, class or rule between two orgs",
    description: "See one flow, class or rule side by side in two orgs.",
    keywords: "diff apex trigger validation",
    group: "developer",
  },
];
