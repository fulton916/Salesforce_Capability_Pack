// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the line breaks of a long text on "All fields of this record" (issue 135): what the person did not touch is sent back
// byte for byte as it was stored. Called from run_tests.mjs with its shared `test` function. Made-up texts only.
import assert from "node:assert/strict";
import { sentLongText, sentLongTextPlan, longTextCount, readInput, BREAKS_NOTE, TRIM_NOTE } from "../tools/record-fields/record-fields-edit-logic.js";

const F = (o = {}) => ({ name: "Description", label: "Description", type: "textarea", length: 131072, updateable: true, nillable: true, picklistValues: [], referenceTo: [], ...o });
const box = (stored) => String(stored).replace(/\r\n?/g, "\n"); // what the browser's box holds
const send = (stored, typed) => sentLongText(typed, stored);
const parts = (s) => { const lines = [], breaks = []; let from = 0; const re = /\r\n|\n|\r/g; let m; while ((m = re.exec(s))) { lines.push(s.slice(from, m.index)); breaks.push(m[0]); from = m.index + m[0].length; } lines.push(s.slice(from)); return { lines, breaks }; };

// a small seeded random number generator, so a failure can be run again
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

export async function run(test) {
  const MIX = "alpha\r\nbeta\ngamma\rdelta\r\n\r\nomega\n\nlast";

  await test("long text: nothing typed gives back the stored text byte for byte, whatever the line breaks", () => {
    for (const s of ["a\r\nb\r\nc", "a\nb\nc", MIX, "a\rb\rc", "one", "", "a\r\n\r\n\nb"]) assert.equal(send(s, box(s)), s, JSON.stringify(s));
    assert.equal(send(null, ""), "");
    assert.equal(send("a\r\nb", "a\nb\nX\nb"), "a\r\nb\r\nX\r\nb", "added lines take the kind before them");
  });

  await test("long text: only \\r\\n, only \\n, a lone \\r: one word changed in the first, a middle and the last line", () => {
    for (const k of ["\r\n", "\n", "\r"]) {
      const s = ["one two", "three four", "five six", "seven eight"].join(k);
      assert.equal(send(s, box(s).replace("one", "ONE")), s.replace("one", "ONE"), `first, ${JSON.stringify(k)}`);
      assert.equal(send(s, box(s).replace("five", "FIVE")), s.replace("five", "FIVE"), `middle, ${JSON.stringify(k)}`);
      assert.equal(send(s, box(s).replace("eight", "EIGHT")), s.replace("eight", "EIGHT"), `last, ${JSON.stringify(k)}`);
    }
  });

  await test("long text: mixed breaks stay as they were when one word changes (first, middle and last line)", () => {
    for (const w of ["alpha", "gamma", "omega", "last", "delta"]) assert.equal(send(MIX, box(MIX).replace(w, "X" + w)), MIX.replace(w, "X" + w), w);
    assert.equal(readInput(F(), box(MIX).replace("gamma", "GAMMA"), { current: MIX }).value, MIX.replace("gamma", "GAMMA"));
  });

  await test("long text: lines added, removed, joined, split and moved", () => {
    const s = "a\r\nb\nc\rd\r\ne";
    assert.equal(send(s, "a\nb\nNEW\nc\nd\ne"), "a\r\nb\nNEW\nc\rd\r\ne", "added in the middle: the new break takes the kind before it, the others stay");
    assert.equal(send(s, "NEW\na\nb\nc\nd\ne"), "NEW\r\na\r\nb\nc\rd\r\ne", "added at the start: the kind after it (no break before)");
    assert.equal(send(s, "a\nb\nc\nd\ne\nNEW"), "a\r\nb\nc\rd\r\ne\r\nNEW", "added at the end: the kind before it");
    assert.equal(send(s, "a\nb\nd\ne"), "a\r\nb\nd\r\ne", "a line removed: the breaks of the others stay");
    assert.equal(send(s, "b\nc\nd\ne"), "b\nc\rd\r\ne", "first line removed");
    assert.equal(send(s, "a\nb\nc\nd"), "a\r\nb\nc\rd", "last line removed");
    assert.equal(send(s, "a\nb\ncd\ne"), "a\r\nb\ncd\re", "two lines joined: the joined line takes the break stored at its place, the rest by place");
    assert.equal(send(s, "a\nb\nc\nd1\nd2\ne"), "a\r\nb\nc\rd1\r\nd2\r\ne", "a line split: the new break takes the kind before it");
    assert.equal(send(s, "a\nc\nb\nd\ne"), "a\r\nc\rb\rd\r\ne", "two lines swapped: the line that is kept (c) takes its break along, the moved one takes the kind before it");
    assert.equal(send(s, "a\nb\nc\nd\n\ne"), "a\r\nb\nc\rd\r\n\r\ne", "an empty line added");
  });

  await test("long text: many equal or empty lines in a row (a match is ambiguous: the lines from the start and the end are matched first)", () => {
    // 5 empty lines with different breaks; one more empty line added in the middle: it is the line after the common beginning that is "new"
    const s = "a\r\n\n\r\n\n\r\nb"; // a, "", "", "", "", b with breaks \r\n \n \r\n \n \r\n
    assert.equal(send(s, "a\n\n\n\n\n\nb"), "a\r\n\n\r\n\n\r\n\r\nb", "a new empty line goes in front of b: the common beginning and end are kept, the new break takes the kind before it");
    // the tail break before b stays, and the whole text has the right number of breaks
    assert.equal(parts(send(s, "a\n\n\n\n\n\nb")).lines.length, 7);
    assert.equal(send(s, "a\n\n\n\nb"), "a\r\n\n\r\n\nb", "one empty line removed: the beginning keeps its breaks, the break of the removed line goes");
    const same = "x\n\n\n\n\n\n\ny"; // all \n, many empty lines: nothing can go wrong
    assert.equal(send(same, "x\n\n\n\n\n\n\n\ny"), "x\n\n\n\n\n\n\n\ny");
  });

  await test("long text: two separate changes keep every untouched break between them", () => {
    const s = ["l0", "l1", "l2", "l3", "l4", "l5", "l6", "l7"].map((l, i) => l + (i === 7 ? "" : ["\r\n", "\n", "\r"][i % 3])).join("");
    const typed = box(s).replace("l1", "L1").replace("l6", "L6");
    assert.equal(send(s, typed), s.replace("l1", "L1").replace("l6", "L6"));
    const two = box(s).replace("l1\n", "").replace("l5\n", "l5\nextra\n"); // one line removed, one added, 3 lines in between untouched
    const out = send(s, two);
    assert.equal(box(out), two);
    assert.equal(out, "l0\r\nl2\rl3\r\nl4\nl5\rextra\rl6\r\nl7", "the lines between the two changes keep their breaks");
    assert.equal(sentLongTextPlan(typed, s).uncertain, false);
  });

  await test("long text: everything replaced, emptied, typed back, and only the ends changed", () => {
    assert.equal(send(MIX, "brand\nnew\ntext"), "brand\r\nnew\ntext", "nothing in common: breaks by place, the missing one from the break before it");
    assert.equal(send(MIX, ""), "", "emptied");
    assert.equal(send(MIX, "  \n \n"), "", "only spaces and line breaks: empty, as Salesforce stores it");
    assert.equal(send(MIX, "\n\n  " + box(MIX) + "  \n"), MIX, "spaces and empty lines at the ends are removed, the rest is as stored");
    const edited = box(MIX).replace("beta", "BETA");
    assert.equal(send(MIX, send(MIX, edited)), MIX.replace("beta", "BETA"), "sending a sent text again changes nothing");
    assert.equal(send(MIX, box(MIX.replace("beta", "BETA")).replace("BETA", "beta")), MIX, "typed back to what it was");
    assert.equal(send("a\rb", "a\nb\nc"), "a\rb\rc");
  });

  await test("long text: the count, the length check and the shown value fit what is sent", () => {
    const f = F({ length: 20 });
    const cur = "aaaa\nbbbb\r\ncccc"; // 4 + 1 + 4 + 2 + 4 = 15
    const typed = "aaaa\nbbbb\ncccc\nddd"; // the new break takes the kind before it: \r\n -> 4+1+4+2+4+2+3 = 20
    const c = longTextCount(f, typed, cur);
    assert.equal(c.n, send(cur, typed).length); assert.equal(c.n, 20); assert.equal(c.over, false);
    assert.equal(longTextCount(f, typed + "d", cur).over, true);
    const ok = readInput(f, typed, { current: cur });
    assert.equal(ok.ok, true); assert.equal(ok.value, "aaaa\nbbbb\r\ncccc\r\nddd"); assert.equal(ok.display, "aaaa\nbbbb\ncccc\nddd", "the preview shows every break as one line break");
    const over = readInput(f, typed + "d", { current: cur });
    assert.equal(over.ok, false); assert.match(over.why, /has 21/);
    assert.equal(readInput(F(), "a\rb".replace("\r", "\n"), { current: "a\rb" }).display, "a\nb", "a lone \\r is shown as a line break too");
    assert.equal(readInput(F(), " a\nb ", { current: "a\r\nb" }).note, TRIM_NOTE);
    assert.equal(readInput(F(), "a\nb", { current: "a\r\nb" }).note, "", "breaks alone: no note");
  });

  await test("long text: too different to match line by line AND mixed breaks: the page says so before the save", () => {
    const lines = Array.from({ length: 6000 }, (_, i) => `line ${i}`), stored = lines.map((l, i) => l + (i === 5999 ? "" : i % 2 ? "\n" : "\r\n")).join("");
    const typed = lines.map((l, i) => (i % 2 ? `new ${i}` : l)).join("\n"); // every second line replaced: more than the line difference follows
    const plan = sentLongTextPlan(typed, stored);
    assert.equal(plan.uncertain, true);
    assert.equal(box(plan.text), typed, "the text is still what was typed");
    assert.match(readInput(F(), typed, { current: stored }).note, new RegExp(BREAKS_NOTE.slice(0, 30)));
    assert.match(longTextCount(F(), typed, stored).text, new RegExp(BREAKS_NOTE.slice(0, 30)));
    // a full replacement has nothing in common: nothing was untouched, so nothing is said
    assert.equal(sentLongTextPlan(lines.map((l) => "x" + l).join("\n"), stored).uncertain, false);
    // one kind of break everywhere: nothing can be changed by a wrong match
    assert.equal(sentLongTextPlan(typed, stored.replace(/\r\n/g, "\n")).uncertain, false);
  });

  await test("long text: 131,072 characters stay quick (one word, two changes, all empty lines, everything replaced)", () => {
    const lines = Array.from({ length: 9000 }, (_, i) => `row ${i} text`);
    let stored = lines.map((l, i) => l + (i === 8999 ? "" : ["\r\n", "\n", "\r"][i % 3])).join("");
    stored = stored.slice(0, 131072).replace(/[\r\n]+$/, "").replace(/\s+$/, "");
    assert.ok(stored.length > 120000, "a long text");
    const time = (label, typed, check) => { const t0 = performance.now(); const out = send(stored, typed); const ms = performance.now() - t0; console.log(`       ${label}: ${ms.toFixed(1)} ms`); assert.ok(ms < 1000, `${label} took ${ms} ms`); check(out); return ms; };
    const b = box(stored);
    time("one word", b.replace("row 4500 ", "ROW 4500 "), (o) => assert.equal(o, stored.replace("row 4500 ", "ROW 4500 ")));
    time("two changes", b.replace("row 100 ", "ROW 100 ").replace("row 8000 ", "ROW 8000 ").replace("row 5000 text\n", ""), (o) => assert.equal(box(o), b.replace("row 100 ", "ROW 100 ").replace("row 8000 ", "ROW 8000 ").replace("row 5000 text\n", "")));
    time("everything replaced", b.replace(/row/g, "xyz"), (o) => assert.equal(box(o), b.replace(/row/g, "xyz")));
    time("every second line replaced", b.split("\n").map((l, i) => (i % 2 ? l + "!" : l)).join("\n"), (o) => assert.equal(box(o), b.split("\n").map((l, i) => (i % 2 ? l + "!" : l)).join("\n")));
    const empties = "start" + "\r\n".repeat(30000) + "mid" + "\n".repeat(30000) + "end"; // about 60,000 empty lines
    const t0 = performance.now();
    const typed = box(empties).replace("start", "START").replace("end", "END");
    const out = sentLongText(typed, empties);
    const ms = performance.now() - t0; console.log(`       empty lines, two changes: ${ms.toFixed(1)} ms`);
    assert.equal(out, empties.replace("start", "START").replace("end", "END")); assert.ok(ms < 1000);
    const added = sentLongText(box(empties).replace("mid", "mid\n"), empties); // one empty line added: matched from the start and the end
    assert.equal(box(added), box(empties).replace("mid", "mid\n"));
    assert.equal(parts(added).breaks.length, 60001, "one break more");
  });

  await test("long text: random texts and edits (3000): the sent text is what was typed, and the unchanged beginning and end keep their breaks", () => {
    const rand = rng(135), pick = (a) => a[Math.floor(rand() * a.length)], int = (n) => Math.floor(rand() * n);
    const vocab = ["", "", "a", "b", "same", "two words", "x y z", "line", "end."], kinds = ["\r\n", "\n", "\r"];
    let withBreakChecks = 0, uncertainRounds = 0;
    for (let round = 0; round < 3000; round++) {
      const count = 1 + int(12), lines = Array.from({ length: count }, (_, i) => (i === 0 || i === count - 1 ? pick(vocab.filter(Boolean)) : pick(vocab)));
      const weights = rand() < 0.3 ? [kinds[int(3)]] : kinds; // sometimes one kind only
      const stored = lines.map((l, i) => l + (i === count - 1 ? "" : pick(weights))).join("");
      let typed = lines.slice();
      for (let e = 0, n = 1 + int(3); e < n; e++) {
        const op = int(8), at = int(typed.length + 1);
        if (op === 0 && typed.length) typed[Math.min(at, typed.length - 1)] += " more";
        else if (op === 1) typed.splice(at, 0, pick(vocab));
        else if (op === 2 && typed.length) typed.splice(Math.min(at, typed.length - 1), 1);
        else if (op === 3 && typed.length > 1) { const i = Math.min(at, typed.length - 2); typed.splice(i, 2, typed[i] + typed[i + 1]); }
        else if (op === 4 && typed.length) { const i = Math.min(at, typed.length - 1), w = typed[i].split(" "); typed.splice(i, 1, w[0], w.slice(1).join(" ")); }
        else if (op === 5 && typed.length > 1) { const i = Math.min(at, typed.length - 2); [typed[i], typed[i + 1]] = [typed[i + 1], typed[i]]; }
        else if (op === 6) typed = Array.from({ length: 1 + int(5) }, () => pick(vocab) + int(3));
        else if (op === 7 && rand() < 0.2) typed = [];
      }
      const typedText = typed.join("\n"), want = typedText.trim(), sent = sentLongText(typedText, stored);
      assert.equal(parts(sent).lines.join("\n"), want, `round ${round}: the text is what was typed\nstored ${JSON.stringify(stored)}\ntyped ${JSON.stringify(typedText)}\nsent ${JSON.stringify(sent)}`);
      if (want === stored.replace(/\r\n?/g, "\n")) assert.equal(sent, stored, `round ${round}: typed back`);
      const S = parts(stored), T = want.split("\n"), O = parts(sent);
      assert.equal(O.lines.length, T.length, "as many lines as typed");
      const plan = sentLongTextPlan(typedText, stored);
      if (plan.uncertain) { // only a lone \r next to an empty line can force this here: the page says so, and the text is still as typed
        assert.ok(/\r(?!\n)/.test(stored.replace(/\r\n/g, "")), `round ${round}: said uncertain without a lone \\r`); uncertainRounds++; continue;
      }
      let p = 0; while (p < S.lines.length && p < T.length && S.lines[p] === T[p]) p++;
      let q = 0; while (q < S.lines.length - p && q < T.length - p && S.lines[S.lines.length - 1 - q] === T[T.length - 1 - q]) q++;
      for (let i = 0; i < p && i < S.breaks.length && i < O.breaks.length; i++) { assert.equal(O.breaks[i], S.breaks[i], `round ${round}: break ${i} in the unchanged beginning ${JSON.stringify({ stored, typedText, sent })}`); withBreakChecks++; }
      for (let i = 0; i < q - 1; i++) { const so = S.lines.length - q + i, to = T.length - q + i; assert.equal(O.breaks[to], S.breaks[so], `round ${round}: break in the unchanged end ${JSON.stringify({ stored, typedText, sent })}`); withBreakChecks++; }
    }
    assert.ok(withBreakChecks > 3000, `checked ${withBreakChecks} breaks`);
    assert.ok(uncertainRounds < 90, `${uncertainRounds} of 3000 made-up texts had a break that had to be changed (a lone \\r before an empty line)`);
    console.log(`       3000 random texts: ${withBreakChecks} untouched breaks checked, ${uncertainRounds} said so on the page (lone \\r next to an empty line)`);
  });
}
