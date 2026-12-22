// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Why is this account in this territory, or not?". Called from run_tests.mjs with its shared `test` function.
// territory_measured.json is what Salesforce really did when 9 made-up accounts were saved with the rules on (developer org,
// 2026-12-21). The logic must never contradict it, and "may match" is allowed only for the cases listed here with their reason.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import { checkCriteria } from "../shared/criteria.js";
import { ADVICE, NOT_CHECKED, PLANNING_ADVICE, accountIdFrom, analyze, chooseModel, copyText, describeAccount, disagreeSummary, disagreeWarns, fieldsNeeded, howText, otherModelsText, pathText, territoryAnswer, unnamedText } from "../tools/territory-check/territory-check-logic.js";
import { Q, readTerritoryFacts } from "../tools/territory-check/territory-check-read.js";
import { DEMO_ACCOUNTS, DEMO_HINTS, DEMO_TERRITORY as T, demoFacts } from "../tools/territory-check/territory-check-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const text = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const M = JSON.parse(text("tests", "territory_measured.json"));
const NOW = new Date("2027-01-05T12:00:00.000Z");
const UTC = { timeZone: "UTC" };
const id = (prefix, n) => `${prefix}${String(n).padStart(12, "0")}AAA`;

// ---------- the measured results as facts ----------

// the measured file does not describe "Created By ID", which one case uses
const FIELDS = { ...M.fields, CreatedById: ["Created By ID", "reference", "CreatedBy", []] };
const rawDescribe = (fields) => ({ fields: Object.entries(fields).map(([name, [label, type, relationshipName, list]]) => ({ name, label, type, relationshipName, picklistValues: list.map(([value, l]) => ({ value, label: l })) })) });
const DESCRIBE = describeAccount(rawDescribe(FIELDS));
const READ = { state: "read" };
const PARTS = Object.fromEntries(["models", "members", "territories", "rules", "items", "links", "describe", "values"].map((p) => [p, READ]));
const MODEL = { id: "m1", name: "Model", state: "Active", lastRun: "", created: "" };

const facts = ({ values = {}, territories = [], rules = [], items = [], links = [], members = [], describe = DESCRIBE, parts = PARTS, models = [MODEL] } = {}) => ({
  tm: "on", readAt: NOW.toISOString(), account: { id: id("001", 1), name: "Account", created: "2026-01-01T00:00:00.000Z", lastModified: "2026-06-01T00:00:00.000Z", values },
  models, modelId: models[0]?.id || "", territories, rules, items, links, members, otherTerritories: [], describe, parts,
});

/** One territory "t" with one rule of these lines ([field, op, value]). */
function one(values, lines, { filter = "", describe = DESCRIBE, active = true } = {}) {
  return analyze(facts({
    values, describe, territories: [{ id: "t", name: "T" }], rules: [{ id: "r", name: "R", active, filter, objectType: "Account" }],
    items: lines.map(([field, op, value], i) => ({ ruleId: "r", field: field.includes(".") ? field : `Account.${field}`, op, value, sortOrder: i + 1 })),
    links: [{ ruleId: "r", territoryId: "t" }],
  }), UTC).territories.get("t");
}
const result = (values, line, opts) => one(values, [line], opts).result;

/** Case key -> [the accounts answered "may match", why]. Everything else must be exactly what Salesforce did. */
const ALL = Object.keys(M.accounts);
const WORD_DATE = "the rule compares with a word such as TODAY, so it depends on the day the rules ran";
const PUNCTUATION = "text ordering where a hyphen, space or other character comes before the first difference";
const MAY = {
  Ex06: [["A01", "A02", "A04", "A05"], WORD_DATE],
  Fi01: [["A01", "A03", "A04", "A06", "A08", "A09"], PUNCTUATION],
  Fi11: [["A01", "A02", "A04", "A05"], WORD_DATE],
  Fi12: [["A01", "A02", "A04", "A05"], WORD_DATE],
  Fi13: [ALL, WORD_DATE],
  Fi14: [ALL, WORD_DATE],
  Mo22: [["A03", "A06", "A08", "A09"], PUNCTUATION],
  Op32: [["A06"], PUNCTUATION], Op33: [["A06"], PUNCTUATION], Op34: [["A06"], PUNCTUATION], Op35: [["A06"], PUNCTUATION],
  Op71: [["A01", "A02", "A04", "A05"], WORD_DATE],
  Op84: [ALL, "the operator \"within\" was not measured"],
};

/** The measured territory trees as one set of facts. */
function trees(account) {
  const tid = new Map(M.territories.map((t, i) => [t.name, `t${i}`]));
  const rules = [];
  const items = [];
  const links = [];
  M.rules.forEach((r, i) => {
    rules.push({ id: `r${i}`, name: r.name, active: r.active, filter: r.filter || "", objectType: "Account" });
    r.items.forEach(([field, op, value], j) => items.push({ ruleId: `r${i}`, field, op, value, sortOrder: j + 1 }));
    r.territories.forEach(([name, inherited]) => links.push({ ruleId: `r${i}`, territoryId: tid.get(name), inherited }));
  });
  return facts({
    values: M.accounts[account], rules, items, links,
    territories: M.territories.map((t) => ({ id: tid.get(t.name), name: t.name, parentId: t.parent ? tid.get(t.parent) : "" })),
    members: M.territories.filter((t) => t.got[account]).map((t) => ({ territoryId: tid.get(t.name), cause: t.got[account] })),
  });
}
const demoModel = (n, modelId = "") => analyze(demoFacts(DEMO_ACCOUNTS[n].id, modelId, NOW), UTC);
const demoAnswer = (n, territory) => territoryAnswer(demoModel(n), territory);

export async function run(test) {
  await test("territory check: every measured rule case and account agrees with Salesforce, and 'may' only where listed", () => {
    let cells = 0;
    const may = {};
    for (const [k, field, op, value, got] of M.cases) {
      for (const a of ALL) {
        cells++;
        const r = result(M.accounts[a], [field, op, value]);
        const withName = one(M.accounts[a], [["Name", "startsWith", "ZZ_331"], [field, op, value]]).result;
        assert.equal(withName, r, `${k} ${a}: the first line is true for all`);
        if (r === "maybe") (may[k] ||= []).push(a);
        else assert.equal(r, got.includes(a) ? "yes" : "no", `${k} ${field} ${op} ${value} ${a}`);
      }
    }
    assert.deepEqual(may, Object.fromEntries(Object.entries(MAY).map(([k, v]) => [k, v[0]])));
    assert.equal(cells, M.cases.length * ALL.length);
  });

  await test("territory check: every measured territory x account agrees (rows added by hand as 'added by hand')", () => {
    const may = [];
    let cells = 0;
    for (const a of ALL) {
      const m = analyze(trees(a), UTC);
      for (const t of M.territories) {
        const v = [...m.territories.values()].find((x) => x.name === t.name);
        cells++;
        if (t.got[a] === "Territory2Manual") { assert.equal(v.inNow, "manual", `${t.name} ${a}`); continue; }
        assert.equal(v.inNow, t.got[a] ? "rule" : "no");
        if (v.result === "maybe") may.push(`${t.name}/${a}`);
        else assert.equal(v.result, t.got[a] ? "yes" : "no", `${t.name} ${a}`);
      }
    }
    assert.deepEqual(may, [], "no measured tree answer is left open");
    assert.equal(cells, M.territories.length * ALL.length);
  });

  await test("territory check: the new criteria.js options are off unless asked for", () => {
    const desc = { fields: { n: { type: "int" }, d: { type: "date" }, t: { type: "string" }, w: { type: "datetime" } } };
    const check = (field, op, value, v, opts) => checkCriteria({ criteria: [{ field, op, value }] }, { [field]: v }, desc, opts).state;
    for (const [args, off, on] of [
      [["n", "lessOrEqual", "5", null], "maybe", "no"],
      [["d", "notEqual", "2026-01-01", null], "yes", "no"],
      [["d", "lessThan", "2026-01-01", null], "maybe", "no"],
      [["n", "lessThan", "", 3], "maybe", "no"],
      [["n", "greaterThan", "1,000", 5], "maybe", "yes"],
      [["t", "greaterThan", "a", "b"], "maybe", "yes"],
      [["w", "greaterThan", "2026-01-01 08:00:00", "2026-02-01T00:00:00.000+0000"], "maybe", "yes"],
    ]) {
      const option = { blankOrderIsNo: true, blankDateIsNo: true, emptyLimitIsNo: true, numberList: true, textOrder: true, dateTimes: true };
      assert.equal(check(...args), off, `off: ${args}`);
      assert.equal(check(...args, option), on, `on: ${args}`);
    }
    for (const f of ["record-access", "case-routing"]) {
      for (const file of readdirSync(path.join(here, "..", "tools", f)).filter((x) => x.endsWith(".js"))) assert.doesNotMatch(text("tools", f, file), /textOrder|numberList|dateTimes|blankDateIsNo|blankOrderIsNo|emptyLimitIsNo/);
    }
  });

  await test("territory check: things that were not measured are 'may', never yes or no", () => {
    const d = describeAccount(rawDescribe({ P: ["P", "percent", null, []], T: ["T", "time", null, []], L: ["L", "location", null, []], E: ["E", "encryptedstring", null, []], C: ["C", "currency", null, []], CurrencyIsoCode: ["Cur", "picklist", null, []], B: ["B", "boolean", null, []], D: ["D", "date", null, []], S: ["S", "string", null, []] }));
    const v = { P: 5, T: "10:00", L: "x", E: "x", C: 5, B: true, D: "2026-01-01", S: "a" };
    for (const line of [["P", "equals", "5"], ["T", "equals", "10:00"], ["L", "within", "x"], ["E", "equals", "x"], ["C", "equals", "5"], ["B", "equals", "true"], ["D", "notEqual", ""], ["D", "notEqual", "TODAY"], ["D", "greaterThan", ""], ["S", "lessThan", ""], ["S", "includes", "a"], ["S", "weird", "a"], ["Missing", "equals", "a"], ["Contact.Name", "equals", "a"]]) {
      assert.equal(result(v, line, { describe: d }), "maybe", line.join(" "));
    }
    assert.equal(result(v, ["S", "equals", "a"], { describe: null }), "maybe", "describe not read");
    assert.equal(result({}, ["S", "equals", "a"], { describe: d }), "maybe", "value not read");
    assert.equal(one(v, []).result, "maybe", "a rule with no lines");
    assert.equal(one(v, [["S", "equals", "a"]], { describe: d, filter: "1 AND 2" }).result, "maybe", "filter numbers do not fit");
    assert.equal(one(v, [["S", "equals", "zzz"]], { describe: d, active: false }).result, "no", "a switched-off rule puts nobody there");
  });

  await test("territory check: hints for a label in a multi-select and an Id or API name in a lookup", () => {
    const tags = demoAnswer(1, T.partner).rules[0].lines[0];
    assert.equal(tags.result, "no");
    assert.match(tags.hint, /"Gold Tier" is the label of the value "Gold"/);
    assert.match(demoAnswer(1, T.owners).rules[0].lines[0].hint, /holds an Id/);
    const d = { ...DESCRIBE, recordTypes: [{ id: id("012", 1), name: "Big Client", developerName: "Big_Client" }] };
    const line = one(M.accounts.A08, [["RecordTypeId", "equals", "Big_Client"]], { describe: d }).rules[0].rule.lines[0];
    assert.match(line.hint, /API name of a record type/);
  });

  await test("territory check: a comma in a rule value is shown as 'or', with a hint for a number that looks like it has thousands separators", () => {
    const shown = (field, op, value) => one({}, [[field, op, value]]).rules[0].rule.lines[0].value;
    const d = describeAccount(rawDescribe({ S: ["S", "string", null, []], N: ["N", "int", null, []], D: ["D", "date", null, []], W: ["W", "datetime", null, []] }));
    const line = (field, op, value) => one({ S: "Ohio", N: 5, D: null, W: null }, [[field, op, value]], { describe: d }).rules[0].rule.lines[0];
    for (const op of ["equals", "notEqual", "contains", "notContain", "startsWith", "lessThan", "greaterThan", "lessOrEqual", "greaterOrEqual"]) assert.equal(line("S", op, "Texas,Oklahoma").value, "Texas or Oklahoma", op);
    assert.equal(line("S", "equals", "Texas,,Ohio").value, "Texas or (empty) or Ohio");
    assert.equal(line("D", "equals", "2026-01-01 00:00:00,2026-02-01 00:00:00").value, "2026-01-01 or 2026-02-01");
    assert.equal(line("W", "equals", "2026-01-01 08:00:00,2026-02-01 09:00:00").value, "2026-01-01 08:00:00 (UTC) or 2026-02-01 09:00:00 (UTC)");
    assert.equal(shown("Industry", "includes", "Banking,Energy"), "Banking or Energy");
    assert.equal(line("N", "greaterThan", "1,000").value, "1 or 000");
    assert.equal(line("N", "greaterThan", "1,000").hint, 'Salesforce reads the comma as "or": this is 1 or 000, not the one number 1,000.');
    assert.equal(line("N", "equals", "2,500,000").hint, 'Salesforce reads the comma as "or": this is 2 or 500 or 000, not the one number 2,500,000.');
    for (const v of ["5,10", "1000", "1,00"]) assert.equal(line("N", "equals", v).hint, "", v);
    assert.equal(line("S", "equals", "1,000").hint, "", "not a number field");

    const NOTE = ' Note: "1,000" in the rule "Central large" means 1 or 000, because Salesforce reads the comma as "or".';
    const own = demoAnswer(0, T.centralLarge);
    assert.equal(own.rules[0].lines[1].value, "1 or 000");
    assert.match(own.rules[0].lines[1].hint, /reads the comma as "or"/);
    assert.doesNotMatch(own.headline, /Note:/, "in, by the rule: the value is not quoted");
    assert.doesNotMatch(demoAnswer(0, T.central).headline, /Note:/, "the lower territory is named, its value is not quoted");
    const quoted = territoryAnswer(analyze(facts({
      describe: d, values: { N: 5 }, territories: [{ id: "t", name: "T" }], rules: [{ id: "r", name: "R", active: true, objectType: "Account" }],
      items: [{ ruleId: "r", field: "Account.N", op: "equals", value: "1,000", sortOrder: 1 }], links: [{ ruleId: "r", territoryId: "t" }],
    }), UTC), "t").headline;
    assert.match(quoted, /^Not in .*N equals 1 or 000\. Note: "1,000" in the rule "[^"]+" means 1 or 000, because Salesforce reads the comma as "or"\.$/);
    const copy = copyText(demoModel(0), own);
    assert.ok(copy.includes(own.headline));
    assert.match(copy, /2\. Employees is greater than 1 or 000\. Account: 2400\. Yes Note: Salesforce reads the comma/);
    assert.doesNotMatch(copy, /greater than 1,000/);
  });

  await test("territory check: a picklist value of the account is shown with its label where that differs, each value of a multi-select", () => {
    const has = (values, field) => one(values, [[field, "equals", "x"]]).rules[0].rule.lines[0].account;
    assert.equal(has({ Industry: "Banking" }, "Industry"), '"Banking" (label "Banking Services")');
    assert.equal(has({ Industry: "Energy" }, "Industry"), '"Energy"');
    const d = describeAccount(rawDescribe({ M: ["M", "multipicklist", null, [["Gold", "Gold Tier"], ["Silver", "Silver Tier"], ["Iron", "Iron"]]] }));
    const multi = (v) => one({ M: v }, [["M", "includes", "x"]], { describe: d }).rules[0].rule.lines[0].account;
    assert.equal(multi("Gold;Iron"), '"Gold" (label "Gold Tier") and "Iron"');
    assert.equal(multi("Gold;Silver"), '"Gold" (label "Gold Tier") and "Silver" (label "Silver Tier")');
    assert.equal(multi("Iron"), '"Iron"');
    assert.match(demoAnswer(1, T.west).headline, /Industry is "Banking" \(label "Banking Services"\)/);
  });

  await test("territory check: a date-time value of the account is shown in UTC, whatever the viewer's time zone", () => {
    const d = describeAccount(rawDescribe({ W: ["W", "datetime", null, []] }));
    const m = analyze(facts({
      describe: d, values: { W: "2026-02-01T23:30:05.000+0000" }, territories: [{ id: "t", name: "T" }], rules: [{ id: "r", name: "R", active: true, objectType: "Account" }],
      items: [{ ruleId: "r", field: "Account.W", op: "equals", value: "2026-01-01 08:00:00", sortOrder: 1 }], links: [{ ruleId: "r", territoryId: "t" }],
    }), { timeZone: "Asia/Tokyo" });
    const l = territoryAnswer(m, "t").rules[0].lines[0];
    assert.equal(l.account, "2026-02-01 23:30:05 (UTC)");
    assert.equal(l.value, "2026-01-01 08:00:00 (UTC)");
  });

  await test("territory check: only what of the rules was not read is named, and a count of 0 is not said", () => {
    for (const [unread, words] of [
      [["items"], "The lines of the rules could not be read"],
      [["links"], "Which rule is assigned to which territory could not be read"],
      [["items", "links"], "The lines of the rules and which rule is assigned to which territory could not be read"],
      [["rules", "items", "links"], "The rules could not be read"],
    ]) {
      const f = demoFacts(DEMO_ACCOUNTS[1].id, "", NOW);
      for (const p of unread) f.parts[p] = { state: "unreadable", raw: "boom" };
      const m = analyze(f, UTC);
      for (const territory of [T.desk, T.east]) assert.ok(territoryAnswer(m, territory).headline.includes(`${words}, so `), `${unread}: ${territoryAnswer(m, territory).headline}`);
    }
    const m = demoModel(0);
    assert.equal(disagreeSummary({ ...m, complete: false, undecided: [] }), "Not everything could be read, so this cannot be an all-clear.");
    assert.match(disagreeSummary({ ...m, complete: false }), /all-clear\. 1 territory could not be decided\.$/);
  });

  await test("territory check: the account field is read from an Id or a link; another record gets a plain message", () => {
    assert.equal(accountIdFrom(id("001", 1)).id, id("001", 1));
    assert.equal(accountIdFrom(`https://x.lightning.force.com/lightning/r/Account/${id("001", 2)}/view`).id, id("001", 2));
    assert.match(accountIdFrom(id("003", 1)).problem, /another kind of record/);
    assert.match(accountIdFrom("hello").problem, /not an account Id/);
    assert.match(accountIdFrom("").problem, /Enter/);
  });

  await test("territory check: the active model is chosen, else the newest; a model not active says so", () => {
    assert.equal(chooseModel([{ id: "a", state: "Planning", created: "2027" }, { id: "b", state: "Active", created: "2020" }]), "b");
    assert.equal(chooseModel([{ id: "a", state: "Planning", created: "2020-01-01" }, { id: "b", state: "Archived", created: "2026-01-01" }]), "b");
    assert.equal(chooseModel([]), "");
    const m = demoModel(0, demoFacts(DEMO_ACCOUNTS[0].id).models[1].id);
    assert.equal(m.model.state, "Planning");
    assert.match(copyText(m, null), /not active, so saving an account does not run its rules/);
    assert.match(otherModelsText(m), /Named accounts \(FY27 Sales territories\)/);
    assert.match(otherModelsText(demoModel(0)), /Planned West \(FY28 Planning\)/);
  });

  await test("territory check: each demo case has its headline", () => {
    const h = (n, territory) => demoAnswer(n, territory).headline;
    assert.equal(h(0, T.strategic), "The account is in Strategic, by the rules \"Strategic size\" and \"Strategic industry\".");
    assert.match(h(0, T.central), /^Not in Central, because Central only takes an account that no territory below it takes, and "Central Large" \(Global > Central > Central Large\) takes this one\.$/);
    assert.match(h(0, T.named), /added by hand by Riley Demo on 7 Oct 2026.*The rules would not put it there\./);
    assert.match(h(0, T.renewals), /could not be decided/);
    assert.equal(h(1, T.west), "Not in West, because Industry is \"Banking\" (label \"Banking Services\") and the rule \"West energy\" needs Industry equals Energy.");
    const east = demoAnswer(1, T.east);
    assert.equal(east.headline, 'Not in East, because the rule "East big or hot" does not match its filter logic 1 AND (2 OR 3): line 1 (Billing State/Province equals New York or Massachusetts) is No, Billing State/Province is "California"; line 2 (Annual Revenue is greater than 1000000) is No, Annual Revenue is 900000; line 3 (Account Rating equals Hot) is No, Account Rating is "Warm".');
    assert.equal(east.rules[0].logic, "1 AND (2 OR 3)");
    assert.deepEqual(east.rules[0].lines.map((l) => l.result), ["no", "no", "no"]);
    const two = demoAnswer(1, T.strategic);
    assert.deepEqual(two.rules.map((r) => r.result), ["no", "yes"]);
    assert.match(h(1, T.campaign), /no rule that is switched on/);
    assert.equal(h(1, T.centralBanks), "Not in Central Banks, because Billing State/Province is \"California\" and the rule \"Central states\" of \"Central\" above it needs Billing State/Province equals Texas or Oklahoma.");
    assert.equal(demoAnswer(1, T.campaign).rules[0].active, false);
    assert.match(h(1, T.finance), /although the rules say it should be/);
    assert.match(h(1, T.desk), /put there by a rule, but the rules as they are now would not put it there\. .*Billing State\/Province is "California"/);
    assert.equal(demoAnswer(1, T.global).headline, "Not in Global: no rule that is switched on is assigned to it, so the rules put no account there.");
    assert.equal(demoAnswer(1, "nothing"), null);
  });

  await test("territory check: rules that disagree list possible explanations from the facts, never as facts", () => {
    const finance = demoAnswer(1, T.finance);
    assert.equal(finance.advice, ADVICE);
    assert.ok(finance.explanations.some((e) => /could be because a rule .* changed on 15 Dec 2026.*after the account was last saved/.test(e)));
    assert.ok(finance.explanations.some((e) => /without ticking/.test(e)));
    assert.ok(finance.explanations.some((e) => /last run from Setup on 5 Nov 2026/.test(e)));
    assert.ok(!finance.explanations.some((e) => /account was created/.test(e)), "the rule is newer than the account");
    const m = demoModel(1);
    assert.deepEqual(m.disagree.map((t) => t.name).sort(), ["Finance", "Texas desk"]);
    assert.ok(m.undecided.length === 0);
    assert.equal(disagreeSummary(m), "");
    assert.deepEqual(demoModel(0).undecided.map((t) => t.name), ["Renewals"]);
    assert.match(disagreeSummary(demoModel(0)), /1 territory could not be decided/);
    assert.match(text("tools", "territory-check", "territory-check.js"), /class: disagreeWarns\(m\) \? "alert" : "", text: summary/);
    assert.equal(demoAnswer(0, T.strategic).explanations.length, 0);
    const clear = analyze(facts({ territories: [{ id: "t", name: "T" }] }), UTC);
    assert.match(disagreeSummary(clear), /^None:/);
  });

  await test("territory check: how the account got in, and a rule-made row with no rules found", () => {
    const m = demoModel(0);
    assert.deepEqual(m.inNow.map((t) => t.name), ["Central Large", "Named accounts", "Strategic"]);
    assert.equal(howText(m.territories.get(T.named.slice(0, 15)), m), "Added by hand by Riley Demo on 7 Oct 2026, 13:40");
    assert.equal(howText(m.territories.get(T.centralLarge.slice(0, 15)), m), "By a rule: \"Central large\"; from above: \"Central states\" of \"Central\"");
    assert.equal(territoryAnswer(m, T.centralLarge).headline, "The account is in Central Large, by the rule \"Central large\", and from above \"Central states\" of \"Central\".");
    const bare = analyze(facts({ territories: [{ id: "t", name: "T" }], members: [{ territoryId: "t", cause: "Territory2AssignmentRule" }] }), UTC);
    assert.match(territoryAnswer(bare, "t").headline, /no rules were found for this territory\. They may be hidden from you, or have been removed/);
    const hidden = analyze(facts({ territories: [{ id: "t", name: "T" }], links: [{ ruleId: "gone", territoryId: "t" }] }), UTC);
    assert.equal(hidden.territories.get("t").result, "maybe");
  });

  await test("territory check: a failed read is named and never becomes 'not in' or 'no rule'", () => {
    const north = demoModel(2);
    assert.equal(north.complete, false);
    const west = territoryAnswer(north, T.west);
    assert.match(west.headline, /in West, put there by a rule\. The lines of the rules could not be read/);
    const east = territoryAnswer(north, T.east);
    assert.match(east.headline, /is not in East\. The lines of the rules could not be read/);
    assert.equal(east.noRules, false);
    assert.equal(north.undecided.length, north.all.length);
    assert.match(disagreeSummary(north), /Not everything could be read/);
    assert.equal(west.rules[0].problem, "The lines of this rule could not be read.");
    assert.match(copyText(north, east), /Not read:\n {2}- Could not be read: the lines of the rules\./);
    assert.deepEqual(north.raws, ["The lines of the rules: INSUFFICIENT_ACCESS: example failure text"]);
    for (const part of ["members", "territories", "rules", "links", "describe", "values", "names", "models", "others"]) {
      const f = demoFacts(DEMO_ACCOUNTS[1].id, "", NOW);
      f.parts[part] = { state: "unreadable", raw: `boom ${part}` };
      const m = analyze(f, UTC);
      assert.equal(m.complete, false, part);
      assert.equal(m.failures.length, 1, part);
      assert.match(copyText(m, null), /Could not be read: /);
      assert.doesNotMatch(disagreeSummary(m), /^None/);
      if (part === "members") {
        assert.match(territoryAnswer(m, T.west).headline, /^Could not check whether the account is in West/);
        assert.match(copyText(m, null), /Territories the account is in now:\n {2}Could not be checked\./);
        assert.equal(m.disagree.length, 0);
      }
      if (part === "rules" || part === "links") assert.match(territoryAnswer(m, T.west).headline, /could not be read/);
    }
    const stopped = demoFacts(DEMO_ACCOUNTS[1].id, "", NOW);
    stopped.parts.rules = { state: "stopped" };
    assert.match(copyText(analyze(stopped, UTC), null), /Not read, because you pressed Stop: the assignment rules/);
  });

  await test("territory check: Territory Management off and no model", () => {
    assert.equal(demoFacts(DEMO_ACCOUNTS[3].id).tm, "off");
    const none = analyze(facts({ models: [] }), UTC);
    assert.equal(none.model, null);
    assert.match(copyText(demoModel(3), null), /is not turned on in this org/);
    assert.doesNotMatch(copyText(demoModel(3), null), /do not agree|is in now/);
  });

  await test("territory check: inherited rules, a lower territory, a hand-added child, a missing parent and a loop", () => {
    const rules = [{ id: "r", name: "All", active: true, objectType: "Account" }];
    const items = [{ ruleId: "r", field: "Account.Name", op: "startsWith", value: "ZZ", sortOrder: 1 }];
    const link = (t, inherited = true) => ({ ruleId: "r", territoryId: t, inherited });
    const run2 = (territories, links, extra = {}) => analyze(facts({ values: { Name: "ZZ" }, rules, items, territories, links, ...extra }), UTC);
    let m = run2([{ id: "p", name: "P" }, { id: "c", name: "C", parentId: "p" }, { id: "g", name: "G", parentId: "c" }], [link("p"), link("g")]);
    assert.equal(m.territories.get("p").result, "no", "a territory two levels down takes it");
    assert.deepEqual(m.territories.get("p").takers.map((t) => t.name), ["G"]);
    assert.equal(m.territories.get("c").result, "no", "a child without a rule of its own gets nobody");
    m = run2([{ id: "p", name: "P" }, { id: "c", name: "C", parentId: "p" }], [link("p")], { members: [{ territoryId: "c", cause: "Territory2Manual" }] });
    assert.equal(m.territories.get("p").result, "yes", "an account added by hand below does not count");
    m = run2([{ id: "a", name: "A", parentId: "gone" }, { id: "b", name: "B", parentId: "a" }], [link("a"), link("b", false)]);
    for (const t of ["a", "b"]) assert.equal(m.territories.get(t).result, "maybe", "something above cannot be seen, also higher up");
    assert.equal(m.territories.get("a").lost, true);
    assert.match(territoryAnswer(m, "a").notes.join(" "), /could not be seen/);
    assert.match(territoryAnswer(m, "b").headline, /may match or miss a rule of a territory above that cannot be seen/);
    m = run2([{ id: "a", name: "A", parentId: "gone" }], [link("a")], { values: { Name: "other" } });
    assert.equal(m.territories.get("a").result, "no", "a certain no stays no");
    m = run2([{ id: "a", name: "A", parentId: "b" }, { id: "b", name: "B", parentId: "a" }, { id: "c", name: "C", parentId: "b" }], [link("a"), link("b", false)]);
    assert.equal(m.territories.get("a").result, "maybe", "in a circle");
    assert.equal(m.territories.get("b").result, "maybe");
    assert.match(territoryAnswer(m, "b").headline, /form a circle/);
    assert.match(territoryAnswer(m, "a").notes.join(" "), /circle/);
    assert.equal(pathText(m.territories.get("c")), "(parents in a circle) > C");
  });

  // P holds "Above" (applies below), C under it holds "Own"
  const above = (values, { inherited = true, aboveActive = true, ownActive = true, links, territories, rules = [], items = [], members = [] } = {}) => analyze(facts({
    values, members,
    rules: [{ id: "s", name: "Above", active: aboveActive, objectType: "Account", lastModified: "2026-07-01T00:00:00.000Z" }, { id: "o", name: "Own", active: ownActive, objectType: "Account" }, ...rules],
    items: [{ ruleId: "s", field: "Account.Industry", op: "equals", value: "Energy", sortOrder: 1 }, { ruleId: "o", field: "Account.Rating", op: "equals", value: "Hot", sortOrder: 1 }, ...items],
    territories: territories || [{ id: "p", name: "P" }, { id: "c", name: "C", parentId: "p" }],
    links: links || [{ ruleId: "s", territoryId: "p", inherited }, { ruleId: "o", territoryId: "c", inherited: false }],
  }), UTC);
  const BOTH = { Industry: "Energy", Rating: "Hot" };
  const BANK = { Industry: "Banking", Rating: "Hot" };

  await test("territory check: a territory must also meet every active rule from above that applies below", () => {
    let m = above(BANK);
    assert.equal(m.territories.get("c").result, "no");
    let a = territoryAnswer(m, "c");
    assert.equal(a.headline, "Not in C, because Industry is \"Banking\" (label \"Banking Services\") and the rule \"Above\" of \"P\" above it needs Industry equals Energy.");
    assert.deepEqual(a.rules.map((r) => r.name), ["Own", "Above"]);
    assert.match(a.rules[1].scopeText, /From "P" above/);
    m = above(BOTH, { members: [{ territoryId: "c", cause: "Territory2AssignmentRule" }] });
    a = territoryAnswer(m, "c");
    assert.equal(a.headline, "The account is in C, by the rule \"Own\", and from above \"Above\" of \"P\".");
    assert.equal(a.rules.length, 2, "a rule from above is shown when it matches too");
    assert.equal(howText(m.territories.get("c"), m), "By a rule: \"Own\"; from above: \"Above\" of \"P\"");
    assert.equal(above(BANK, { inherited: false }).territories.get("c").result, "yes", "only this territory: not handed down");
    assert.equal(above(BANK, { aboveActive: false }).territories.get("c").result, "yes", "switched off: not handed down");
    // two levels, with a gap
    m = above(BANK, { territories: [{ id: "p", name: "P" }, { id: "m", name: "M", parentId: "p" }, { id: "c", name: "C", parentId: "m" }] });
    assert.equal(m.territories.get("c").result, "no");
    // no switched-on rule of its own: nobody, whatever is above
    m = above(BOTH, { ownActive: false });
    assert.equal(m.territories.get("c").result, "no");
    assert.equal(m.territories.get("c").why, "noRule");
    assert.equal(territoryAnswer(m, "c").rules.length, 1);
    // assigned here and above: counted and shown once; "only this territory" is decided by the own row alone
    m = above(BOTH, { links: [{ ruleId: "s", territoryId: "p", inherited: true }, { ruleId: "s", territoryId: "c", inherited: false }] });
    assert.equal(territoryAnswer(m, "c").rules.length, 1);
    assert.equal(m.territories.get("c").inheritOnly, false);
    assert.equal(above(BOTH).territories.get("c").inheritOnly, false);
    assert.equal(above(BOTH).territories.get("p").result, "no", "it goes to the lower one");
    assert.deepEqual(above(BOTH).territories.get("p").takers.map((t) => t.name), ["C"]);
    // a rule above that cannot be seen: yes becomes may, a certain no stays no
    const hidden = { links: [{ ruleId: "gone", territoryId: "p", inherited: true }, { ruleId: "o", territoryId: "c", inherited: false }] };
    m = above(BOTH, hidden);
    assert.equal(m.territories.get("c").result, "maybe");
    assert.match(territoryAnswer(m, "c").headline, /may match a rule of "P" above it that counts here too, but that rule could not be found/);
    assert.equal(above({ Rating: "Cold" }, hidden).territories.get("c").result, "no");
    // a change of a rule from above is one of the dates
    m = above(BANK, { members: [{ territoryId: "c", cause: "Territory2AssignmentRule" }] });
    assert.ok(territoryAnswer(m, "c").explanations.some((e) => /one from above that counts for it.*changed on 1 Jul 2026/.test(e)));
  });

  await test("territory check: an answer that could not be decided names the lines that may match, with the value and the reason", () => {
    assert.match(demoAnswer(0, T.renewals).headline, /could not be decided\. In doubt: line 1 of the rule "Renewing soon" may match: Renewal Date is "2027-03-01" and the line needs Renewal Date is less than TODAY \(the rule compares with a word such as TODAY/);
    const member = [{ territoryId: "c", cause: "Territory2AssignmentRule" }];
    const by = (op) => ({ rules: [{ id: "w", name: "Odd", active: true, objectType: "Account" }], items: [{ ruleId: "w", field: "Account.Industry", op, value: "x", sortOrder: 1 }], links: [{ ruleId: "w", territoryId: "p", inherited: true }, { ruleId: "o", territoryId: "c" }], members: member });
    assert.match(territoryAnswer(above(BOTH, by("within")), "c").headline, /still matches could not be decided.*line 1 of the rule "Odd" of "P" above it may match: Industry is "Energy"/);
    const hand = above(BOTH, { ...by("within"), members: [{ territoryId: "c", cause: "Territory2Manual" }] });
    assert.match(territoryAnswer(hand, "c").headline, /could not be decided\. In doubt: line 1 .* may match/);
    // the upper territory: the lines of the lower one are named
    const low = above(BOTH, { rules: [{ id: "w", name: "Odd", active: true, objectType: "Account" }], items: [{ ruleId: "w", field: "Account.Industry", op: "within", value: "x", sortOrder: 1 }], links: [{ ruleId: "s", territoryId: "p", inherited: true }, { ruleId: "w", territoryId: "c" }] });
    assert.match(territoryAnswer(low, "p").headline, /whether "C" .* takes this one\. In doubt there: line 1 of the rule "Odd" may match/);
  });

  await test("territory check: a switched-off rule is named when no switched-on rule is assigned", () => {
    assert.equal(demoAnswer(1, T.campaign).headline, "Not in Old campaign: no rule that is switched on is assigned to it, so the rules put no account there. Assigned but switched off: \"Spring campaign\" (the account matches it).");
    assert.match(territoryAnswer(above(BOTH, { ownActive: false }), "c").headline, /switched off: "Own" \(the account matches it\)\.$/);
    assert.match(territoryAnswer(above({ Rating: "Cold" }, { ownActive: false }), "c").headline, /"Own" \(the account does not match it\)\.$/);
  });

  /** One territory "T" with one rule "R" of these lines and this filter logic: the answer, and which line numbers caused a "no". */
  const logic = (values, lines, filter, members = []) => {
    const m = analyze(facts({
      values, members, territories: [{ id: "t", name: "T" }], rules: [{ id: "r", name: "R", active: true, filter, objectType: "Account" }],
      items: lines.map(([field, op, value], i) => ({ ruleId: "r", field: `Account.${field}`, op, value, sortOrder: i + 1 })),
      links: [{ ruleId: "r", territoryId: "t" }],
    }), UTC);
    const answer = territoryAnswer(m, "t");
    return { m, answer, caused: answer.rules[0].lines.filter((l) => l.fails).map((l) => l.n) };
  };
  const ENERGY = ["Industry", "equals", "Energy"];
  const HOT = ["Rating", "equals", "Hot"];
  const TEXAS = ["BillingState", "equals", "Texas"];
  const BIG = ["NumberOfEmployees", "greaterThan", "10"];
  const V = { Industry: "Energy", Rating: "Hot", BillingState: "Ohio", NumberOfEmployees: 5 };

  await test("territory check: the lines that caused a 'no' are named, with NOT and OR", () => {
    const not = logic(V, [ENERGY, HOT], "1 AND NOT 2");
    assert.deepEqual(not.caused, [2]);
    const SAID = 'the rule "R" does not match its filter logic 1 AND NOT 2: line 2 (Account Rating equals Hot) is Yes, Account Rating is "Hot", and the logic counts that against the rule';
    assert.equal(not.answer.headline, `Not in T, because ${SAID}.`);
    assert.equal(not.answer.rules[0].lines[1].note, "The logic counts this match against the rule.");
    const copy = copyText(not.m, not.answer);
    assert.ok(copy.includes("Yes This line is why the rule does not match. Note: The logic counts this match against the rule."), copy);
    assert.ok(!/Account: "Energy"\. Yes This line/.test(copy), "a line that did not decide is not marked");
    const there = logic(V, [ENERGY, HOT], "1 AND NOT 2", [{ territoryId: "t", cause: "Territory2AssignmentRule" }]).answer.headline;
    assert.ok(there.endsWith(`would not put it there. The rules do not match: ${SAID}.`), there);
    const both = logic({ ...V, Industry: "Banking" }, [ENERGY, HOT], "1 AND NOT 2");
    assert.deepEqual(both.caused, [1, 2]);
    const several = copyText(both.m, both.answer);
    assert.equal(several.split("This line counted against the rule.").length, 3, "several marked lines with filter logic");
    assert.doesNotMatch(several, /This line is why/);
    assert.match(copyText(...Object.values(logic(V, [TEXAS, BIG], "")).slice(0, 2)), /No This line is why the rule does not match\.[\s\S]*No This line is why/);
    assert.deepEqual(logic(V, [TEXAS, BIG], "1 OR 2").caused, [1, 2]);
    assert.deepEqual(logic(V, [TEXAS, BIG], "1 AND 2").caused, [1, 2]);
    assert.deepEqual(logic(V, [TEXAS, BIG, TEXAS], "(1 OR 2) AND 3").caused, [1, 2, 3]);
    assert.deepEqual(logic(V, [TEXAS, BIG, ENERGY, TEXAS], "1 AND 2 AND (3 OR 4)").caused, [1, 2], "line 4 is in an OR that line 3 meets");
    assert.deepEqual(logic(V, [TEXAS, ENERGY, BIG], "1 AND (2 OR 3)").caused, [1]);
    assert.deepEqual(logic(V, [ENERGY, TEXAS], "NOT (1 OR 2)").caused, [1]);
    assert.deepEqual(logic(V, [TEXAS, BIG, HOT], "1 AND (2 OR NOT 3)").caused, [1, 2, 3]);
    assert.deepEqual(logic(V, [ENERGY, TEXAS], "").caused, [2]);
    const many = [...Array(12).fill(ENERGY), HOT, TEXAS]; // Salesforce allows 10 lines: this is only the guard
    const over = logic(V, many, many.map((_, i) => (i === 12 ? `NOT ${i + 1}` : i + 1)).join(" AND "));
    assert.deepEqual(over.caused, []);
    assert.match(over.answer.headline, /does not match its filter logic 1 AND 2 .* AND 14\.$/);
  });

  const FOUR = describeAccount(rawDescribe(Object.fromEntries(["Alpha", "Beta", "Gamma", "Delta"].map((n) => [n, [n, "string", null, []]]))));
  /** One rule over lines "Alpha equals Y", "Beta equals Y" ... answered by `bits`. */
  const fourAnswer = (bits, filter, members = []) => {
    const names = ["Alpha", "Beta", "Gamma", "Delta"].slice(0, bits.length);
    const m = analyze(facts({
      describe: FOUR, members, values: Object.fromEntries(names.map((n, i) => [n, bits[i] ? "Y" : "N"])), territories: [{ id: "t", name: "T" }],
      rules: [{ id: "r", name: "R", active: true, filter, objectType: "Account" }], items: names.map((n, i) => ({ ruleId: "r", field: `Account.${n}`, op: "equals", value: "Y", sortOrder: i + 1 })),
      links: [{ ruleId: "r", territoryId: "t" }],
    }), UTC);
    return territoryAnswer(m, "t");
  };
  const LOGICS = ["1 OR 2", "1 AND (2 OR 3)", "1 AND ((2 AND 3) OR 4)", "1 AND NOT 2", "NOT (1 AND 2)", "1 AND NOT (2 AND 3)", "NOT ((1 OR 2) AND 3)", "(1 AND NOT 2) OR (3 AND NOT 4)", "NOT (1 OR 2)"];

  await test("territory check: with filter logic the headline states only what the marked lines show, never what to change", () => {
    let checked = 0;
    for (const filter of LOGICS) {
      const count = Math.max(...filter.match(/\d+/g).map(Number));
      // the truth of the logic worked out here, apart from the page's own parser
      const truth = new Function("b", `return ${filter.replace(/AND/g, "&&").replace(/OR/g, "||").replace(/NOT/g, "!").replace(/\d+/g, (n) => `b[${n - 1}]`)};`);
      for (let c = 0; c < 1 << count; c++) {
        const bits = Array.from({ length: count }, (_, i) => !!((c >> i) & 1));
        if (truth(bits)) continue;
        checked++;
        const turn = (mask) => bits.map((b, i) => ((mask >> i) & 1 ? !b : b));
        const enough = Array.from({ length: 1 << count }, (_, mask) => mask).filter((mask) => truth(turn(mask)));
        const smallest = enough.filter((mask) => !enough.some((o) => o !== mask && (o & mask) === o));
        const union = smallest.reduce((a, b) => a | b, 0);
        const expected = bits.map((b, i) => [b, i]).filter(([, i]) => (union >> i) & 1).map(([b, i]) => {
          const name = ["Alpha", "Beta", "Gamma", "Delta"][i];
          return `line ${i + 1} (${name} equals Y) is ${b ? "Yes" : "No"}, ${name} is "${b ? "Y" : "N"}"${b ? ", and the logic counts that against the rule" : ""}`;
        });
        const said = `the rule "R" does not match its filter logic ${filter}: ${expected.join("; ")}.`;
        const out = fourAnswer(bits, filter);
        assert.equal(out.headline, `Not in T, because ${said}`, `${filter} ${bits}`);
        assert.doesNotMatch(out.headline, /would|needs|could match if/);
        // there by a rule but not matching now: the same words after the page's own opening
        const there = fourAnswer(bits, filter, [{ territoryId: "t", cause: "Territory2AssignmentRule" }]).headline;
        assert.ok(there.endsWith(`The rules do not match: ${said}`), there);
        assert.doesNotMatch(there.split("The rules do not match: ")[1], /would|needs|could match if/);
      }
    }
    assert.equal(checked, 41);
  });

  await test("territory check: the count of undecided territories is a warning when something could not be seen", () => {
    const rule = [{ id: "r", name: "R", active: true, objectType: "Account" }];
    const open = ({ line = ["Industry", "within", "x"], territories = [{ id: "t", name: "T" }], links = [{ ruleId: "r", territoryId: "t" }], filter = "", items } = {}) => analyze(facts({
      values: { Industry: "Energy", Name: "a-b" }, territories, links, rules: [{ ...rule[0], filter }],
      items: items || [{ ruleId: "r", field: line[0].includes(".") ? line[0] : `Account.${line[0]}`, op: line[1], value: line[2], sortOrder: 1 }],
    }), UTC);
    for (const line of [["Industry", "within", "x"], ["Name", "greaterThan", "ab"]]) {
      const m = open({ line });
      assert.equal(m.undecided.length, 1, line.join(" "));
      assert.equal(disagreeWarns(m), false, line.join(" "));
      assert.equal(disagreeSummary(m), "No disagreement was found where the rules are certain. 1 territory could not be decided.");
    }
    assert.equal(disagreeWarns(demoModel(0)), false, "a word date");
    for (const [what, m] of Object.entries({
      "a field the user cannot see": open({ line: ["Hidden__c", "equals", "x"] }),
      "a rule that could not be found": open({ links: [{ ruleId: "gone", territoryId: "t" }] }),
      "a rule with no lines": open({ items: [] }),
      "a parent that cannot be seen": open({ line: ["Industry", "equals", "Energy"], territories: [{ id: "t", name: "T", parentId: "gone" }] }),
      "a lower territory with a field the user cannot see": analyze(facts({
        values: { Industry: "Energy" }, territories: [{ id: "p", name: "P" }, { id: "c", name: "C", parentId: "p" }],
        rules: [...rule, { id: "w", name: "W", active: true, objectType: "Account" }],
        items: [{ ruleId: "r", field: "Account.Industry", op: "equals", value: "Energy", sortOrder: 1 }, { ruleId: "w", field: "Account.Hidden__c", op: "equals", value: "x", sortOrder: 1 }],
        links: [{ ruleId: "r", territoryId: "p", inherited: true }, { ruleId: "w", territoryId: "c" }],
      }), UTC),
    })) {
      assert.equal(m.complete, true, what);
      assert.ok(m.undecided.length > 0, what);
      assert.equal(disagreeWarns(m), true, what);
      assert.match(disagreeSummary(m), /could not be seen, so this cannot be an all-clear\.$/, what);
    }
  });

  await test("territory check: only a line that caused the 'no' looks like a failure", () => {
    const met = logic(V, [TEXAS, ENERGY, BIG], "(1 OR 2) AND 3");
    assert.deepEqual(met.answer.rules[0].lines.map((l) => [l.result, l.fails]), [["no", false], ["yes", false], ["no", true]]);
    assert.ok(logic(V, [TEXAS, ENERGY], "1 OR 2").answer.rules[0].lines.every((l) => !l.fails), "a rule that matches has no failing line");
    assert.ok(logic(V, [ENERGY, TEXAS], "1 AND NOT 2").answer.rules[0].lines.every((l) => !l.fails));
    assert.match(text("tools", "territory-check", "territory-check.js"), /class: l\.fails \? "fails" : ""/);
    assert.match(text("tools", "territory-check", "territory-check.css"), /tr\.fails td/);
    assert.doesNotMatch(text("tools", "territory-check", "territory-check.css"), /tr\.no /);
  });

  await test("territory check: two failing rules are kept apart in the headline", () => {
    assert.match(territoryAnswer(above({ Industry: "Banking", Rating: "Cold" }), "c").headline, /needs Account Rating equals Hot; also Industry is "Banking" \(label "Banking Services"\) and the rule "Above" of "P" above it needs Industry equals Energy\.$/);
  });

  await test("territory check: a lower territory named is the one that really gets the account, also in a chain of three", () => {
    const m = analyze(trees("A01"), UTC);
    const answer = (name) => territoryAnswer(m, [...m.territories.values()].find((t) => t.name === name).id);
    for (const name of ["V3 P", "V3 K"]) assert.match(answer(name).headline, /and "V3 KK" \([^)]*V3 P > V3 K > V3 KK\) takes this one\.$/, name);
    assert.match(answer("V8 P").headline, /and "V8 K" \([^)]*\) takes this one\.$/);
    const rules = [{ id: "r", name: "All", active: true, objectType: "Account" }, { id: "w", name: "Odd", active: true, objectType: "Account" }];
    const items = [{ ruleId: "r", field: "Account.Name", op: "startsWith", value: "ZZ", sortOrder: 1 }, { ruleId: "w", field: "Account.Name", op: "within", value: "x", sortOrder: 1 }];
    const territories = [{ id: "p", name: "P" }, { id: "k", name: "K", parentId: "p" }, { id: "kk", name: "KK", parentId: "k" }];
    const chain = (links) => analyze(facts({ values: { Name: "ZZ" }, rules, items, territories, links: links.map(([ruleId, territoryId]) => ({ ruleId, territoryId, inherited: true })) }), UTC);
    const may = chain([["r", "p"], ["w", "k"], ["w", "kk"]]);
    assert.match(territoryAnswer(may, "p").headline, /could not be decided whether "K" \(P > K\) or "KK" \(P > K > KK\) takes this one\. In doubt in "K": .*In doubt in "KK": /);
    const which = chain([["r", "p"], ["r", "k"], ["w", "kk"]]);
    assert.equal(which.territories.get("p").result, "no");
    assert.match(territoryAnswer(which, "p").headline, /a territory below it takes this one, although it could not be decided which: "K" \(P > K\) or "KK" \(P > K > KK\)\.$/);
  });

  await test("territory check: without the model's territories only the number is said, never 'none' or 'other models'", () => {
    const noModels = (state) => {
      const f = demoFacts(DEMO_ACCOUNTS[0].id, "", NOW);
      Object.assign(f, { models: [], modelId: "", territories: [], rules: [], items: [], links: [], otherTerritories: [] });
      f.parts = { models: { state, raw: "" }, members: READ, describe: READ, values: READ };
      return f;
    };
    const noTerritories = (state) => {
      const f = demoFacts(DEMO_ACCOUNTS[0].id, "", NOW);
      Object.assign(f, { territories: [], otherTerritories: [] });
      f.parts.territories = { state, raw: state === "unreadable" ? "Only 3 of 40 rows were returned." : "" };
      return f;
    };
    const SAY = "The account is in 4 territories (all models together). Their names could not be read.";
    for (const f of [noModels("unreadable"), noModels("stopped"), noTerritories("unreadable"), noTerritories("stopped")]) {
      const m = analyze(f, UTC);
      assert.equal(unnamedText(m), SAY);
      assert.equal(otherModelsText(m), "");
      const copy = copyText(m, null);
      assert.ok(copy.includes(`Territories the account is in now:\n  ${SAY}`), copy);
      assert.doesNotMatch(copy, /None in this model|other models|could not be named/);
    }
    const one = noTerritories("unreadable");
    one.members = one.members.slice(0, 1);
    assert.equal(unnamedText(analyze(one, UTC)), "The account is in 1 territory (all models together). Its name could not be read.");
    one.members = [];
    assert.equal(unnamedText(analyze(one, UTC)), "The account is in 0 territories (all models together).");
    one.parts.members = { state: "unreadable", raw: "" };
    assert.equal(unnamedText(analyze(one, UTC)), "");
    assert.match(copyText(analyze(one, UTC), null), /Could not be checked\./);
    assert.equal(unnamedText(demoModel(0)), "");
    assert.match(copyText(analyze(facts({ models: [] }), UTC), null), /This org has no territory model, so no account is in a territory\./);
    assert.match(text("tools", "territory-check", "territory-check.js"), /unnamedText\(m\) \? el/);
  });

  await test("territory check: the checked territory comes before the list, on the page and in the copy", () => {
    const html = text("tools", "territory-check", "territory-check.html");
    const at = (s) => html.indexOf(s);
    assert.ok(at('id="accountPanel"') < at('id="checkPanel"') && at('id="checkPanel"') < at('id="inPanel"') && at('id="inPanel"') < at('id="disagreePanel"'));
    assert.match(html, /<h2>Check a territory<\/h2>/);
    const m = demoModel(1);
    const copy = copyText(m, territoryAnswer(m, T.west));
    const lines = copy.split("\n");
    assert.equal(lines[lines.findIndex((l) => l.startsWith("Territory model:")) + 2], "Checked territory: Global > West");
    assert.ok(copy.indexOf("Checked territory:") < copy.indexOf("Territories the account is in now:"));
    assert.ok(copy.indexOf("Territories the account is in now:") < copy.indexOf("Rules and territories that do not agree:"));
  });

  await test("territory check: the advice depends on the state of the model", () => {
    const state = (s) => {
      const f = demoFacts(DEMO_ACCOUNTS[1].id, "", NOW);
      f.models[0].state = s;
      return territoryAnswer(analyze(f, UTC), T.finance);
    };
    assert.equal(state("Active").advice, ADVICE);
    assert.equal(state("Planning").advice, PLANNING_ADVICE);
    assert.doesNotMatch(PLANNING_ADVICE, /tick|save/);
    for (const s of ["Archived", "Cloning", "ActivationFailed"]) assert.equal(state(s).advice, "", s);
    for (const s of ["Planning", "Archived"]) assert.ok(!state(s).explanations.some((e) => /without ticking|Territory Settings|would take it out/.test(e)), s);
    assert.ok(!copyText(demoModel(1), state("Archived")).includes("What to do"));
  });

  await test("territory check: ordering on a lookup's name is text ordering", () => {
    assert.equal(result({ "Owner.Name": "Alex Admin" }, ["OwnerId", "lessThan", "T"]), "yes");
    assert.equal(result({ "Owner.Name": "Zoe Owner" }, ["OwnerId", "lessThan", "T"]), "no");
  });

  await test("territory check: 1,000 territories with thousands of links are worked out in under a second", () => {
    const territories = Array.from({ length: 1000 }, (_, i) => ({ id: id("0MI", i), name: `T${i}`, parentId: i ? id("0MI", Math.floor((i - 1) / 4)) : "" }));
    const rules = Array.from({ length: 2000 }, (_, i) => ({ id: id("0Ir", i), name: `R${i}`, active: true, objectType: "Account" }));
    const items = rules.flatMap((r, i) => [1, 2, 3].map((n) => ({ ruleId: r.id, field: "Account.Name", op: "contains", value: i % 7 ? "x" : "Z", sortOrder: n })));
    const links = territories.flatMap((t, i) => [0, 1, 2, 3].map((n) => ({ ruleId: id("0Ir", (i * 4 + n) % 2000), territoryId: t.id, inherited: n % 2 === 0 })));
    const members = territories.slice(0, 200).map((t) => ({ territoryId: t.id, cause: "Territory2AssignmentRule" }));
    const start = performance.now();
    const m = analyze(facts({ values: { Name: "ZZ" }, territories, rules, items, links, members }), UTC);
    territoryAnswer(m, territories[999].id);
    copyText(m, null);
    assert.ok(performance.now() - start < 1000, `${performance.now() - start} ms`);
    assert.equal(m.all.length, 1000);
  });

  await test("territory check: the copy for a ticket has the account, model, where it is, the lines and what was not checked", () => {
    const m = demoModel(1);
    const copy = copyText(m, territoryAnswer(m, T.west), { orgName: "Example" });
    for (const s of ["Org: Example", "Account: Sample Bank", "Territory model: FY27 Sales territories (Active)", "- Global > Texas desk: By a rule: \"Texas only\"", "Checked territory: Global > West", "1. Industry equals Energy. Account: \"Banking\" (label \"Banking Services\"). No", "Rules and territories that do not agree: Global > Finance; Global > Texas desk.", ...NOT_CHECKED]) assert.ok(copy.includes(s), s);
    assert.equal(DEMO_HINTS.length >= 12, true);
    for (const h of DEMO_HINTS) if (h.territory) assert.ok(territoryAnswer(demoModel(DEMO_ACCOUNTS.findIndex((a) => a.id === h.account)), h.territory), h.text);
  });

  await test("territory check: reader: GET only, only the fields the rules use, a failed read is named, the names are retried without", async () => {
    const id = (prefix, n) => `${prefix}${String(n).padStart(12, "0")}`; // 15 characters: the reader refuses an 18-character Id whose checksum is wrong
    const acc = id("001", 1);
    const model = id("0MA", 1);
    const calls = [];
    const rows = {
      Territory2Model: [{ Id: model, Name: "M", State: "Active" }],
      ObjectTerritory2Association: [{ Territory2Id: id("0MI", 9), AssociationCause: "Territory2Manual", LastModifiedBy: { Name: "Sam" } }],
      ObjectTerritory2AssignmentRule: [{ Id: id("0Ir", 1), MasterLabel: "R", IsActive: true, ObjectType: "Account" }],
      ObjectTerritory2AssignmentRuleItem: [{ RuleId: id("0Ir", 1), Field: "Account.Industry", Operation: "equals", Value: "Energy", SortOrder: 1 }, { RuleId: id("0Ir", 1), Field: "Account.ParentId", Operation: "equals", Value: "X", SortOrder: 2 }],
      RuleTerritory2Association: [{ RuleId: id("0Ir", 1), Territory2Id: id("0MI", 1), IsInherited: false }],
    };
    const make = (override = () => null) => new SfApi({
      apiHost: "acme.my.salesforce.com", sessionId: "S",
      fetchImpl: async (url, o) => {
        calls.push({ url, method: o?.method || "GET", body: o?.body });
        const u = new URL(url);
        const ok = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
        const fail = (status, errorCode, message) => ({ ok: false, status, text: async () => JSON.stringify([{ errorCode, message }]) });
        if (u.pathname === "/services/data/") return ok([{ version: "67.0" }]);
        if (u.pathname.endsWith("/describe/")) return ok(rawDescribe(FIELDS));
        const soql = u.searchParams.get("q");
        const special = override(soql, fail);
        if (special) return special;
        const from = / FROM (\w+)/.exec(soql)[1];
        const records = from === "Account" && soql.includes("LastModifiedDate") ? [{ Id: acc, Name: "A", LastModifiedDate: "2026-01-01T00:00:00.000+0000" }]
          : from === "Account" ? [{ Id: acc, Industry: "Energy", ...(soql.includes("Parent.Name") ? { Parent: { Name: "Boss" } } : {}) }]
            : from === "Territory2" && soql.includes("WHERE Id IN") ? [{ Id: id("0MI", 9), Name: "Far", Territory2ModelId: id("0MA", 2) }]
              : from === "Territory2" ? [{ Id: id("0MI", 1), Name: "West" }] : rows[from];
        return ok({ records, totalSize: records.length, done: true });
      },
    });
    let f = await readTerritoryFacts(make(), { accountId: acc }, { now: NOW });
    assert.ok(calls.every((c) => c.method === "GET" && c.body === undefined), "only GET");
    assert.equal(f.modelId, model);
    assert.ok(Object.values(f.parts).every((p) => p.state === "read"), JSON.stringify(f.parts));
    assert.deepEqual(f.account.values, { Industry: "Energy", "Parent.Name": "Boss" });
    assert.equal(f.otherTerritories[0].name, "Far");
    const valueSelect = calls.map((c) => new URL(c.url).searchParams.get("q")).find((q) => q && q.startsWith("SELECT Id, Industry"));
    assert.equal(valueSelect, Q.values(["Id", "Industry", "Parent.Name"], acc));

    f = await readTerritoryFacts(make((q, fail) => (q.includes("Parent.Name") ? fail(400, "INVALID_FIELD", "no such column") : null)), { accountId: acc }, { now: NOW });
    assert.equal(f.parts.names.state, "unreadable");
    assert.equal(f.parts.values.state, "read");
    assert.deepEqual(f.account.values, { Industry: "Energy" });
    const m = analyze(f, UTC);
    assert.deepEqual(m.territories.get(id("0MI", 1).slice(0, 15)).rules[0].rule.lines.map((l) => l.result), ["yes", "maybe"]);

    f = await readTerritoryFacts(make((q, fail) => (q.includes("FROM RuleTerritory2Association") ? fail(403, "INSUFFICIENT_ACCESS", "no") : null)), { accountId: acc }, { now: NOW });
    assert.equal(f.parts.links.state, "unreadable");
    assert.match(f.parts.links.raw, /INSUFFICIENT_ACCESS: no/);

    f = await readTerritoryFacts(make((q, fail) => (q.includes("FROM ObjectTerritory2AssignmentRule WHERE") ? fail(400, "X", "no") : null)), { accountId: acc }, { now: NOW });
    assert.deepEqual([f.parts.rules.state, f.parts.items.state, f.parts.links.state], ["unreadable", "unreadable", "unreadable"]);

    f = await readTerritoryFacts(make((q, fail) => (q.includes("Territory2Model") && !q.includes("WHERE") ? fail(400, "INVALID_TYPE", "sObject type 'Territory2Model' is not supported.") : null)), { accountId: acc }, { now: NOW });
    assert.equal(f.tm, "off");

    f = await readTerritoryFacts(make((q) => (q.includes("FROM ObjectTerritory2Association") ? { ok: true, status: 200, text: async () => JSON.stringify({ records: [], totalSize: 3, done: true }) } : null)), { accountId: acc }, { now: NOW });
    assert.match(f.parts.members.raw, /Only 0 of 3 rows/);

    await assert.rejects(readTerritoryFacts(make((q, fail) => (q.includes("RuleTerritory2") ? fail(401, "INVALID_SESSION_ID", "expired") : null)), { accountId: acc }), /session has expired/);
    await assert.rejects(readTerritoryFacts(make(), { accountId: "001' OR Id != '" }), /account Id/);
  });

  await test("territory check: fields needed, and the page is registered and safe", () => {
    const need = fieldsNeeded([{ field: "Account.Industry" }, { field: "Account.OwnerId" }, { field: "Account.Nope" }, { field: "Contact.Name" }], DESCRIBE);
    assert.deepEqual(need, { plain: ["Industry"], names: ["Owner.Name"] });
    const tool = TOOLS.find((t) => t.id === "territory-check");
    assert.ok(tool && tool.title === "Why is this account in this territory, or not?");
    assert.equal(FEEDBACK_TOOLS["territory-check"], `${tool.title} (extension)`);
    for (const file of readdirSync(path.join(here, "..", "tools", "territory-check"))) {
      const src = text("tools", "territory-check", file);
      assert.match(src, /Copyright \(c\) 2026 Sean R Fulton/, file);
      assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|outerHTML|org-write|change-panel|method:|localStorage/, file);
      assert.doesNotMatch(src, /from "\.\.\/(?!\.\.)/, `${file}: no import from another tool`);
    }
  });
}
