#!/usr/bin/env python3
# Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
# or distribute this software without written permission.

"""Offline tests for what makes the toolkit project-neutral: any Salesforce language,
the generated retrieve manifest, and the shared settings. No org access.

    python tests/test_toolkit.py
"""
from __future__ import annotations

import csv
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE.parent / "scripts"
FIXTURES = HERE / "fixtures"
PY = sys.executable
sys.path.insert(0, str(SCRIPTS))

passed = 0


def check(name: str, ok: bool, detail: str = "") -> None:
    global passed
    if not ok:
        raise AssertionError(f"FAIL: {name}{(' — ' + detail) if detail else ''}")
    passed += 1
    print(f"  ok: {name}")


def run(*args, cwd=None) -> subprocess.CompletedProcess:
    r = subprocess.run([PY, *map(str, args)], capture_output=True, text=True,
                       encoding="utf-8", errors="replace", cwd=cwd)
    if r.returncode != 0:
        raise AssertionError(f"command failed: {' '.join(map(str, args))}\n{r.stderr[-2000:]}")
    return r


def test_languages() -> None:
    print("sf_languages:")
    import sf_languages as L
    check("every Salesforce language is listed", len(L.LANGUAGES) >= 221, str(len(L.LANGUAGES)))
    names = [n.lower() for n in L.LANGUAGES.values()]
    check("display names are unique", len(names) == len(set(names)))
    check("name -> code round-trips for all", all(L.code_for(n) == c for c, n in L.LANGUAGES.items()))
    check("bare codes and aliases resolve",
          L.code_for("ja") == "ja" and L.code_for("Portuguese (European)") == "pt_PT"
          and L.code_for("Slovenian") == "sl"
          and L.code_for("chinese (simplified)") == "zh_CN")
    check("unknown code displays as itself", L.name("xx_YY") == "xx_YY")
    check("English first, then by name", L.ordered({"ja", "de", "en_US", "cac"}) == ["en_US", "cac", "de", "ja"])


def test_any_language_end_to_end(tmp: Path) -> None:
    print("any language, end to end (fixtures):")
    proj = tmp / "proj"
    shutil.copytree(FIXTURES, proj / "force-app" / "main" / "default")
    run_dir = proj / "work" / "run"
    run_dir.mkdir(parents=True)
    fields = FIXTURES / "fields.csv"
    langs = "de,ja,pt_BR,cac"

    run(SCRIPTS / "translation_roundtrip.py", "to-csv", fields, langs,
        "-o", run_dir / "translations.csv", "--standard-labels", tmp / "_none.json", cwd=proj)
    made = sorted(p.name for p in run_dir.glob("translations_*.csv"))
    check("one CSV per language, any code", made == [f"translations_{c}.csv" for c in sorted(langs.split(","))], str(made))

    wb_path = run_dir / "master.xlsx"
    run(SCRIPTS / "combine_translations.py", "--input-dir", run_dir, "--output", wb_path, cwd=proj)
    import openpyxl
    wb = openpyxl.load_workbook(wb_path)
    ws = wb["Fields"]
    header = [c.value for c in ws[1]]
    for want in ("Japanese Translation", "Portuguese (Brazil) Translation", "Chuj Translation",
                 "German Translation"):
        check(f"workbook has a '{want}' column", want in header)
    banner = [c.value for c in ws[2]]
    from toolkit_settings import BANNER_TO_POPULATE
    check("banner uses the settings text", BANNER_TO_POPULATE in banner)

    # Reviewers fill the Translation columns.
    cols = {h: i for i, h in enumerate(header) if h}
    src = cols["Value to Translate"]
    filled = 0
    for row in ws.iter_rows(min_row=3):
        if row[cols["type"]].value and row[src].value:
            for name, code in (("Japanese", "ja"), ("Portuguese (Brazil)", "pt_BR"), ("Chuj", "cac")):
                row[cols[f"{name} Translation"]].value = f"{code}::{row[src].value}"
                filled += 1
    returned = run_dir / "returned.xlsx"
    wb.save(returned)
    check("rows filled", filled > 0, str(filled))

    out_csv = run_dir / "out_fields"
    r = run(SCRIPTS / "split_master_translations.py", returned, "--sheet", "Fields",
            "--roundtrip", "--fix-file-lang", "-d", out_csv)
    check("split needs no --lang-code for any Salesforce language", "no language code known" not in r.stderr, r.stderr[-300:])
    names = sorted(p.name for p in out_csv.glob("*.csv"))
    check("split writes translations-<language>.csv", "translations-japanese.csv" in names, str(names))

    out = run_dir / "out"
    run(SCRIPTS / "translation_roundtrip.py", "to-files", *sorted(out_csv.glob("*.csv")),
        "--dir", out, "--skip-untranslated", cwd=proj)
    ja_field = out / "objectTranslations" / "Widget__c-ja" / "Color__c.fieldTranslation-meta.xml"
    check("Japanese field file written", ja_field.is_file())
    check("Japanese label carried", "<label>ja::Color</label>" in (ja_field.read_text(encoding="utf-8") if ja_field.is_file() else ""))
    check("three-letter code folder written", (out / "objectTranslations" / "Widget__c-cac").is_dir())
    check("value set file for pt_BR written",
          (out / "globalValueSetTranslations" / "SizeSet-pt_BR.globalValueSetTranslation-meta.xml").is_file())
    check("German not written (left blank)", not (out / "objectTranslations" / "Widget__c-de").exists())


def test_error_file_codes() -> None:
    print("make_deploy_error_file language codes:")
    from make_deploy_error_file import _lang_from_file_col, parse_fullname
    check("three-letter code in a component name", parse_fullname("Widget__c-cac", "CustomObjectTranslation") == ("cac", "Widget__c"))
    check("three-letter code in a file path",
          _lang_from_file_col("objectTranslations/Widget__c-haw/Color__c.fieldTranslation-meta.xml") == "haw")
    check("two-letter + region still parsed", parse_fullname("Account-pt_BR", "CustomObjectTranslation") == ("pt_BR", "Account"))


def test_make_manifest() -> None:
    print("make_manifest:")
    from make_manifest import build
    ns = {"m": "http://soap.sforce.com/2006/04/metadata"}

    def types_of(xml):
        root = ET.fromstring(xml)
        return {t.find("m:name", ns).text: [m.text for m in t.findall("m:members", ns)]
                for t in root.findall("m:types", ns)}

    files = build({"Widget__c.Color__c", "Account.Industry", "Task.Subject"}, ["fr", "de"],
                  layouts=["Account-Account Layout", "Task-Task Layout", "Widget__c-Widget Layout",
                           "Contact-Contact Layout"],
                  quick_actions=["Account.New_Widget", "Global_Action"], batch_size=2)
    check("one manifest per batch plus labels", sorted(files) == ["labels.xml", "obj_1.xml", "obj_2.xml"], str(sorted(files)))
    b1 = types_of(files["obj_1.xml"])
    check("Activity kept with Task in the first batch", b1["CustomObject"] == ["Activity", "Task"], str(b1["CustomObject"]))
    check("translations named per language, plus en_US and the probe",
          b1["CustomObjectTranslation"] == ["Activity-de", "Activity-en_US", "Activity-fr", "Activity-ja",
                                            "Task-de", "Task-en_US", "Task-fr", "Task-ja"], str(b1["CustomObjectTranslation"]))
    check("the batch's own layouts named", b1["Layout"] == ["Task-Task Layout"])
    allb = [types_of(files[f]) for f in ("obj_1.xml", "obj_2.xml")]
    acct = next(t for t in allb if "Account" in t["CustomObject"])
    check("object quick actions travel with their object", acct.get("QuickAction") == ["Account.New_Widget"])
    check("no layouts for objects out of scope", not any("Contact-Contact Layout" in t.get("Layout", []) for t in allb))
    lab = types_of(files["labels.xml"])
    check("custom labels and global value sets in the labels manifest",
          lab["CustomLabel"] == ["*"] and lab["GlobalValueSet"] == ["*"])
    check("standard value set for a scoped standard picklist", lab.get("StandardValueSet") == ["Industry"])
    check("each language named for custom labels, plus en_US", lab["Translations"] == ["de", "en_US", "fr"])


def test_api_version(tmp: Path) -> None:
    print("api version:")
    import json
    import toolkit_settings as ts
    from make_manifest import build
    check("built-in default is 67.0", ts._DEFAULTS["api_version"] == "67.0")
    shipped = json.loads((SCRIPTS.parent / "settings.json").read_text(encoding="utf-8-sig"))
    check("shipped settings.json is 67.0", shipped["api_version"] == "67.0")
    check("the setting in force is 67.0", ts.API_VERSION == "67.0" and ts.API_PATH == "v67.0")
    check("generated package.xml carries 67.0", "<version>67.0</version>" in build({"Account.Industry"}, ["de"], [], [])["labels.xml"])
    check("permissions manifest is 67.0",
          "<version>67.0</version>" in (SCRIPTS.parent / "manifest" / "permissions.xml").read_text(encoding="utf-8"))
    # A copy of the scripts next to a settings.json that says 60.0: every use must follow it.
    copy = tmp / "api_copy"
    shutil.copytree(SCRIPTS, copy / "scripts", ignore=shutil.ignore_patterns("__pycache__"))
    (copy / "settings.json").write_text('{"api_version": "60.0"}', encoding="utf-8")
    probe = ("import sys; sys.path.insert(0, 'scripts'); import toolkit_settings as t; "
             "from make_manifest import build; "
             "print(t.API_VERSION, t.API_PATH); print(build({'Account.Industry'}, ['de'], [], [])['labels.xml'])")
    r = subprocess.run([sys.executable, "-c", probe], cwd=copy, capture_output=True, text=True)
    check("copy runs", r.returncode == 0)
    check("API_VERSION and API_PATH follow settings.json", r.stdout.startswith("60.0 v60.0\n"))
    check("make_manifest output follows settings.json",
          "<version>60.0</version>" in r.stdout and "67.0" not in r.stdout)


def test_safeguards(tmp: Path) -> None:
    print("safeguards:")
    import sf_languages as L
    try:
        L.require_known(["de", "nl"], "test")
        stopped = ""
    except SystemExit as e:
        stopped = str(e)
    check("an unknown code stops the run with a hint", "nl (use nl_NL)" in stopped, stopped)
    check("a proven no-grammar language is known", L.grammar_known("fi") and L.grammar_known("de"))
    check("a language without rules is unknown, not 'none'", not L.grammar_known("ja"))
    import combine_translations as ct
    check("unknown grammar is never complete", not ct._object_grammar_complete("ja", {"gender": "Feminine"}))
    check("proven no-grammar language is complete", ct._object_grammar_complete("fi", {}))

    # a workbook header that maps to no Salesforce code must stop the split
    import openpyxl
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Fields"
    ws.append(["file", "type", "component", "field", "masterLabel", "Value to Translate",
               "Klingon Existing Value", "Klingon Translation"])
    ws.append(["Do Not Edit"] * 6 + ["Do Not Edit", "To Populate"])
    ws.append(["objectTranslations/Widget__c-de/Color__c.fieldTranslation-meta.xml", "field-label",
               "Widget__c", "Color__c", "", "Color", "", "tlhIngan"])
    path = tmp / "bad_header.xlsx"
    wb.save(path)
    r = subprocess.run([PY, str(SCRIPTS / "split_master_translations.py"), str(path), "--sheet",
                        "Fields", "--roundtrip", "--fix-file-lang", "-d", str(tmp / "bad")],
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    check("unmappable header stops the split", r.returncode != 0 and "Klingon" in r.stderr, r.stderr[-200:])

    # grammar without name forms is never written
    out = tmp / "objn" / "force-app" / "main" / "default"
    out.mkdir(parents=True)
    ct._write_object_names_xml(out, {"Account": {"de": {"values": {}, "gender": "Masculine", "startsWith": ""}}})
    check("grammar without names is skipped", not (out / "objectTranslations" / "Account-de").exists())


def test_header_colours() -> None:
    print("language header colours:")
    import combine_translations as ct
    langs = ["en_US", "de", "es", "fr", "it", "ja"]
    ct.assign_lang_colors(langs)
    check("colours follow the languages present, in order",
          [ct.lang_color(l) for l in langs] == ct._LANG_PALETTE[:len(langs)])
    many = sorted(ct.LANGUAGE_NAMES)[: len(ct._LANG_PALETTE) + 3]
    ct.assign_lang_colors(many)
    check("any number of languages gets a colour (palette repeats)",
          all(ct.lang_color(l) in ct._LANG_PALETTE for l in many)
          and ct.lang_color(many[len(ct._LANG_PALETTE)]) == ct._LANG_PALETTE[0])
    ct.assign_lang_colors(["de"])
    check("an unassigned language takes the next colour", ct.lang_color("ko") == ct._LANG_PALETTE[1])


def test_namespaced_filter() -> None:
    print("psg2csv_collect --drop-namespaced:")
    from psg2csv_collect import NAMESPACED_OBJECT
    obj = lambda name: name.split(".", 1)[0]
    check("managed-package object matched", bool(NAMESPACED_OBJECT.search(obj("mypkg__Gadget__c.Part__c"))))
    check("own custom object kept", not NAMESPACED_OBJECT.search(obj("Invoice__c.Total__c")))
    check("knowledge object kept", not NAMESPACED_OBJECT.search(obj("Knowledge__kav.Details__c")))
    check("standard object with managed field kept", not NAMESPACED_OBJECT.search(obj("Account.mypkg__Zone__c")))


def test_verify_load_cp1252_console() -> None:
    print("verify_load warnings on a cp1252 console:")
    import os
    code = ("import verify_load; "
            "verify_load.print_warnings([('S', 2, 'Account', 'F__c', 'L', 'de', 'x', '', 'k')], "
            "[('S', 3, 'Account', 'G__c', 'L', 'de', 'y', '', 'k')])")
    env = {**os.environ, "PYTHONIOENCODING": "cp1252", "PYTHONUTF8": "0"}
    r = subprocess.run([PY, "-c", code], capture_output=True, cwd=SCRIPTS, env=env)
    check("exits cleanly", r.returncode == 0, r.stderr.decode("cp1252", "replace")[-500:])
    out = r.stdout.decode("cp1252")
    check("unverified warning is printed as plain text", "WARNING: 1 cells are UNVERIFIED" in out)
    check("missing warning is printed as plain text", "WARNING: 1 cells were sent" in out)


def test_classify_sf_json() -> None:
    print("classify_layout_sections: sf output handling:")
    import json as _json
    import types
    import classify_layout_sections as C
    good = _json.dumps({"status": 0, "result": {"records": [{"Id": "1"}]}})
    check("BOM and leading text are skipped",
          C.parse_sf_json(("\ufeff" + "Warning: update available\n" + good).encode("utf-8"))
          ["result"]["records"] == [{"Id": "1"}])

    def fake(stdout: bytes, code: int, stderr: bytes = b""):
        return lambda *a, **k: types.SimpleNamespace(stdout=stdout, stderr=stderr, returncode=code)

    real = C.subprocess.run
    try:
        C.subprocess.run = fake(b"\xef\xbb\xbfnote\n" + good.encode(), 0)
        check("tooling() reads records past a BOM and text", C.tooling("SELECT Id", "o") == [{"Id": "1"}])
        bad = _json.dumps({"status": 1, "name": "INVALID_SESSION", "message": "Session expired"})
        C.subprocess.run = fake(bad.encode(), 1)
        try:
            C.tooling("SELECT Id", "o")
            check("tooling() stops on a failed sf call", False)
        except SystemExit as e:
            check("failure message carries sf's own message",
                  "Session expired" in str(e) and "KeyError" not in str(e), str(e))
        C.subprocess.run = fake(b"", 1, b"No authorization found for o")
        try:
            C.tooling("SELECT Id", "o")
            check("tooling() stops on empty output", False)
        except SystemExit as e:
            check("empty output falls back to stderr", "No authorization found" in str(e), str(e))
    finally:
        C.subprocess.run = real


def _write_csv(path: Path, header: list, rows: list) -> None:
    with open(path, "w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(header)
        w.writerows(rows)


def test_merge_label_csvs(tmp: Path) -> None:
    print("merge_label_csvs:")
    a, b, out = tmp / "ml_a", tmp / "ml_b", tmp / "ml_out"
    a.mkdir(); b.mkdir()
    hdr = ["type", "field", "translation"]
    _write_csv(a / "de.csv", hdr, [["custom-label", "Hello", "Hallo"]])
    _write_csv(b / "de.csv", hdr, [["ui-label", "Save", "Speichern"], ["ui-label", "Back", "Zurueck"]])
    _write_csv(a / "fr.csv", hdr, [["custom-label", "Hello", "Bonjour"]])
    r = run(SCRIPTS / "merge_label_csvs.py", a, b, out)
    rows = list(csv.reader(open(out / "de.csv", newline="", encoding="utf-8")))
    check("merge: header once, rows from both folders", rows[0] == hdr and len(rows) == 4, str(rows))
    check("merge: custom labels first", rows[1][1] == "Hello" and rows[2][1] == "Save")
    check("merge: summary counts", "3 rows (1 custom labels + 2 app & UI)" in r.stdout, r.stdout)
    check("merge: file in one folder is kept", len(list(csv.reader(open(out / "fr.csv", encoding="utf-8")))) == 2)
    check("merge: one-sided file warns", "fr.csv is only in" in r.stderr, r.stderr)
    # header mismatch and missing folder fail
    _write_csv(b / "fr.csv", ["type", "other", "translation"], [["x", "y", "z"]])
    bad = subprocess.run([PY, str(SCRIPTS / "merge_label_csvs.py"), str(a), str(b), str(tmp / "ml_o2")],
                         capture_output=True, text=True)
    check("merge: header mismatch exits non-zero", bad.returncode != 0 and "header mismatch" in bad.stderr, bad.stderr)
    bad = subprocess.run([PY, str(SCRIPTS / "merge_label_csvs.py"), str(tmp / "nope"), str(b), str(tmp / "ml_o3")],
                         capture_output=True, text=True)
    check("merge: missing folder exits non-zero", bad.returncode != 0 and "folder not found" in bad.stderr)


def test_prefill_from_stf(tmp: Path) -> None:
    print("prefill_from_stf:")
    import prefill_from_stf as P
    stf = tmp / "stf" / "nested"
    stf.mkdir(parents=True)
    f = stf / "Bilingual_de_2026-01-01.stf"
    f.write_bytes(("# Bilingual export\n"
                   "------------------\nTRANSLATED\n"
                   "CustomField.Account.Foo.FieldLabel\tFoo\tFuu\t-\n"
                   "PicklistValue.Account.Stage.Open\tOpen\tOffen\t-\n"
                   "LayoutSection.Account.Acct Layout.Info_3\tInfo\tInfos\t-\n"
                   "CustomLabel.Hi\tHi\t\t-\n"
                   "CustomLabel.Only\tOnly\n").encode("utf-8-sig"))
    t = P.parse_bilingual(str(f))
    check("stf: parses translated rows", t.get("CustomField.Account.Foo.FieldLabel") == "Fuu")
    check("stf: skips blank translation and short rows", "CustomLabel.Hi" not in t and "CustomLabel.Only" not in t)
    check("stf: keys drop __c", P.stf_keys({"type": "field-label", "component": "Account", "field": "Foo__c"})
          == ["CustomField.Account.Foo.FieldLabel"])
    check("stf: Task also tries Activity", P.stf_keys({"type": "field-label", "component": "Task", "field": "X__c"})
          == ["CustomField.Task.X.FieldLabel", "CustomField.Activity.X.FieldLabel"])
    check("stf: unknown type has no keys", P.stf_keys({"type": "nope"}) == [])
    check("stf: standard value lower-cases set name",
          "PicklistValue.Standard.accountContactMultiRoles.V" in
          P.stf_keys({"type": "standard-value", "component": "AccountContactMultiRoles", "masterLabel": "V"}))
    pre = P.build_prefix_index(t)
    check("stf: prefix index strips _<n>", pre.get("LayoutSection.Account.Acct Layout.Info") == "Infos")
    row = {"type": "layout-section", "component": "Account", "field": "Acct Layout", "masterLabel": "Info"}
    check("stf: layout section matches by prefix", P.lookup(row, t, pre) == "Infos")
    check("stf: non-prefix type needs exact key",
          P.lookup({"type": "custom-label", "field": "Nope"}, t, pre) is None)

    cdir = tmp / "stf_csv"
    cdir.mkdir()
    hdr = ["file", "type", "component", "field", "masterLabel", "translation"]
    _write_csv(cdir / "de.csv", hdr, [
        ["translations/de.translation-meta.xml", "field-label", "Account", "Foo__c", "", ""],
        ["translations/de.translation-meta.xml", "field-label", "Account", "Zed__c", "", ""]])
    sd = str(tmp / "stf")
    r = run(SCRIPTS / "prefill_from_stf.py", cdir, "--stf-dir", sd)
    check("stf: report-only leaves CSV untouched", list(csv.DictReader(open(cdir / "de.csv", encoding="utf-8")))[0]["translation"] == "")
    check("stf: report counts 1 / 2", "TOTAL matched 1 / 2" in r.stdout, r.stdout)
    run(SCRIPTS / "prefill_from_stf.py", cdir, "--stf-dir", sd, "--write")
    got = list(csv.DictReader(open(cdir / "de.csv", encoding="utf-8")))
    check("stf: --write fills matched row only", got[0]["translation"] == "Fuu" and got[1]["translation"] == "")
    # CSV language with no export -> exit non-zero
    _write_csv(cdir / "xx.csv", hdr, [["translations/xx.translation-meta.xml", "field-label", "A", "B", "", ""]])
    bad = subprocess.run([PY, str(SCRIPTS / "prefill_from_stf.py"), str(cdir), "--stf-dir", sd],
                         capture_output=True, text=True)
    check("stf: CSV with no export exits non-zero", bad.returncode != 0 and "xx.csv" in bad.stderr, bad.stderr)
    bad = subprocess.run([PY, str(SCRIPTS / "prefill_from_stf.py"), str(cdir), "--stf-dir", str(tmp / "empty_none")],
                         capture_output=True, text=True)
    check("stf: no exports exits non-zero", bad.returncode != 0)


def test_apply_layout_verdicts(tmp: Path) -> None:
    print("apply_layout_verdicts:")
    import json
    import openpyxl
    from sf_languages import name as lang_name
    ev = f"{lang_name('de')} Existing Value"
    tr = f"{lang_name('de')} Translation"
    hdr = ["type", "component", "field", "masterLabel", ev, tr, "Layout Section Status"]
    wbp = tmp / "alv.xlsx"
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Fields"
    ws.append(hdr)
    ws.append(["Do Not Edit"] + [None] * 6)
    ws.append(["layout-section", "Account", "L1", "Info", "", "Infos", ""])
    ws.append(["layout-section", "Account", "L1", "System", "", "", ""])
    ws.append(["layout-section", "Account", "L1", "Mystery", "", "", ""])
    ws.append(["field-label", "Account", "Foo__c", "", "", "", ""])
    wb.save(wbp)
    vp = tmp / "verdicts.json"
    vp.write_text(json.dumps({
        "_meta": {"languages": ["de"], "probe_language": "ja"},
        "verdicts": {"Account|L1|Info": {"editable": True},
                     "Account|L1|System": {"editable": False, "labels": {"de": "System-DE"}}}}),
        encoding="utf-8")
    r = run(SCRIPTS / "apply_layout_verdicts.py", wbp, "--verdicts", vp, "--dry-run")
    check("alv: dry run counts verdicts", "1 editable, 1 Salesforce-owned" in r.stdout, r.stdout)
    check("alv: dry run writes nothing", openpyxl.load_workbook(wbp).sheetnames == ["Fields"])
    run(SCRIPTS / "apply_layout_verdicts.py", wbp, "--verdicts", vp)
    wb2 = openpyxl.load_workbook(wbp)
    main_rows = [r_[3] for r_ in wb2["Fields"].iter_rows(min_row=2, values_only=True) if r_[0] == "layout-section"]
    check("alv: editable and unverified stay on main tab", sorted(main_rows) == ["Info", "Mystery"], str(main_rows))
    ex = wb2["Salesforce-Owned"]
    data = [r_ for r_ in ex.iter_rows(min_row=5, values_only=True) if r_[0] == "layout-section"]
    check("alv: owned row moved", len(data) == 1 and data[0][3] == "System", str(data))
    check("alv: rendered text filled", data[0][4] == "System-DE", str(data))
    check("alv: evidence set", data[0][6] == "Org rendering (probe language)")
    check("alv: translation column marked not read", ex.cell(3, 6).value == tr + " (not read)")
    check("alv: backup written", len(list(tmp.glob("alv_PRE-verdicts_*.xlsx"))) == 1)
    # idempotent: a second run leaves the same row sets
    run(SCRIPTS / "apply_layout_verdicts.py", wbp, "--verdicts", vp)
    wb3 = openpyxl.load_workbook(wbp)
    again = [r_[3] for r_ in wb3["Salesforce-Owned"].iter_rows(min_row=5, values_only=True) if r_[0] == "layout-section"]
    main2 = [r_[3] for r_ in wb3["Fields"].iter_rows(min_row=2, values_only=True) if r_[0] == "layout-section"]
    check("alv: second run is stable", again == ["System"] and sorted(main2) == ["Info", "Mystery"], f"{again} {main2}")
    # empty verdicts refused
    ep = tmp / "empty_verdicts.json"
    ep.write_text("{}", encoding="utf-8")
    bad = subprocess.run([PY, str(SCRIPTS / "apply_layout_verdicts.py"), str(wbp), "--verdicts", str(ep)],
                         capture_output=True, text=True)
    check("alv: empty verdicts refused", bad.returncode != 0 and "empty" in (bad.stderr + bad.stdout))


def test_prevalidate_payload(tmp: Path) -> None:
    print("prevalidate_payload:")
    import io
    import contextlib
    import prevalidate_payload as V
    ns = "http://soap.sforce.com/2006/04/metadata"

    def build(name: str) -> Path:
        root = tmp / name
        d = root / "objectTranslations" / "Account-de"
        d.mkdir(parents=True)
        (d / "Account-de.objectTranslation-meta.xml").write_text(
            f'<?xml version="1.0"?><CustomObjectTranslation xmlns="{ns}">'
            '<recordTypes><name>Good</name><label>G</label></recordTypes>'
            '<recordTypes><name>Gone</name><label>X</label></recordTypes>'
            '<validationRules><name>VR_ok</name><errorMessage>m</errorMessage></validationRules>'
            '</CustomObjectTranslation>', encoding="utf-8")
        (d / "Stage__c.fieldTranslation-meta.xml").write_text(
            f'<?xml version="1.0"?><CustomFieldTranslation xmlns="{ns}"><label>L</label>'
            '<picklistValues><masterLabel>Open</masterLabel><translation>Offen</translation></picklistValues>'
            '<picklistValues><masterLabel>Bogus</masterLabel><translation>B</translation></picklistValues>'
            '</CustomFieldTranslation>', encoding="utf-8")
        (d / "Dead__c.fieldTranslation-meta.xml").write_text(
            f'<?xml version="1.0"?><CustomFieldTranslation xmlns="{ns}"><label>D</label></CustomFieldTranslation>',
            encoding="utf-8")
        t = root / "translations"
        t.mkdir()
        (t / "de.translation-meta.xml").write_text(
            f'<?xml version="1.0"?><Translations xmlns="{ns}">'
            '<customLabels><name>Keep</name><label>k</label></customLabels>'
            '<customLabels><name>Drop</name><label>d</label></customLabels></Translations>',
            encoding="utf-8")
        return root

    fields = [{"name": "Stage__c", "picklistValues": [{"label": "Open", "value": "Open"}]}]

    def fake_query(org, soql, tooling=False):
        if "RecordType" in soql:
            return [{"DeveloperName": "Good", "SobjectType": "Account"}]
        if "ValidationRule" in soql:
            return [{"ValidationName": "VR_ok", "EntityDefinition": {"QualifiedApiName": "Account"}}]
        return [{"Name": "Keep"}]

    def run_main(root: Path, lang: str, *extra: str):
        V._cache.clear()
        V.describe = lambda org, obj: {"fields": fields} if obj in ("Account",) else {}
        V.query = fake_query
        V.running_user_language = lambda org: lang
        argv = sys.argv
        sys.argv = ["prevalidate_payload.py", str(root), "-o", "fake", *extra]
        out = io.StringIO()
        try:
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
                try:
                    rc = V.main()
                except SystemExit as e:
                    rc = e.code
        finally:
            sys.argv = argv
        return rc, out.getvalue()

    saved = (V.describe, V.query, V.running_user_language)
    try:
        root = build("pv1")
        rc, out = run_main(root, "en_US")
        acct = root / "objectTranslations" / "Account-de"
        check("pv: report-only returns 0 and lists drops", rc == 0 and "WOULD DROP" in out, out)
        check("pv: report-only changes nothing", (acct / "Dead__c.fieldTranslation-meta.xml").exists()
              and "Bogus" in (acct / "Stage__c.fieldTranslation-meta.xml").read_text(encoding="utf-8"))
        check("pv: counts record type, label, picklist, field file",
              "recordType dropped" in out and "customLabel dropped" in out
              and "picklist values dropped" in out and "field file dropped (field absent)" in out, out)
        rc, out = run_main(root, "en_US", "--apply")
        ot = (acct / "Account-de.objectTranslation-meta.xml").read_text(encoding="utf-8")
        check("pv: apply drops unknown record type only", "Gone" not in ot and "Good" in ot and "VR_ok" in ot, ot)
        check("pv: apply drops absent __c field file", not (acct / "Dead__c.fieldTranslation-meta.xml").exists())
        st = (acct / "Stage__c.fieldTranslation-meta.xml").read_text(encoding="utf-8")
        check("pv: apply drops bad picklist value only", "Bogus" not in st and "Open" in st)
        lb = (root / "translations" / "de.translation-meta.xml").read_text(encoding="utf-8")
        check("pv: apply drops unknown custom label only", "Drop" not in lb and "Keep" in lb)
        rc, _ = run_main(build("pv2"), "de")
        check("pv: non-English running user refused", rc not in (0, None) and "language" in str(rc), str(rc))
        rc, _ = run_main(tmp / "pv_missing", "en_US")
        check("pv: payload without objectTranslations refused", rc not in (0, None), str(rc))
        fa = tmp / "force-app" / "pv3"
        fa.parent.mkdir()
        shutil.copytree(build("pv3"), fa)
        rc, _ = run_main(fa, "en_US", "--apply")
        check("pv: --apply inside force-app refused", rc not in (0, None) and "force-app" in str(rc), str(rc))
    finally:
        V.describe, V.query, V.running_user_language = saved


def main() -> None:
    with tempfile.TemporaryDirectory() as td:
        try:
            test_languages()
            test_any_language_end_to_end(Path(td))
            test_error_file_codes()
            test_make_manifest()
            test_api_version(Path(td))
            test_safeguards(Path(td))
            test_header_colours()
            test_namespaced_filter()
            test_verify_load_cp1252_console()
            test_classify_sf_json()
            test_merge_label_csvs(Path(td))
            test_prefill_from_stf(Path(td))
            test_apply_layout_verdicts(Path(td))
            test_prevalidate_payload(Path(td))
        except AssertionError as e:
            print(f"\n{e}", file=sys.stderr)
            sys.exit(1)
    print(f"\nAll {passed} checks passed.")


if __name__ == "__main__":
    main()
