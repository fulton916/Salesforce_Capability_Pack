// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Search the Setup Audit Trail: the step-by-step filtering that keeps the page smooth with a very long list. Pure (no
// browser, no network). The page owns a list of changes that only ever grows at the end. The pipeline goes through that
// list a slice at a time (`step(budgetMs)`), so the browser can answer typing and clicking in between:
//   stage 1: the person (who the changes are about, only when a person is picked) and the people list;
//   stage 2: the words, the three lists and the two ticks, with the counts for each list.
// While changes arrive it looks only at the new ones. When the person, the words or a filter changes, the unfinished pass is
// dropped and a new one starts. `finish()` runs to the end at once; an export always calls it first, so a file never comes
// from a half-done pass. The result of any number of slices equals one `runFilters` over the whole list.

import { personMatcher, viewOne, createPeople, createTally, emptyFilters } from "./audit-trail-logic.js";

const CHUNK = 256; // changes between two looks at the clock

const facetSig = (f) => `${[...f.inc].sort().join("\u0001")}\u0002${[...f.exc].sort().join("\u0001")}`;
/** What the filters are, as one text: the pass starts again when it changes. The person is not in it (stage 1 has its own key). */
export const filterSignature = (f) => [f.search, f.delegateOnly ? 1 : 0, f.packageOnly ? 1 : 0, facetSig(f.section), facetSig(f.kind), facetSig(f.person)].join("\u0003");
const whoSignature = (w) => (w ? `${w.choice}|${w.person.id}|${w.person.username || ""}|${w.person.email || ""}|${w.person.name || ""}` : "");

/**
 * `now` gives milliseconds (performance.now in the browser, injectable for tests). Use: `setSource(list)` (the same
 * array while it grows; another array starts over), `configure(who, filters)` after anything changed, then `step(ms)` until it
 * returns true. `configure(who, filters, {rank})`: rank false leaves the order alone. Results: `base` (the changes about the person, or the whole list), `shown`, `counts`, `people`.
 */
export function createPipeline({ now = () => performance.now() } = {}) {
  let src = [];
  let who = null;
  let whoKey = "";
  let filtersKey = "";
  let matcher = null;
  let base = src;
  let doneA = 0;
  let peopleAcc = createPeople();
  let peopleMap = null;
  let tally = createTally(emptyFilters());
  let doneB = 0;
  let filters = emptyFilters();
  let rank = true;

  const resetA = () => {
    base = who ? [] : src;
    doneA = 0;
    peopleAcc = createPeople();
    peopleMap = null;
    matcher = who ? personMatcher(who.person) : null;
    resetB();
  };
  const resetB = () => {
    tally = createTally(filters, { rank });
    doneB = 0;
  };

  const api = {
    setSource(list) {
      if (list !== src || list.length < doneA) { src = list; resetA(); }
    },
    configure(newWho, newFilters, { rank: newRank = true } = {}) {
      filters = newFilters;
      rank = newRank;
      const wk = whoSignature(newWho);
      const fk = filterSignature(newFilters) + (newRank ? "" : "\u0004norank");
      if (wk !== whoKey) { who = newWho; whoKey = wk; filtersKey = fk; resetA(); } else if (fk !== filtersKey) { filtersKey = fk; resetB(); }
    },
    /** Works for about `budgetMs`. Returns true when everything in the list so far is done. */
    step(budgetMs) {
      const t0 = now();
      for (;;) {
        let did = false;
        if (doneA < src.length) {
          const end = Math.min(src.length, doneA + CHUNK);
          for (let i = doneA; i < end; i++) {
            const e = src[i];
            if (who) {
              const v = viewOne(e, who, matcher);
              if (v) { base.push(v); peopleAcc.add(v); }
            } else peopleAcc.add(e);
          }
          doneA = end;
          peopleMap = null;
          did = true;
        }
        if (doneB < base.length) {
          const end = Math.min(base.length, doneB + CHUNK);
          for (let i = doneB; i < end; i++) tally.add(base[i]);
          doneB = end;
          did = true;
        }
        if (!did) return true;
        if (now() - t0 >= budgetMs) return doneA >= src.length && doneB >= base.length;
      }
    },
    /** Runs to the end at once (an export calls this first). */
    finish() {
      while (!api.step(1e9)) { /* until idle */ }
    },
    get idle() { return doneA >= src.length && doneB >= base.length; },
    get base() { return base; },
    get shown() { return tally.shown; },
    /** {together, apart} when the search has two or more words (the words together come first), else null. */
    get groups() { return tally.groups; },
    get counts() { return tally.counts; },
    get parsed() { return tally.parsed; },
    /** The people in `base` ({id -> {id, name, username, label}}); built when asked, from the people seen so far. */
    get people() { return peopleMap || (peopleMap = peopleAcc.build()); },
    get checked() { return doneA; },
  };
  return api;
}
