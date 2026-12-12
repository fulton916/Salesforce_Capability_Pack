# Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
# or distribute this software without written permission.

"""Write the synthetic sample snapshots (samples) and the extension icons.

Run from anywhere:  python tests/make_samples.py
Everything here is made up. No org data.
"""
import json
import struct
import zlib
from pathlib import Path

EXT = Path(__file__).resolve().parent.parent

ORG = {"id": "00D000000000001EAA", "name": "Example Corp (sample)", "isSandbox": True,
       "instance": "CS0", "edition": "Enterprise Edition", "host": "example--dev.sandbox.my.salesforce.com"}
FLAGS = ["Read", "Create", "Edit", "Delete", "ViewAllFields", "ViewAllRecords", "ModifyAllRecords"]


def obj(*on):
    return {n: n in on for n in FLAGS}


def comp(name, label, licence="Salesforce", muting=False):
    return {"id": "0PS" + name[:12].ljust(12, "0"), "name": name, "label": label,
            "type": "Muting" if muting else "Regular", "isMuting": muting, "licence": licence, "description": None}


def snap(dev, label, desc, comps, muting, assigned, user, objs, fields, setup, tabs):
    return {
        "schema": "sf-psg-snapshot/4",
        "takenAt": "2026-11-18T15:00:00.000Z",
        "apiVersion": "67.0",
        "org": ORG,
        "psg": {"id": "0PG00000000000" + dev[:4].upper(), "developerName": dev, "label": label,
                "description": desc, "status": "Updated", "aggregatePermissionSetId": "0PS00000000000" + dev[:4].upper()},
        "components": comps,
        "muting": muting,
        "assignments": assigned,
        "userPermissions": user,
        "objectPermissions": objs,
        "fieldPermissions": fields,
        "setupAccess": {f"{t}|{n}": {"type": t, "typeLabel": tl, "name": n, "label": lab, **({"description": DESCRIPTIONS[n]} if n in DESCRIPTIONS else {})}
                        for t, tl, n, lab in setup},
        "tabSettings": tabs,
        "objectLabels": {o: OBJECT_LABELS[o] for o in objs if o in OBJECT_LABELS},
        "fieldLabels": {f: FIELD_LABELS[f] for f in fields if f in FIELD_LABELS},
        "warnings": [],
    }


OBJECT_LABELS = {"Widget__c": "Widget", "Quota__c": "Sales Quota"}
# The org's own text on a custom permission. Can_View_Margin has none on purpose (an entry without a description shows nothing extra).
DESCRIPTIONS = {
    "Can_Submit_Quote": "Lets a rep send a quote to the customer.",
    "Approve_Discounts": "Lets a manager approve discounts over 10 percent.",
    "Can_Approve_Refunds": "Lets a person approve a refund without a second check.",
}


def sources(sets, snapshot, default, explicit, unknown=()):
    """Which permission set inside the group gives each thing, in the compact form takeSnapshot writes.

    `sets` are the set API names (sorted); `explicit` says who gives the things that differ; every other thing the group has
    comes from `default`; `unknown` lists things left without a source on purpose (to show "Could not tell").
    """
    idx = {n: str(i) for i, n in enumerate(sets)}

    def pos(*names):
        return ",".join(sorted((idx[n] for n in names), key=int))

    out = {"sets": list(sets), "userPermissions": {}, "objectPermissions": {}, "fieldPermissions": {}, "setupAccess": {}, "tabSettings": {}}
    for kind, key, sub, names in explicit:
        if kind in ("userPermissions", "setupAccess"):
            out[kind][key] = pos(*names)
        else:
            out[kind].setdefault(key, {})[sub] = pos(*names)
    for k in list(snapshot["userPermissions"]):
        out["userPermissions"].setdefault(k, pos(default))
    for k, flags in snapshot["objectPermissions"].items():
        for f, on in flags.items():
            if on:
                out["objectPermissions"].setdefault(k, {}).setdefault(f, pos(default))
    for k, flags in snapshot["fieldPermissions"].items():
        for f, on in flags.items():
            if on:
                out["fieldPermissions"].setdefault(k, {}).setdefault(f, pos(default))
    for k in snapshot["setupAccess"]:
        out["setupAccess"].setdefault(k, pos(default))
    for k, v in snapshot["tabSettings"].items():
        out["tabSettings"].setdefault(k, {}).setdefault(v, pos(default))
    for kind, key, sub in unknown:
        if sub is None:
            out[kind].pop(key, None)
        else:
            out[kind][key].pop(sub, None)
            if not out[kind][key]:
                del out[kind][key]
    return out
FIELD_LABELS = {
    "Account.AnnualRevenue": "Annual Revenue", "Account.Rating": "Account Rating", "Account.Industry": "Industry",
    "Widget__c.Color__c": "Shade", "Widget__c.Size__c": "Dimensions", "Quota__c.Target__c": "Quota Target",
}

COMMON_USER = {
    "PermissionsApiEnabled": "API Enabled",
    "PermissionsRunReports": "Run Reports",
    "PermissionsEditTask": "Edit Tasks",
    "PermissionsEditEvent": "Edit Events",
    "PermissionsChatterInternalUser": "Chatter Internal User",
    "PermissionsLightningExperienceUser": "Lightning Experience User",
}
COMMON_FIELDS = {
    "Account.Industry": {"Read": True, "Edit": True},
    "Account.AnnualRevenue": {"Read": True, "Edit": False},
    "Account.Rating": {"Read": True, "Edit": True},
    "Contact.Email": {"Read": True, "Edit": True},
    "Contact.Phone": {"Read": True, "Edit": True},
    "Opportunity.Amount": {"Read": True, "Edit": True},
    "Opportunity.Probability": {"Read": True, "Edit": False},
    "Widget__c.Color__c": {"Read": True, "Edit": True},
    "Widget__c.Size__c": {"Read": True, "Edit": False},
}

REP = snap(
    "Sales_Rep", "Sales Rep", "Day-to-day access for field sales reps.",
    [comp("Sales_Core", "Sales Core"), comp("Report_Runner", "Report Runner"), comp("Widget_User", "Widget User"),
     comp("Sales_Rep_Muting", "Sales Rep Muting", None, True)],
    {"id": "0PS000000000MUTE", "sobject": "PermissionSet", "name": "Sales_Rep_Muting", "label": "Sales Rep Muting",
     "userPermissions": {"PermissionsExportReport": "Export Reports", "PermissionsManageUsers": "Manage Users"},
     "objectPermissions": {"Opportunity": obj("Delete")},
     "fieldPermissions": {"Account.AnnualRevenue": {"Read": False, "Edit": True}},
     "tabSettings": {"standard-Forecasting3": "DefaultOn"},
     # What the muting set really takes away. ManageUsers is muted but no component gives it.
     "effective": {"userPermissions": {"PermissionsExportReport": "Export Reports"},
                   "objectPermissions": {"Opportunity": obj("Delete")},
                   "fieldPermissions": {"Account.AnnualRevenue": {"Read": False, "Edit": True}},
                   "tabSettings": {"standard-Forecasting3": "DefaultOn"},
                   "setupAccess": {"CustomPermission|Can_Approve_Refunds": {"type": "CustomPermission", "typeLabel": "Custom permission",
                                                                            "name": "Can_Approve_Refunds", "label": "Approve Refunds",
                                                                            "description": DESCRIPTIONS["Can_Approve_Refunds"]}},
                   "nothingToTake": 1}},
    {"total": 412, "active": 398},
    dict(COMMON_USER),
    {"Account": obj("Read", "Create", "Edit"), "Contact": obj("Read", "Create", "Edit"),
     "Opportunity": obj("Read", "Create", "Edit"), "Widget__c": obj("Read", "Create", "Edit"),
     "Campaign": obj("Read")},
    {**COMMON_FIELDS, "Campaign.BudgetedCost": {"Read": True, "Edit": False}},
    [("ApexClass", "Apex class", "QuoteController", None), ("ApexPage", "Visualforce page", "QuotePdf", None),
     ("TabSet", "App", "standard__Sales", "Sales"),
     ("CustomPermission", "Custom permission", "Can_Submit_Quote", "Can Submit Quote"),
     ("CustomPermission", "Custom permission", "Can_View_Margin", "Can View Margin"),
     ("BotDefinition", "Einstein bot", "Support_Helper", "Support Helper")],
    {"standard-Account": "DefaultOn", "standard-Contact": "DefaultOn", "standard-Opportunity": "DefaultOn",
     "Widget__c": "DefaultOff", "standard-Campaign": "DefaultOff", "Quota__c": "Hidden"},
)
# Sales Core gives most things; Account is also given by Report Runner with other rights; two sets give Lightning Experience User
# and Can Submit Quote; the muted items come from the sets named here; Campaign.BudgetedCost has no readable source on purpose.
REP["sources"] = sources(
    ["Report_Runner", "Sales_Core", "Widget_User"], REP, "Sales_Core",
    [("userPermissions", "PermissionsRunReports", None, ["Report_Runner"]),
     ("userPermissions", "PermissionsLightningExperienceUser", None, ["Sales_Core", "Widget_User"]),
     ("userPermissions", "PermissionsExportReport", None, ["Report_Runner"]),
     ("objectPermissions", "Account", "Read", ["Report_Runner", "Sales_Core"]),
     ("objectPermissions", "Account", "Edit", ["Report_Runner"]),
     ("objectPermissions", "Widget__c", "Read", ["Widget_User"]),
     ("objectPermissions", "Widget__c", "Create", ["Widget_User"]),
     ("objectPermissions", "Widget__c", "Edit", ["Widget_User"]),
     ("objectPermissions", "Opportunity", "Delete", ["Sales_Core"]),
     ("fieldPermissions", "Account.Industry", "Edit", ["Report_Runner", "Sales_Core"]),
     ("fieldPermissions", "Widget__c.Color__c", "Read", ["Widget_User"]),
     ("fieldPermissions", "Widget__c.Color__c", "Edit", ["Widget_User"]),
     ("fieldPermissions", "Widget__c.Size__c", "Read", ["Widget_User"]),
     ("fieldPermissions", "Account.AnnualRevenue", "Edit", ["Sales_Core"]),
     ("setupAccess", "CustomPermission|Can_Submit_Quote", None, ["Sales_Core", "Widget_User"]),
     ("setupAccess", "CustomPermission|Can_Approve_Refunds", None, ["Widget_User"]),
     ("tabSettings", "Widget__c", "DefaultOff", ["Widget_User"]),
     ("tabSettings", "Quota__c", "Hidden", ["Widget_User"]),
     ("tabSettings", "standard-Forecasting3", "DefaultOn", ["Sales_Core"])],
    unknown=[("fieldPermissions", "Campaign.BudgetedCost", "Read")],
)

MGR = snap(
    "Sales_Manager", "Sales Manager", "Sales reps plus team oversight and forecasting.",
    [comp("Sales_Core", "Sales Core"), comp("Report_Runner", "Report Runner"), comp("Widget_User", "Widget User"),
     comp("Team_Oversight", "Team Oversight"), comp("Forecast_Manager", "Forecast Manager"),
     comp("Data_Steward", "Data Steward")],
    None,
    {"total": 37, "active": 35},
    {**COMMON_USER, "PermissionsExportReport": "Export Reports", "PermissionsViewAllData": "View All Data",
     "PermissionsManageDashboards": "Manage Dashboards in Public Folders",
     "PermissionsTransferAnyEntity": "Transfer Record", "PermissionsViewSetup": "View Setup and Configuration"},
    {"Account": obj("Read", "Create", "Edit", "Delete", "ViewAllRecords"),
     "Contact": obj("Read", "Create", "Edit", "Delete"),
     "Opportunity": obj("Read", "Create", "Edit", "Delete", "ViewAllRecords", "ModifyAllRecords"),
     "Widget__c": obj("Read", "Create", "Edit"), "ForecastingItem": obj("Read"),
     "Quota__c": obj("Read", "Create", "Edit", "Delete")},
    {**COMMON_FIELDS, "Account.AnnualRevenue": {"Read": True, "Edit": True},
     "Opportunity.Probability": {"Read": True, "Edit": True},
     "Quota__c.Target__c": {"Read": True, "Edit": True}, "Quota__c.Period__c": {"Read": True, "Edit": True},
     "Widget__c.Size__c": {"Read": True, "Edit": True}},
    [("ApexClass", "Apex class", "QuoteController", None), ("ApexClass", "Apex class", "TeamReassignService", None),
     ("ApexPage", "Visualforce page", "QuotePdf", None), ("TabSet", "App", "standard__Sales", "Sales"),
     ("TabSet", "App", "Forecasting_Console", "Forecasting Console"),
     ("CustomPermission", "Custom permission", "Can_Submit_Quote", "Can Submit Quote"),
     ("CustomPermission", "Custom permission", "Approve_Discounts", "Approve Discounts"),
     ("BotDefinition", "Einstein bot", "Support_Helper", "Support Helper")],
    {"standard-Account": "DefaultOn", "standard-Contact": "DefaultOn", "standard-Opportunity": "DefaultOn",
     "Widget__c": "DefaultOn", "standard-Forecasting3": "DefaultOn", "Quota__c": "DefaultOn"},
)
MGR["sources"] = sources(
    ["Data_Steward", "Forecast_Manager", "Report_Runner", "Sales_Core", "Team_Oversight", "Widget_User"], MGR, "Sales_Core",
    [("userPermissions", "PermissionsRunReports", None, ["Report_Runner"]),
     ("userPermissions", "PermissionsExportReport", None, ["Report_Runner"]),
     ("userPermissions", "PermissionsViewAllData", None, ["Data_Steward"]),
     ("userPermissions", "PermissionsViewSetup", None, ["Data_Steward"]),
     ("userPermissions", "PermissionsManageDashboards", None, ["Team_Oversight"]),
     ("userPermissions", "PermissionsTransferAnyEntity", None, ["Team_Oversight"]),
     ("userPermissions", "PermissionsLightningExperienceUser", None, ["Sales_Core", "Widget_User"]),
     ("objectPermissions", "Account", "Read", ["Sales_Core", "Team_Oversight"]),
     ("objectPermissions", "Account", "Delete", ["Team_Oversight"]),
     ("objectPermissions", "Account", "ViewAllRecords", ["Team_Oversight"]),
     ("objectPermissions", "Contact", "Delete", ["Data_Steward"]),
     ("objectPermissions", "Opportunity", "Read", ["Sales_Core", "Team_Oversight"]),
     ("objectPermissions", "Opportunity", "Delete", ["Team_Oversight"]),
     ("objectPermissions", "Opportunity", "ViewAllRecords", ["Team_Oversight"]),
     ("objectPermissions", "Opportunity", "ModifyAllRecords", ["Team_Oversight"]),
     ("objectPermissions", "Widget__c", "Read", ["Widget_User"]),
     ("objectPermissions", "Widget__c", "Create", ["Widget_User"]),
     ("objectPermissions", "Widget__c", "Edit", ["Widget_User"]),
     ("objectPermissions", "ForecastingItem", "Read", ["Forecast_Manager"]),
     ("objectPermissions", "Quota__c", "Read", ["Forecast_Manager"]),
     ("objectPermissions", "Quota__c", "Create", ["Forecast_Manager"]),
     ("objectPermissions", "Quota__c", "Edit", ["Forecast_Manager"]),
     ("objectPermissions", "Quota__c", "Delete", ["Forecast_Manager"]),
     ("fieldPermissions", "Account.AnnualRevenue", "Edit", ["Team_Oversight"]),
     ("fieldPermissions", "Opportunity.Probability", "Edit", ["Team_Oversight"]),
     ("fieldPermissions", "Quota__c.Target__c", "Read", ["Forecast_Manager"]),
     ("fieldPermissions", "Quota__c.Target__c", "Edit", ["Forecast_Manager"]),
     ("fieldPermissions", "Quota__c.Period__c", "Read", ["Forecast_Manager"]),
     ("fieldPermissions", "Quota__c.Period__c", "Edit", ["Forecast_Manager"]),
     ("fieldPermissions", "Widget__c.Color__c", "Read", ["Widget_User"]),
     ("fieldPermissions", "Widget__c.Color__c", "Edit", ["Widget_User"]),
     ("fieldPermissions", "Widget__c.Size__c", "Read", ["Widget_User"]),
     ("fieldPermissions", "Widget__c.Size__c", "Edit", ["Widget_User"]),
     ("setupAccess", "ApexClass|TeamReassignService", None, ["Team_Oversight"]),
     ("setupAccess", "TabSet|Forecasting_Console", None, ["Forecast_Manager"]),
     ("setupAccess", "CustomPermission|Approve_Discounts", None, ["Team_Oversight"]),
     ("tabSettings", "Widget__c", "DefaultOn", ["Widget_User"]),
     ("tabSettings", "standard-Forecasting3", "DefaultOn", ["Forecast_Manager"]),
     ("tabSettings", "Quota__c", "DefaultOn", ["Forecast_Manager"])],
)


def kind_snap(kind, key, label, desc, extra, assigned, user, objs, fields, setup, tabs):
    """A saved permission set or profile (schema /5): the same parts as a group file, with no components, muting or sources."""
    psg = {"id": ("0PS" if kind == "permissionSet" else "00e") + "00000000" + key[-4:].upper().ljust(4, "0"), "developerName": key, "label": label,
           "description": desc, "status": None, "aggregatePermissionSetId": "0PS00000000X" + key[-3:].upper().ljust(3, "0"), **extra}
    base = snap(key, label, desc, [], None, assigned, user, objs, fields, setup, tabs)
    base.update({"schema": "sf-psg-snapshot/5", "kind": kind, "psg": psg})
    return base


PS_SET_USER = {"PermissionsApiEnabled": "API Enabled", "PermissionsRunReports": "Run Reports"}
PERMSET_A = kind_snap(
    "permissionSet", "Quote_Editor", "Quote Editor", "Lets people build and edit quotes.", {"license": None},
    {"total": 54, "active": 51}, dict(PS_SET_USER),
    {"Account": obj("Read"), "Opportunity": obj("Read", "Create", "Edit"), "Widget__c": obj("Read", "Create")},
    {"Opportunity.Amount": {"Read": True, "Edit": True}, "Widget__c.Color__c": {"Read": True, "Edit": False}},
    [("ApexClass", "Apex class", "QuoteController", None), ("CustomPermission", "Custom permission", "Can_Submit_Quote", "Can Submit Quote")],
    {"standard-Opportunity": "DefaultOn", "Widget__c": "DefaultOff"},
)
PERMSET_B = kind_snap(
    "permissionSet", "Quote_Approver", "Quote Approver", "Lets managers approve quotes and see every opportunity.", {"license": "Salesforce"},
    {"total": 9, "active": 9}, {**PS_SET_USER, "PermissionsViewAllData": "View All Data", "PermissionsExportReport": "Export Reports"},
    {"Account": obj("Read", "Edit"), "Opportunity": obj("Read", "Create", "Edit", "Delete", "ViewAllRecords"), "Quota__c": obj("Read")},
    {"Opportunity.Amount": {"Read": True, "Edit": False}, "Quota__c.Target__c": {"Read": True, "Edit": False}},
    [("ApexClass", "Apex class", "QuoteController", None), ("CustomPermission", "Custom permission", "Approve_Discounts", "Approve Discounts")],
    {"standard-Opportunity": "DefaultOn", "Quota__c": "DefaultOn"},
)
PROFILE_A = kind_snap(
    "profile", "Sample Standard User", "Sample Standard User", None, {"userLicense": "Salesforce", "userType": "Standard"},
    {"total": 120, "active": 112}, {**PS_SET_USER, "PermissionsEditTask": "Edit Tasks"},
    {"Account": obj("Read", "Create", "Edit"), "Contact": obj("Read", "Create", "Edit"), "Opportunity": obj("Read", "Create", "Edit")},
    {"Account.Industry": {"Read": True, "Edit": True}, "Opportunity.Amount": {"Read": True, "Edit": True}},
    [("TabSet", "App", "standard__Sales", "Sales"), ("ApexPage", "Visualforce page", "QuotePdf", None)],
    {"standard-Account": "DefaultOn", "standard-Contact": "DefaultOn", "standard-Opportunity": "DefaultOff"},
)
PROFILE_B = kind_snap(
    "profile", "Sample Sales Lead", "Sample Sales Lead", "Sales leads: reports, exports and every account.", {"userLicense": "Salesforce", "userType": "Standard"},
    {"total": 14, "active": 14},
    {**PS_SET_USER, "PermissionsEditTask": "Edit Tasks", "PermissionsExportReport": "Export Reports", "PermissionsViewAllData": "View All Data", "PermissionsManageUsers": "Manage Users"},
    {"Account": obj("Read", "Create", "Edit", "Delete", "ViewAllRecords"), "Contact": obj("Read", "Create", "Edit"),
     "Opportunity": obj("Read", "Create", "Edit", "Delete", "ViewAllRecords", "ModifyAllRecords")},
    {"Account.Industry": {"Read": True, "Edit": False}, "Opportunity.Amount": {"Read": True, "Edit": True}, "Account.Rating": {"Read": True, "Edit": True}},
    [("TabSet", "App", "standard__Sales", "Sales"), ("TabSet", "App", "Forecasting_Console", "Forecasting Console"), ("ApexPage", "Visualforce page", "QuotePdf", None)],
    {"standard-Account": "DefaultOn", "standard-Contact": "DefaultOff", "standard-Opportunity": "DefaultOn"},
)


def png(size):
    """Two overlapping squares: A blue, B orange."""
    a, b, both, bg = (31, 111, 235, 255), (230, 126, 34, 255), (20, 40, 80, 255), (0, 0, 0, 0)
    raw = bytearray()
    for y in range(size):
        raw.append(0)
        for x in range(size):
            in_a = 0.08 * size <= x < 0.62 * size and 0.08 * size <= y < 0.62 * size
            in_b = 0.38 * size <= x < 0.92 * size and 0.38 * size <= y < 0.92 * size
            raw += bytes(both if in_a and in_b else b if in_b else a if in_a else bg)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b""))


if __name__ == "__main__":
    (EXT / "samples").mkdir(exist_ok=True)
    (EXT / "samples/sample_a.json").write_text(json.dumps(REP, indent=2) + "\n", encoding="utf-8")
    (EXT / "samples/sample_b.json").write_text(json.dumps(MGR, indent=2) + "\n", encoding="utf-8")
    for name, data in (("permset_a", PERMSET_A), ("permset_b", PERMSET_B), ("profile_a", PROFILE_A), ("profile_b", PROFILE_B)):
        (EXT / f"samples/{name}.json").write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    (EXT / "icons").mkdir(exist_ok=True)
    for n in (16, 48, 128):
        (EXT / f"icons/icon{n}.png").write_bytes(png(n))
    print(f"Wrote samples and icons under {EXT}")
