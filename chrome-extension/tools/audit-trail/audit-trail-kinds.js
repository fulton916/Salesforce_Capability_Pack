// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Search the Setup Audit Trail: plain names for Salesforce's codes ("createdinteractiondefversion" -> "Flow version
// created"). Pure. A fixed table, looked up by code in any case. A code that is not in the table is only split into
// words and capitalised: its meaning is never guessed (for example setupObjectChangedSkipValue).

export const NO_KIND = "No kind of change recorded";

const TABLE = new Map();
const add = (code, name) => TABLE.set(code.toLowerCase(), name);

// Flows: each saved version and each flow, in the four steps Salesforce writes.
for (const [verb, word] of [["created", "created"], ["activated", "activated"], ["deactivated", "deactivated"], ["deleted", "deleted"]]) {
  add(`${verb}interactiondefversion`, `Flow version ${word}`);
  add(`${verb}interactiondefinition`, `Flow ${word}`);
}
// The texts say 'Activated "System Mode without Sharing" for version #4 of flow ...': these codes are about the system mode setting.
// (Created and deleted ones were never seen, so they are not in the table.)
add("activatedinteractiondefversionwithsystemmode", "System mode turned on (flow version)");
add("activatedinteractiondefinitionwithsystemmode", "System mode turned on (flow)");
add("deactivatedinteractiondefversionwithsystemmode", "System mode turned off (flow version)");
add("deactivatedinteractiondefinitionwithsystemmode", "System mode turned off (flow)");
add("renamedinteractiondefinition", "Flow renamed");
add("debugFlowAsAnotherUser", "Flow debugged as another user");

// Logging in as another user (Setup's Login As).
for (const c of ["suOrgAdminLogin", "suLogin", "suloginaccessused"]) add(c, "Logged in as another user");
for (const c of ["suOrgAdminLogout", "suLogout"]) add(c, "Logged out as another user");

// Fields. The endings Lookup and Formula say what kind of field it is. The codes ending in Custom are fields on a custom object
// or custom metadata type (the codes without Custom are on standard objects).
const ON_CUSTOM = " (on a custom object or metadata type)";
for (const [verb, word] of [["created", "created"], ["changed", "changed"], ["deleted", "deleted"], ["hardDeleted", "deleted for good"]]) {
  for (const [ending, noun] of [["", "Custom field"], ["Lookup", "Lookup field"], ["Formula", "Formula field"]]) {
    add(`${verb}CF${ending}`, `${noun} ${word}`);
    add(`${verb}CF${ending}Custom`, `${noun} ${word}${ON_CUSTOM}`);
  }
}
add("changedCF", "Custom field label changed");
add("changedCFCustom", `Custom field label changed${ON_CUSTOM}`);
add("changedCFDevName", "Custom field API name changed");
add("changedCFDevNameCustom", `Custom field API name changed${ON_CUSTOM}`);
add("changedCFDefaultFormula", "Field default value changed");
add("changedCFDefaultFormulaCustom", "Field default value changed");
add("createdCustEnt", "Custom object created");
add("hardDeletedCustEnt", "Custom object deleted for good");
add("updatedDependency", "Field dependency changed");

// Picklists ("Added value X to Y picklist"). The Custom twin is on a custom object; the plain name is the same.
for (const c of ["", "Custom"]) {
  add(`createdPicklistWithColor${c}`, "Picklist value added");
  add(`deletedPicklistWithColor${c}`, "Picklist value deleted");
  add(`deletedPicklistMapWithColor${c}`, "Picklist value deleted and replaced");
  add(`changedPicklistValueApiName${c}`, "Picklist value API name changed");
  add(`changedPicklistSort${c}`, "Picklist reordered");
  add(`deactivatePicklistValueWithColor${c}`, "Picklist value turned off");
  add(`activatedPicklistValueWithColor${c}`, "Picklist value turned on");
  add(`changedRecordTypePicklist${c}`, "Picklist values for a record type changed");
}
add("changedPicklist", "Picklist value changed");
add("changedPicklistCustom", "Picklist value changed");

// Permission sets, groups, licenses.
add("PermSetAssign", "Permission set assigned to a user");
add("PermSetUnassign", "Permission set taken away from a user");
add("PermSetLicenseAssign", "Permission set license assigned to a user");
add("PermSetLicenseUnassign", "Permission set license taken away from a user");
add("PermSetGroupAssign", "Permission set group assigned to a user");
add("PermSetGroupUnassign", "Permission set group taken away from a user");
add("PermissionSetGroupCalculationStarted", "Permission set group recalculation started");
add("PermissionSetGroupCalculationComplete", "Permission set group recalculation finished");
add("PermissionSetGroupComponentAdd", "Permission set added to a group");
add("PermissionSetGroupComponentRemoved", "Permission set removed from a group");
add("PermSetGroupStandardChange", "Permission set group updated by Salesforce");
add("PermissionSelfHealing", "Permission added automatically (permission set)");
add("PermSetCreateNoLicense", "Permission set created");
add("PermSetEnableUserPerm", "Permission turned on (permission set)");
add("PermSetDisableUserPerm", "Permission turned off (permission set)");
add("MutingPermissionSetEnableUserPerm", "Muting turned on for a permission (muting permission set)");
add("MutingPermissionSetDisableUserPerm", "Muting turned off for a permission (muting permission set)");
add("PermSetTabSettingsChangedNew", "Tab access changed (permission set)");
add("PermSetRecordTypeAdded", "Record type access added (permission set)");
add("PermSetRecordTypeRemoved", "Record type access removed (permission set)");
add("PermSetDataspaceScopeAdded", "Data space access added (permission set)");
add("PermSetDataspaceScopeRemoved", "Data space access removed (permission set)");
add("profilePageLayoutChangedStandard", "Page layout assignment changed (profile)");
add("profilePageLayoutChangedCustom", "Page layout assignment changed (profile)");
add("profileTabsetChangedStandard", "Tab access changed (profile)");
add("profileTabsetChangedCustom", "Tab access changed (profile)");

// What a profile, permission set, group or muting set gives: field access, object access, other permissions.
const holders = [["PermSet", "permission set"], ["PermSetGroup", "permission set group"], ["MutingPermissionSet", "muting permission set"], ["profile", "profile"]];
add("PermSetFlsChanged", "Field access changed (permission set)");
add("PermSetGroupFlsChanged", "Field access changed (permission set group)");
add("MutingPermissionSetFlsChanged", "Field access changed (muting permission set)");
add("profileFlsChangedStandard", "Field access changed (profile)"); // Standard and Custom here mean the profile, not the field
add("profileFlsChangedCustom", "Field access changed (profile)");
for (const [prefix, who] of holders) {
  add(`${prefix}EntityPermChanged`, `Object access changed (${who})`);
  add(`${prefix}UserPermEnabled`, `Permission turned on (${who})`);
  add(`${prefix}UserPermDisabled`, `Permission turned off (${who})`);
}

// Code and pages.
for (const [code, word] of [["created", "created"], ["changed", "changed"], ["deleted", "deleted"]]) {
  add(`${code}ApexClass`, `Apex class ${word}`);
  add(`${code}ApexTrigger`, `Apex trigger ${word}`);
  add(`${code}LightningWebComponent`, `Lightning web component ${word}`);
}
add("changedFlexiPage", "Lightning page changed");
add("createdFlexiPage", "Lightning page created");
add("deletedFlexiPage", "Lightning page deleted");
for (const [code, noun] of [["StaticResource", "Static resource"], ["ApexPage", "Visualforce page"], ["ApexComponent", "Visualforce component"], ["AuraComponent", "Aura component"]]) {
  for (const [verb, word] of [["created", "created"], ["changed", "changed"], ["deleted", "deleted"]]) add(`${verb}${code}`, `${noun} ${word}`);
}
for (const code of ["custentlayout", "custmdtypelayout", "accountlayout", "activitylayout", "caselayout", "contactlayout", "opplayout", "leadlayout", "userlayout"]) add(code, "Page layout changed");
add("changedQuickActionLayout", "Quick action layout changed");
add("updatedCompactLayoutMapping", "Compact layout assignment changed");
add("changedCustLinkContent", "Button or link changed");
add("newValidation", "Validation rule created");
add("changedValidationFormula", "Validation rule formula changed");
add("createdMatchRuleItem", "Matching rule criteria added");
add("deletedMatchRuleItem", "Matching rule criteria deleted");
add("createdDataCategory", "Data category created");
add("upgradedpackagingapp", "Installed package upgraded");
add("BlackTabFrameworkActionRun", "Action run by a Salesforce employee");
add("ecappOauthConsumerSecretGet", "External client app secret requested");
add("setupEntityObjectCreated", "Custom metadata or setup item created");
add("setupEntityObjectFieldUpdated", "Custom metadata or setup item changed");
add("setupEntityObjectDeleted", "Custom metadata or setup item deleted");
add("setupObjectChanged", "Setup item changed");
add("setupObjectChangedSkipValue", "Setup item changed");
add("changedDefaultWorkflowUser", "Default workflow user changed");

// People, tabs, territories, groups.
add("createduser", "User created");
add("changedpassword", "Password changed");
add("renamedtab", "Tab renamed");
add("tm2_userAddedToTerritory", "User added to a territory");
add("tm2_userRemovedFromTerritory", "User removed from a territory");
add("groupMembership", "Group members changed");
add("queueMembership", "Queue members changed");
add("changedprofileforuser", "User's profile changed");
add("changedprofileforusercusttostd", "User's profile changed");
add("changedprofileforuserstdtocust", "User's profile changed");
add("changedroleforuser", "User's role changed");
add("changedroleforuserfromnone", "User's role changed");
add("changedroleforusertonone", "User's role changed");
add("createdrole", "Role created");
add("role", "Role definition changed");
add("changedManager", "User's manager changed");
add("changedfederationid", "User's federation ID changed");
add("activateduser", "User activated");
add("unfrozeuser", "User unfrozen");
add("resetpassword", "Password reset");
add("changedemail", "User's email changed");
add("useremailchangesent", "User's email change requested");
add("changedsenderemail", "User's sender email changed");
add("changedUserEmailVerifiedStatusVerified", "Email address verified");
add("changedSenderEmailVerifiedStatusVerified", "Sender email address verified");
add("changedsupportuseroffon", "Service Cloud user turned on");
add("changedinteractionuseroffon", "Flow user turned on");
add("changedinteractionuseronoff", "Flow user turned off");
add("enableSIQUserEAC", "Einstein Activity Capture turned on for a user");
add("loginIpRange", "Login IP range changed");
add("createdgroup", "Public group created");
add("groupMemberAdded", "Member added to a public group");
add("createdqueue", "Queue created");
add("updatedqueue", "Queue changed");
add("queueMemberAdded", "Member added to a queue");
add("queueObjectAdded", "Object added to a queue");
add("addedtodelegatedgroup", "Added to a delegated admin group");
add("tm2_territoryCreated", "Territory created");
add("tm2_territoryDeleted", "Territory deleted");
add("tm2_ruleCreated", "Territory assignment rule created");
add("tm2_ruleUpdated", "Territory assignment rule changed");
add("tm2_ruleAddedToTerritory", "Assignment rule added to a territory");
add("tm2_ruleRemovedFromTerritory", "Assignment rule removed from a territory");
for (const [obj, plural] of [["Account", "accounts"], ["Case", "cases"], ["Contact", "contacts"], ["Opportunity", "opportunities"]]) add(`tm2_territoryAccessChanged_${obj}`, `Territory access changed (${plural})`);
add("tm2_territoryReparented", "Territory moved");
add("tm2_territoryRunRulesRequested", "Territory assignment rules started");
add("tm2_territoryRunRulesSuccess", "Territory assignment rules finished");
add("deactivateduser", "User deactivated");
add("changedusername", "Username changed");
add("AddUsersToContactCenter", "Users added to a contact center");
add("nonSecurityReviewedManagedPackageInstalled", "Package installed (not security reviewed)");
add("createdQuickActionDefaultCustom", "Quick action default value created");
add("filteredLookupCreateNewField", "Lookup filter changed");
add("changedQuickActionLayoutGlobal", "Quick action layout changed");
add("ecAppChildEntityUpdated", "External client app settings changed");
add("updated_policy_rule_version", "Access policies regenerated");

// SetupEntityAccessAudit_<PermissionSet|Profile>_<what>_<Enabled|Disabled>[Standard|Custom]: built from its parts.
const ACCESS_HOLDER = new Map([["permissionset", "permission set"], ["profile", "profile"]]);
const ACCESS_WHAT = new Map([
  ["apexclass", "Apex class"], ["apexpage", "Visualforce page"], ["custompermission", "Custom permission"], ["flowdefinition", "Flow"],
  ["customentitydefinition", "Custom metadata type or setting"], ["tabset", "App"], ["externalcredentialparameter", "External credential"], ["connectedapplication", "Connected app"],
]);
const ACCESS_CODE = /^SetupEntityAccessAudit_([A-Za-z]+)_(.+)_(Enabled|Disabled)(?:Standard|Custom)?$/i;
function setupAccessName(code) {
  const m = ACCESS_CODE.exec(code);
  const holder = m && ACCESS_HOLDER.get(m[1].toLowerCase());
  if (!holder) return null;
  const what = ACCESS_WHAT.get(m[2].toLowerCase()) || splitWords(m[2]); // an unknown part is only split into words
  return `${what} access turned ${m[3].toLowerCase() === "enabled" ? "on" : "off"} (${holder})`;
}

/** The plain name of a code from the table, or null. */
export function knownKind(code) {
  const c = String(code ?? "").trim();
  return TABLE.get(c.toLowerCase()) || (c.length > 20 && /^SetupEntityAccessAudit_/i.test(c) ? setupAccessName(c) : null);
}

/** "PermSetFlsChanged" -> "Perm Set Fls Changed". Only splits and capitalises; it explains nothing. */
export function splitWords(code) {
  const s = String(code ?? "").trim();
  if (!s) return NO_KIND;
  return s
    .replace(/_+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2") // changedUser -> changed User, Oauth2App -> Oauth2 App
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2") // SSOLogin -> SSO Login
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(^| )([a-z])/g, (m, sp, c) => sp + c.toUpperCase());
}

const VERBS = ["created", "changed", "deleted", "removed", "added", "updated", "activated", "deactivated"];

/**
 * A code that is all lower case with no separators cannot be split by its capitals. When it starts with a verb Salesforce uses,
 * a space goes after the verb ("changedsomething" -> "Changed something"); any other such code is "Other change (<code>)".
 */
function plainLowerName(c) {
  const verb = VERBS.find((v) => c.startsWith(v));
  if (!verb) return `Other change (${c})`;
  const rest = c.slice(verb.length);
  return verb[0].toUpperCase() + verb.slice(1) + (rest ? ` ${rest}` : "");
}

/** The name shown for a code: the plain name when the table has one, else the code split into words (see plainLowerName). */
export function kindName(code) {
  const known = knownKind(code);
  if (known) return known;
  const c = String(code ?? "").trim();
  return /^[a-z0-9]+$/.test(c) ? plainLowerName(c) : splitWords(c);
}
