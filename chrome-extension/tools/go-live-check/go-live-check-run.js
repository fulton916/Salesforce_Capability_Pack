// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// How one comparison runs, without any page: the guard that makes an old run harmless when the person changes the org or the
// direction, and the run itself, which shows each kind as soon as its lists are read. No DOM here, so the offline tests run it with
// fake orgs. Read-only: it only calls the readers it is given (GET through SfApi).

import { compareOrgs, accessCandidates, withFieldLabels } from "./go-live-check-logic.js";

/**
 * The run guard. One comparison at a time:
 * - `begin()` starts a run and returns its number; every older run stops being current.
 * - `cancel()` is for a change of org or direction: the running comparison stops being current (its reads stop at the next
 *   request and it never writes into the page again).
 * - `stop()` is the Stop button: the reads stop and the run ends with what it has (partial lists).
 * - `track(promise)` remembers the run's work; `idle()` waits until the old work has really ended, so a new comparison never
 *   runs beside an old one.
 */
export function createRunGuard() {
  let current = 0;
  let stopped = false;
  let active = Promise.resolve();
  return {
    begin() { current++; stopped = false; return current; },
    cancel() { current++; stopped = false; },
    stop() { stopped = true; },
    isCurrent: (run) => run === current,
    stopped: () => stopped,
    /** True when the reads of `run` should stop: the person pressed Stop, or the run is no longer the current one. */
    shouldStop: (run) => stopped || run !== current,
    track(promise) { active = Promise.resolve(promise).then(() => {}, () => {}); return promise; },
    idle: () => active,
  };
}

/**
 * Run one comparison.
 * - `read.from` / `read.to`: `(opts) => Promise<facts>` (the real one is `readOrgFacts(api, opts)`); they call `opts.onList(id, list)`
 *   when one list is done, `opts.onVersion(failed)`, `opts.progress(id, text)` and ask `opts.shouldStop()`.
 * - `readPermissions(candidates, {shouldStop, why})` -> Map (the real one is `readPermissionable`), `readLabels(rows, {shouldStop})` -> Map.
 * - `isCurrent()`: false once the run was replaced or cancelled: nothing more is passed to `onUpdate` or `onProgress`.
 * - `onUpdate(result, {finished, stopped, facts})`: called after every list that finishes; the last call has `finished: true`.
 * While lists are still coming, the kinds that need them are "reading": they have no rows and the verdict is never an all-clear.
 */
export async function runComparison({ fromOrg, toOrg, read, readPermissions, readLabels, shouldStop, isCurrent, onUpdate, onProgress = () => {} }) {
  const facts = { from: { lists: {}, versionListFailed: false }, to: { lists: {}, versionListFailed: false } };
  const perm = { started: false, pending: false, map: new Map(), why: new Map() };
  const labels = new Map();
  const labelled = new Set();
  let readsDone = false;
  let inflight = 0;
  let last = null;

  const emit = () => {
    if (!isCurrent()) return;
    const finished = readsDone && !perm.pending && inflight === 0;
    const result = compareOrgs(facts.from, facts.to, {
      fromOrg, toOrg, permissionable: perm.map, permissionWhy: perm.why, reading: !readsDone,
      permissionPending: perm.pending || (!readsDone && !perm.started),
    });
    withFieldLabels(result, labels);
    last = result;
    onUpdate(result, { finished, stopped: !!shouldStop() && isCurrent(), facts });
    // labels people know from Setup, once a field kind is complete; a failed look-up leaves the API names
    for (const k of result.kinds) {
      if (!k.id.startsWith("fields") || k.state === "reading" || k.state === "notCompared" || labelled.has(k.id)) continue;
      labelled.add(k.id);
      const rows = k.rows.filter((r) => r.code !== "objectMissing" && !r.unchecked).map((r) => ({ key: r.key, object: r.object, apiName: r.api }));
      if (!rows.length || shouldStop()) continue;
      inflight++;
      Promise.resolve().then(() => readLabels(rows, { shouldStop })).then((m) => { for (const [key, v] of m || []) labels.set(key, v); }, () => {}).then(() => { inflight--; emit(); });
    }
  };

  const startPermissions = () => {
    const bothArrived = ["from", "to"].every((s) => facts[s].lists.fields && facts[s].lists.access);
    if (perm.started || !bothArrived) return;
    perm.started = true;
    const cands = accessCandidates(facts.from, facts.to);
    if (!cands.length || shouldStop()) return;
    perm.pending = true;
    readPermissions(cands, { shouldStop, why: perm.why }).then((m) => { perm.map = m; }, () => {}).then(() => { perm.pending = false; emit(); });
  };

  const side = (name) => read[name]({
    shouldStop,
    progress: (id, text, cls) => { if (isCurrent()) onProgress(name, id, text, cls); },
    onVersion: (failed) => { facts[name].versionListFailed = !!failed; },
    onList: (id, list) => {
      facts[name].lists[id] = list;
      if (!isCurrent()) return;
      startPermissions();
      emit();
    },
  }).then((f) => { if (f) { facts[name].versionListFailed = !!f.versionListFailed; facts[name].schema = f.schema; } });

  await Promise.all([side("from"), side("to")]);
  readsDone = true;
  startPermissions();
  emit();
  // wait for the permission and label look-ups that are still going
  while (isCurrent() && (perm.pending || inflight > 0)) await new Promise((r) => setTimeout(r, 5));
  if (isCurrent() && last) emit();
  return { result: last, stopped: !!shouldStop() && isCurrent() };
}
