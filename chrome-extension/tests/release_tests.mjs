// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the release build, the manifest permissions and the picker focus fix. Called from run_tests.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (f) => readFileSync(f, "utf-8").replace(/\r\n/g, "\n");

export async function run(test) {
  await test("release: the zip is built from a staging copy whose live reload is a no-op", () => {
    const y = read(path.join(here, "../..", ".github/workflows/release.yml"));
    assert.match(y, /cp -r chrome-extension stage/);
    assert.match(y, /cat > stage\/shared\/livereload\.js <<'STUB'/, "the packaged livereload.js is overwritten");
    assert.match(y, /export async function startLiveReload\(\) \{\}/, "the stub does nothing");
    assert.match(y, /Copyright \(c\) 2026 Sean R Fulton/, "the stub keeps the licence header");
    const stub = y.slice(y.indexOf("<<'STUB'"), y.indexOf("\n          STUB"));
    assert.ok(!/fetch|setInterval|127\.0\.0\.1/.test(stub), "the stub makes no request");
    assert.match(y, /cd stage && zip -r -X \.\.\/salesforce-capability-pack-extension\.zip \./, "the zip comes from the staging copy");
    assert.match(y, /-x "tests\/\*" "dev\/\*"/, "tests and dev stay out");
    assert.match(y, /cp LICENSE chrome-extension\/LICENSE/, "the licence is included");
    assert.match(y, /does not match manifest\.json version/, "the tag must equal the manifest version");
  });

  await test("release: the repo copy of livereload.js still reloads development copies", () => {
    const js = read(ext("shared/livereload.js"));
    assert.ok(js.includes("setInterval") && js.includes("/__version"));
  });

  await test("manifest: permissions are cookies, tabs and storage (no activeTab)", () => {
    const m = JSON.parse(read(ext("manifest.json")));
    assert.deepEqual(m.permissions, ["cookies", "tabs", "storage"]);
    assert.ok(!/activeTab/.test(read(ext("README.md"))));
  });

  await test("pickers: focus moved by the page does not open the empty hint list (first Explain click must land)", () => {
    const rec = read(ext("tools/record-access/record-access.js"));
    assert.match(rec, /if \(c\.skipOpen\) \{ c\.skipOpen = false; return; \}/);
    assert.match(rec, /combos\.b\.skipOpen = true; combos\.b\.input\.focus\(\)/);
    const ua = read(ext("tools/user-access/user-access.js"));
    assert.match(ua, /if \(c\.skipOpen\) \{ c\.skipOpen = false; return; \}/);
    assert.match(ua, /combos\.b\.skipOpen = !state\.cross\.on/);
  });
}
