// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The one list of tools. The toolbar menu (menu.js) and the Settings page (settings.js) both read it.
// The order here is the default order of the menu (people can change their own order in Settings).
// To add a tool: add an entry here and ship its page. `id` is the tool's folder name under tools/;
// it is what the Settings page remembers, so never rename one.
// An entry may carry `group: "developer"`: it then shows (in the menu, under its own heading, and in
// Settings) only after the person turns on "Show developer tools in the menu". Entries without `group`
// are the main tools, as before. See "Adding a tool" in CLAUDE.md for every place a new tool is registered.
export const TOOLS = [
  {
    id: "compare-groups",
    page: "tools/compare-groups/compare-groups.html",
    title: "Compare profiles, permission sets or groups",
    description: "See what one permission set group, permission set or profile gives, or how two of the same kind differ",
  },
  {
    id: "user-access",
    page: "tools/user-access/user-access.html",
    title: "User access summary and comparison",
    description: "See what a user can access, compare two users or the same person in two orgs (also their email and calendar connection)",
  },
  {
    id: "what-broke",
    page: "tools/what-broke/what-broke.html",
    title: "What broke since yesterday?",
    description: "See in plain words what failed in this org and what needs attention now: flows, background jobs, data loads, deployments, failed sign-ins, approvals waiting on inactive people, limits and quiet integrations",
  },
  {
    id: "hierarchy",
    page: "tools/hierarchy/hierarchy.html",
    title: "Territory & role hierarchy",
    description: "See the whole territory or role tree; export it for Excel",
  },
  {
    id: "go-live-check",
    page: "tools/go-live-check/go-live-check.html",
    title: "Did everything reach production?",
    description: "After a go-live, compare two orgs and list the flows, validation rules, scheduled jobs and custom fields that did not arrive or arrived switched off",
  },
  {
    id: "record-access",
    page: "tools/record-access/record-access.html",
    title: "Why can a user see this record?",
    description: "Explain who can see the record open in this tab, and why",
    // Needs the record open in this tab: its Id goes in the address of the page.
    needsRecord: true,
    noRecordDescription: "Open a record first, then explain who can see it and why",
  },
  {
    id: "record-fields",
    page: "tools/record-fields/record-fields.html",
    title: "All fields of this record",
    description: "See every field of the record open in this tab, including those not on the page layout, with labels, values and API names",
    // Starts from the record open in this tab: its Id goes in the address of the page (an Id or address can also be pasted there).
    needsRecord: true,
    noRecordDescription: "Open a record first, or paste a record Id on the page, to see all its fields",
  },
  {
    id: "flow-usage",
    page: "tools/flow-usage/flow-usage.html",
    title: "Where is it used?",
    description: "Find the flows, Apex, page layouts, validation rules and other places that use an object, a field or a record Id",
    context: true, // the page can start from the object or field of the Salesforce page that is open
  },
  {
    id: "field-list",
    page: "tools/field-list/field-list.html",
    title: "Field list for Excel",
    description: "Pick one or more objects and get every field with its type, description, help text, required setting, picklist values and last change; search, filter and download for Excel",
    context: true, // the page can start from the object of the Salesforce page that is open
  },
  {
    id: "who-grants",
    page: "tools/who-grants/who-grants.html",
    title: "Where does a user get this permission?",
    description: "Find every profile, permission set and group that gives a user one permission",
  },
  {
    id: "field-visibility",
    page: "tools/field-visibility/field-visibility.html",
    title: "Why can't this user see this field?",
    description: "Pick a user, an object, a record type and a field, and find the one thing that hides it: object access, field access, record type, page layout or Lightning page",
  },
  {
    id: "who-has",
    page: "tools/who-has/who-has.html",
    title: "Who has this permission?",
    description: "List every active user who has one permission, and how each one gets it",
  },
  {
    id: "login-check",
    page: "tools/login-check/login-check.html",
    title: "Why can't this user log in?",
    description: "Find out why a user cannot sign in (inactive, frozen, locked, login hours, IP address, verification) and what to do",
  },
  {
    id: "leaver-check",
    page: "tools/leaver-check/leaver-check.html",
    title: "What breaks if this person leaves?",
    description: "Before you deactivate someone, list what stops working (scheduled jobs, dashboards, integrations, approvals) and what needs a new owner",
  },
  {
    id: "email-check",
    page: "tools/email-check/email-check.html",
    title: "Will this email be delivered?",
    description: "Find the sender addresses Salesforce will not send from because their domain is not verified, and the flows and email alerts that use them",
  },
  {
    id: "audit-trail",
    page: "tools/audit-trail/audit-trail.html",
    title: "Search the Setup Audit Trail",
    description: "Find who changed what in Setup, without downloading a file",
  },
  {
    id: "case-routing",
    page: "tools/case-routing/case-routing.html",
    title: "Why does this case have this owner?",
    description: "Find out why a case went to its owner or queue: owner history, assignment rule, flows and Omni-Channel",
    // Starts from the case open in this tab: its Id goes in the address of the page (a case number can also be typed there).
    needsRecord: true,
    noRecordDescription: "Open a case first, or type a case number on the page, to see why it has its owner",
  },
  {
    id: "eac",
    page: "tools/eac/eac.html",
    title: "Einstein Activity Capture (email and calendar)",
    description: "See who is in each configuration and who is not connected; prepare adds, moves and removes for Salesforce Inspector, or add users to a configuration from the page when changes are allowed",
  },
  {
    id: "page-details",
    page: "tools/page-details/page-details.html",
    title: "Page details for a ticket",
    description: "Copy who you are, which org and which page, to paste into a ticket",
    withPageAddress: true,
  },
  {
    id: "error-tracer",
    page: "tools/error-tracer/error-tracer.html",
    title: "Error Tracer: read a debug log",
    description: "See what failed, where and for which user, from a debug log",
  },
  {
    id: "query",
    page: "tools/query/query.html",
    title: "Run a query (SOQL)",
    description: "Write a query with help, see the rows, and get them into Excel",
    group: "developer",
    context: true, // the page can start from the object of the Salesforce page that is open
  },
  {
    id: "import-records",
    page: "tools/import-records/import-records.html",
    title: "Import or update records",
    description: "Correct existing records or create new ones from an Excel sheet or a CSV file: match columns to fields, check every row, preview, save, and see what happened to each row",
    group: "developer",
  },
  {
    id: "recent-changes",
    page: "tools/recent-changes/recent-changes.html",
    title: "What changed recently, with package.xml",
    description: "List the components changed in a period (and by whom), tick the ones you want, and copy a package.xml with their names",
    group: "developer",
  },
  {
    id: "flow-check",
    page: "tools/flow-check/flow-check.html",
    title: "Check a flow for common problems",
    description: "Find risky steps in one flow or in all active flows: records changed inside a loop, steps with no path for errors, record Ids typed in, old API versions and missing descriptions",
    group: "developer",
  },
  {
    id: "compare-component",
    page: "tools/compare-component/compare-component.html",
    title: "Compare one flow, class or rule between two orgs",
    description: "Is it the same in production? Pick one Apex class, trigger, flow or validation rule and see the two versions side by side, with the changed lines marked and a copy for a ticket",
    group: "developer",
  },
];
