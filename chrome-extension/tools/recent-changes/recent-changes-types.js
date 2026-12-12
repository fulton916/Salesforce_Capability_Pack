// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The kinds of component this page reads, and how each one's name in a package.xml is built. Pure: no browser, no network.
//
// Why this file matters: a package.xml with one wrong member makes a retrieve or deploy fail, or worse, quietly skip it.
// So a member is written only when its name is built by a rule that was compared with Salesforce's own list of
// metadata (`sf org list metadata`, and a real read-only retrieve), or when Salesforce itself gives it: the Tooling API
// returns the exact metadata name in `FullName`, but only for ONE record per query, so that costs one read per
// component and is used only where no rule is safe (profiles, layouts with special characters, workflow items).
// When a name can be neither built nor read, the row says why and cannot be ticked. Rows are also refused when Salesforce
// holds the component but a retrieve cannot find it: objects not turned on in the org, hidden report folders, layouts made by
// approval processes, installed packages.

/** "ns__Name", or just the name when there is no namespace. */
export const nsName = (ns, name) => (ns ? `${ns}__${name}` : name);

/** A Salesforce Id (15 or 18 letters and digits, at least one digit). The Tooling API puts an object's Id, not its name, in TableEnumOrId
 *  for custom objects (01I...) and for some other kinds of object. An object name with 15 or 18 letters and digits and no underscore is
 *  rare; mistaking one for an Id only makes its rows impossible to tick. */
export const isObjectId = (v) => typeof v === "string" && /^(?=.*\d)[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/.test(v);


/** Characters that keep their own shape in a layout name in a package.xml. A layout name with any other character is not built
 *  by a rule: its exact name is read from Salesforce (FullName), or the row cannot be ticked. */
export const LAYOUT_SAFE = /^[A-Za-z0-9 ]+$/;

/**
 * One kind of component.
 *  id        stable key
 *  label     plain name for the group on the page
 *  meta      the `<name>` in package.xml
 *  api       "tooling" or "data"
 *  from      object to read
 *  fields    fields to select (the namespace field, LastModifiedDate and LastModifiedBy.Name are added; `noWho` kinds have no changed-by)
 *  where     extra fixed condition
 *  ns        the field holding the namespace prefix (default NamespacePrefix, "Definition.NamespacePrefix" for flows); false when there is none
 *  objRef(r) the object this component belongs to, as written in the record (API name, or an Id the reader looks up), or undefined
 *  optionalObject  the component may have no object (a global quick action)
 *  ownId     the record's own Id is an object's Id (custom objects)
 *  dotted    the member is Object.Name
 *  folderOf(r) the Id of the folder (email templates, reports, dashboards): the member is Folder/Name
 *  name(r)   the component's own API name (without namespace)
 *  title(r, c, obj) what people call it
 *  member(r, c, obj) a rule of its own: a string, or {why} when it cannot be built, or {fullName: true}
 *  fullName  the exact name is read from Salesforce, one read for each component; fullNameIfNoName does it only when there is no name
 *  listedOk(obj) an object the org's object list does not hold, yet its components are known to come back (Activity)
 *  unlisted(r) the object need not be in the org's list of objects (layouts: 5 of 5 layouts of objects missing from that list came back in a retrieve)
 *  noWho     Salesforce records no changed-by for this kind (Lightning pages)
 *  flow      versions are grouped into one component by the flow's name
 */
const entity = (r) => r.EntityDefinition?.QualifiedApiName || "";

export const TYPES = [
  // ---- code ----
  { id: "apexClass", label: "Apex classes", meta: "ApexClass", api: "tooling", from: "ApexClass", fields: "Name", name: (r) => r.Name, title: (r) => r.Name },
  { id: "apexTrigger", label: "Apex triggers", meta: "ApexTrigger", api: "tooling", from: "ApexTrigger", fields: "Name", name: (r) => r.Name, title: (r) => r.Name },
  { id: "lwc", label: "Lightning web components", meta: "LightningComponentBundle", api: "tooling", from: "LightningComponentBundle", fields: "DeveloperName, MasterLabel", name: (r) => r.DeveloperName, title: (r) => r.MasterLabel },
  { id: "aura", label: "Aura components", meta: "AuraDefinitionBundle", api: "tooling", from: "AuraDefinitionBundle", fields: "DeveloperName, MasterLabel", name: (r) => r.DeveloperName, title: (r) => r.MasterLabel },
  { id: "apexPage", label: "Visualforce pages", meta: "ApexPage", api: "tooling", from: "ApexPage", fields: "Name, MasterLabel", name: (r) => r.Name, title: (r) => r.MasterLabel },
  { id: "apexComponent", label: "Visualforce components", meta: "ApexComponent", api: "tooling", from: "ApexComponent", fields: "Name, MasterLabel", name: (r) => r.Name, title: (r) => r.MasterLabel },
  { id: "staticResource", label: "Static resources", meta: "StaticResource", api: "tooling", from: "StaticResource", fields: "Name", name: (r) => r.Name, title: (r) => r.Name },
  { id: "apexTestSuite", label: "Apex test suites", meta: "ApexTestSuite", api: "tooling", from: "ApexTestSuite", fields: "TestSuiteName", ns: false, name: (r) => r.TestSuiteName, title: (r) => r.TestSuiteName },

  // ---- objects and what is on them ----
  { id: "customObject", label: "Custom objects", meta: "CustomObject", api: "tooling", from: "CustomObject", fields: "DeveloperName", ownId: true, name: (r) => r.DeveloperName, title: (r, c) => c.objectLabel(r.Id) || r.DeveloperName,
    // only the endings Salesforce's own list showed for custom objects, and one that a retrieve was seen to give (kav, a Knowledge article type)
    member: (r, c) => {
      const api = c.objectApi(r.Id);
      if (!api) return { why: "Could not look up this object's API name." };
      if (/__hd$/.test(api)) return { why: "It is history data that Salesforce makes itself; a retrieve did not give such an object (0 of 1 tried)." };
      return /__(c|mdt|e|b|x|kav)$/.test(api) ? api : { why: "The ending of this object's API name is not one this page has compared with Salesforce's own list, so its name is not checked." };
    } },
  { id: "customField", label: "Custom fields", meta: "CustomField", api: "tooling", from: "CustomField", fields: "DeveloperName, TableEnumOrId, EntityDefinition.QualifiedApiName", objRef: (r) => entity(r) || r.TableEnumOrId, name: (r) => `${r.DeveloperName}__c`, title: (r, c, obj) => c.fieldLabel(obj, nsName(r.NamespacePrefix, `${r.DeveloperName}__c`)) || `${r.DeveloperName}__c`, dotted: true,
    // Task and Event custom fields belong to "Activity": a describe of Activity finds nothing, yet 3 of 3 (one org) and 71 of 72 (another; the one that
    // did not come back was a deleted field) came back as CustomField Activity.Name__c
    listedOk: (o) => o === "Activity",
    refuse: (r) => (/_del\d*$/.test(r.DeveloperName || "") ? "Salesforce renames a deleted field with _del at the end and keeps it for a while; it is no longer a field a package.xml can hold." : "") },
  { id: "validationRule", label: "Validation rules", meta: "ValidationRule", api: "tooling", from: "ValidationRule", fields: "ValidationName, EntityDefinition.QualifiedApiName", objRef: entity, name: (r) => r.ValidationName, title: (r) => r.ValidationName, dotted: true },
  { id: "recordType", label: "Record types", meta: "RecordType", api: "data", from: "RecordType", fields: "Name, DeveloperName, SobjectType", objRef: (r) => r.SobjectType, name: (r) => r.DeveloperName, title: (r) => r.Name, dotted: true },
  { id: "layout", label: "Page layouts", meta: "Layout", api: "tooling", from: "Layout", fields: "Name, TableEnumOrId, EntityDefinition.QualifiedApiName", objRef: (r) => entity(r) || r.TableEnumOrId, name: (r) => r.Name, title: (r) => r.Name,
    // object API name, a dash, the layout name; any character other than letters, digits and spaces is encoded by Salesforce in a way
    // this page does not guess, so then Salesforce is asked for the exact name. A layout whose object this page cannot name (it is no object
    // the org lists: Global, Close Case and User Profile are such, and so are the layouts of features that are not turned on) is also
    // asked for its exact name: Salesforce answers with it only when a retrieve can give the layout, and with "Cannot retrieve layout from
    // object" when it cannot (checked in two orgs: every layout it named came back in a retrieve, none of the others did).
    unlisted: () => true,
    member: (r, c, obj) => {
      if (!entity(r)) return { fullName: true };
      // made by an approval process; Salesforce holds it but a retrieve says "cannot be found" (0 of 3 came back in two orgs)
      if (/^Approval Page Layout/.test(r.Name)) return { why: "An approval process made this layout; a retrieve did not give such a layout (0 of 3 tried)." };
      return LAYOUT_SAFE.test(nsName(r.NamespacePrefix, r.Name)) ? `${obj}-${nsName(r.NamespacePrefix, r.Name)}` : { fullName: true };
    } },
  { id: "compactLayout", label: "Compact layouts", meta: "CompactLayout", api: "tooling", from: "CompactLayout", fields: "DeveloperName, MasterLabel, SobjectType", objRef: (r) => r.SobjectType, name: (r) => r.DeveloperName, title: (r) => r.MasterLabel, dotted: true },
  { id: "fieldSet", label: "Field sets", meta: "FieldSet", api: "tooling", from: "FieldSet", fields: "DeveloperName, MasterLabel, EntityDefinition.QualifiedApiName, EntityDefinition.IsCustomizable", objRef: entity, name: (r) => r.DeveloperName, title: (r) => r.MasterLabel, dotted: true,
    refuse: (r) => (r.EntityDefinition?.IsCustomizable === false ? "This object cannot be customized, so a retrieve does not give its field set." : "") },
  { id: "webLink", label: "Buttons and links", meta: "WebLink", api: "tooling", from: "WebLink", fields: "Name, MasterLabel, EntityDefinition.QualifiedApiName", objRef: entity, name: (r) => r.Name, title: (r) => r.MasterLabel || r.Name, dotted: true },
  { id: "businessProcess", label: "Business processes", meta: "BusinessProcess", api: "tooling", from: "BusinessProcess", fields: "Name, EntityDefinition.QualifiedApiName", objRef: entity, name: (r) => r.Name, title: (r) => r.Name, dotted: true },
  { id: "quickAction", label: "Quick actions", meta: "QuickAction", api: "tooling", from: "QuickActionDefinition", fields: "DeveloperName, MasterLabel, SobjectType", objRef: (r) => (r.SobjectType && r.SobjectType !== "Global" ? r.SobjectType : undefined), optionalObject: true, name: (r) => r.DeveloperName, title: (r) => r.MasterLabel, dotted: true },
  { id: "globalValueSet", label: "Global picklists", meta: "GlobalValueSet", api: "tooling", from: "GlobalValueSet", fields: "DeveloperName, MasterLabel", name: (r) => r.DeveloperName, title: (r) => r.MasterLabel },

  // ---- Lightning ----
  { id: "flexiPage", label: "Lightning pages", meta: "FlexiPage", api: "tooling", from: "FlexiPage", fields: "DeveloperName, MasterLabel", noWho: true, name: (r) => r.DeveloperName, title: (r) => r.MasterLabel },
  { id: "customTab", label: "Custom tabs", meta: "CustomTab", api: "tooling", from: "CustomTab", fields: "DeveloperName, MasterLabel", name: (r) => r.DeveloperName, title: (r) => r.MasterLabel, fullNameIfNoName: true },
  { id: "customApp", label: "Apps", meta: "CustomApplication", api: "tooling", from: "CustomApplication", fields: "DeveloperName, Label", name: (r) => r.DeveloperName, title: (r) => r.Label },

  // ---- automation ----
  { id: "flow", label: "Flows", meta: "Flow", api: "tooling", from: "Flow", fields: "Definition.DeveloperName, Definition.NamespacePrefix, VersionNumber, MasterLabel, Status, ProcessType", ns: "Definition.NamespacePrefix", flow: true, name: (r) => r.Definition?.DeveloperName || "", title: (r) => r.MasterLabel },
  { id: "workflowRule", label: "Workflow rules", meta: "WorkflowRule", api: "tooling", from: "WorkflowRule", fields: "Name, TableEnumOrId", objRef: (r) => r.TableEnumOrId, name: (r) => r.Name, title: (r) => r.Name, dotted: true, fullName: true },
  { id: "workflowAlert", label: "Email alerts (workflow)", meta: "WorkflowAlert", api: "tooling", from: "WorkflowAlert", fields: "DeveloperName, Description, EntityDefinition.QualifiedApiName", objRef: entity, name: (r) => r.DeveloperName, title: (r) => r.Description || r.DeveloperName, dotted: true },
  { id: "workflowFieldUpdate", label: "Field updates (workflow)", meta: "WorkflowFieldUpdate", api: "tooling", from: "WorkflowFieldUpdate", fields: "Name, EntityDefinition.QualifiedApiName", objRef: entity, name: (r) => r.Name, title: (r) => r.Name, dotted: true, fullName: true },
  { id: "workflowTask", label: "Tasks (workflow)", meta: "WorkflowTask", api: "tooling", from: "WorkflowTask", fields: "Subject, EntityDefinition.QualifiedApiName", objRef: entity, name: (r) => r.Subject, title: (r) => r.Subject, dotted: true, fullName: true },
  { id: "workflowOutbound", label: "Outbound messages (workflow)", meta: "WorkflowOutboundMessage", api: "tooling", from: "WorkflowOutboundMessage", fields: "Name, EntityDefinition.QualifiedApiName", objRef: entity, name: (r) => r.Name, title: (r) => r.Name, dotted: true, fullName: true },

  // ---- text, settings and integration ----
  { id: "customLabel", label: "Custom labels", meta: "CustomLabel", api: "tooling", from: "CustomLabel", fields: "Name, MasterLabel", name: (r) => r.Name, title: (r) => r.MasterLabel || r.Name },
  { id: "namedCredential", label: "Named credentials", meta: "NamedCredential", api: "tooling", from: "NamedCredential", fields: "DeveloperName, MasterLabel", name: (r) => r.DeveloperName, title: (r) => r.MasterLabel },
  { id: "remoteSite", label: "Remote site settings", meta: "RemoteSiteSetting", api: "tooling", from: "RemoteProxy", fields: "SiteName", name: (r) => r.SiteName, title: (r) => r.SiteName },

  // ---- people and access ----
  { id: "permissionSet", label: "Permission sets", meta: "PermissionSet", api: "data", from: "PermissionSet", fields: "Name, Label", where: "IsOwnedByProfile = false AND Type = 'Regular'", name: (r) => r.Name, title: (r) => r.Label },
  { id: "permissionSetGroup", label: "Permission set groups", meta: "PermissionSetGroup", api: "data", from: "PermissionSetGroup", fields: "DeveloperName, MasterLabel", name: (r) => r.DeveloperName, title: (r) => r.MasterLabel },
  { id: "profile", label: "Profiles", meta: "Profile", api: "tooling", from: "Profile", fields: "Name", ns: false, name: (r) => r.Name, title: (r) => r.Name, fullName: true },
  { id: "customPermission", label: "Custom permissions", meta: "CustomPermission", api: "data", from: "CustomPermission", fields: "DeveloperName, MasterLabel", name: (r) => r.DeveloperName, title: (r) => r.MasterLabel },
  { id: "role", label: "Roles", meta: "Role", api: "data", from: "UserRole", fields: "DeveloperName, Name", ns: false, name: (r) => r.DeveloperName, title: (r) => r.Name },
  { id: "queue", label: "Queues", meta: "Queue", api: "data", from: "Group", fields: "DeveloperName, Name", where: "Type = 'Queue'", ns: false, name: (r) => r.DeveloperName, title: (r) => r.Name },

  // ---- in folders ----
  { id: "emailTemplate", label: "Email templates", meta: "EmailTemplate", api: "data", from: "EmailTemplate", fields: "DeveloperName, Name, FolderId", folderOf: (r) => r.FolderId, name: (r) => r.DeveloperName, title: (r) => r.Name },
  { id: "report", label: "Reports", meta: "Report", api: "data", from: "Report", fields: "DeveloperName, Name, OwnerId", folderOf: (r) => r.OwnerId, name: (r) => r.DeveloperName, title: (r) => r.Name },
  { id: "dashboard", label: "Dashboards", meta: "Dashboard", api: "data", from: "Dashboard", fields: "DeveloperName, Title, FolderId", folderOf: (r) => r.FolderId, name: (r) => r.DeveloperName, title: (r) => r.Title },
];

/** Kinds of component this page does not read, and why. The page lists them so nobody takes "nothing listed" for "nothing changed". */
export const NOT_COVERED = [
  { label: "Standard fields and standard objects", why: "This page reads custom fields and custom objects. A change to a standard field or object (for example a new label) is not listed." },
  { label: "Custom metadata records, custom settings values, list views, sharing rules, assignment and escalation rules, approval processes, translations and org settings", why: "This page did not find a changed date it can read for these (not every one was tried), so they are not listed." },
  { label: "Components deleted in the period", why: "Salesforce no longer holds them, so they cannot be listed. A deleted custom field can still be listed for a while, marked as deleted and not tickable." },
  { label: "Experience Cloud sites, Data Cloud, AI and chatbot components, and the other kinds Salesforce adds with each release", why: "Not read by this page yet. A kind is only covered when its member names were compared with Salesforce's own list." },
];

/** Shown on a component in a folder Salesforce calls hidden (a folder not shared with anyone). A retrieve gave 856 of 891 reports and 152 of 158 dashboards of such folders in one org, 5 of 29 and 2 of 4 in another, and all 3 email templates. */
export const HIDDEN_FOLDER_WARN = "In a folder that is not shared with anyone. A retrieve gives only what the person retrieving may see, so this may be left out of the result if you cannot see that folder.";
export const NOT_LISTED_WHY = "The org's list of objects does not hold the object this belongs to (a describe of it finds nothing), so this page cannot check the name. Fields of such objects did not come back in a retrieve (0 of 24 tried in two orgs).";
export const UNNAMED_OBJECT_WHY = "Could not look up the object this belongs to.";
/** Shown on a report in Unfiled Public (still offered for ticking: whether the person may run it cannot be read reliably). */
export const UNFILED_REPORT_WARN = "In Unfiled Public. A retrieve gives only the reports the person retrieving may run, so this one may be missing from the result.";
export const UNNAMED_OBJECT_GROUP = { id: "unnamedObject", label: "Fields of objects Salesforce does not name to this page" };
// The command is its own constant so the page can show it as <code> (never with backquotes); the note itself is plain text with the command in it.
export const UNNAMED_OBJECT_COMMAND = "sf org list metadata --metadata-type CustomField --target-org <alias>";
export const UNNAMED_OBJECT_GROUP_NOTE = `These custom fields belong to objects that Salesforce gives this page no name for (the object lists it can read do not hold them). This page cannot look up the names of these fields, so it does not offer them. Most of them can still be retrieved: to get their names, run ${UNNAMED_OBJECT_COMMAND} and add the ones you need by hand. They are listed here, apart, so they do not bury the rest.`;

export const typeById = (id) => TYPES.find((t) => t.id === id);

/**
 * Build the component for one record of `spec`.
 * `c` is the lookup context: { orgNs, objectApi(idOrName), objectLabel(id), fieldLabel(obj, apiName), folder(id) }.
 * Returns { label, name, object, member, why, installed, own, needsFullName }.
 */
export function buildComponent(spec, r, c) {
  const nsField = spec.ns === false ? null : spec.ns || "NamespacePrefix";
  const ns = nsField ? (nsField.includes(".") ? nsField.split(".").reduce((o, k) => o?.[k], r) : r[nsField]) || "" : "";
  const raw = spec.objRef ? spec.objRef(r) : undefined;
  const obj = raw ? (isObjectId(raw) ? c.objectApi(raw) : raw) : "";
  const name = spec.name(r) || "";
  const out = { unnamedObject: false, warn: "", label: spec.title ? spec.title(r, c, obj) || name : name, name: nsName(ns, name), object: obj || "", member: null, why: "", installed: false, own: false, unsure: false, needsFullName: false };
  // Components that belong to a package
  if (ns) {
    if (c.orgNs === undefined || c.orgNs === null) { out.unsure = true; out.why = "This org's own namespace could not be read, so whether this belongs to an installed package is not known."; }
    else if (ns === c.orgNs) out.own = true;
    else out.installed = true;
  }
  if (!name) {
    if (spec.fullNameIfNoName) out.needsFullName = true;
    else out.why = out.why || "This record has no name.";
    return out;
  }
  const refused = spec.refuse ? spec.refuse(r, c, obj) : "";
  if (refused) { out.why = out.why || refused; return out; }
  if (spec.objRef && !spec.optionalObject && !obj && !spec.fullName && !(spec.member)) {
    out.why = out.why || UNNAMED_OBJECT_WHY;
    // the record names its object by an Id that Salesforce gives no object for: listed apart (see UNNAMED_OBJECT_GROUP_NOTE)
    if (raw && isObjectId(raw)) out.unnamedObject = true;
    return out;
  }
  if (obj && /__hd$/.test(obj)) { out.why = out.why || "It belongs to an object Salesforce makes itself (history data); a retrieve did not give such a component (0 of 2 tried)."; return out; }
  // Salesforce holds components of objects the org's object list does not hold (a field of Goal or Metric, say); those did not come back in a retrieve
  if (obj && spec.objRef && c.objectInOrg && !(spec.unlisted && spec.unlisted(r)) && !(spec.listedOk && spec.listedOk(obj))) {
    const there = c.objectInOrg(obj);
    if (there === false) { out.why = out.why || NOT_LISTED_WHY; return out; }
    if (there === undefined) { out.why = out.why || "Whether this org has the object it belongs to could not be checked, so it is not offered."; return out; }
  }
  // How the name is made: asked of Salesforce, or built by the kind's rule
  if (spec.fullName) { out.needsFullName = true; return out; }
  let member = null;
  if (spec.member) member = spec.member(r, c, obj);
  else if (spec.folderOf) member = folderMember(spec, r, c);
  else if (spec.dotted) member = obj ? `${obj}.${nsName(ns, name)}` : (spec.optionalObject ? nsName(ns, name) : { why: "Could not look up the object this belongs to." });
  else member = nsName(ns, name);
  if (member && typeof member === "object") {
    if (member.fullName) out.needsFullName = true;
    else out.why = out.why || member.why;
    member = null;
  }
  out.member = member;
  // A retrieve returns only what the person retrieving may see. In Unfiled Public (reports) and in a folder that is not shared (any kind
  // held in folders) that is not known from here, so the row is offered with a note.
  if (out.member && spec.folderOf) {
    if (spec.id === "report" && c.folder(spec.folderOf(r)) === "unfiled$public") out.warn = UNFILED_REPORT_WARN;
    else if (c.folderHidden && c.folderHidden(spec.folderOf(r))) out.warn = HIDDEN_FOLDER_WARN;
  }
  return out;
}

function folderMember(spec, r, c) {
  const f = c.folder(spec.folderOf(r));
  if (f === undefined) return { why: "Could not look up the folder this is in." };
  if (f === "private") return { why: "It is in a private folder (one person's own). This page found no name a package.xml accepts for such a component: no name form that was tried came back in a retrieve." };
  if (f === "nameless") return { why: "The folder it is in has no API name." };
  if (f === "namespaced") return { why: "It is in a folder of an installed package; how a package.xml writes that name was not checked." };
  return `${f}/${r.DeveloperName}`;
}
