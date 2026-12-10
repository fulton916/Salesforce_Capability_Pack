// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the version numbers. Called from run_tests.mjs with its shared `test` function.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const readJson = (f) => JSON.parse(readFileSync(path.join(here, "..", f), "utf-8"));

export async function run(test) {
  console.log("versions");
  const SEMVER = /^\d+\.\d+\.\d+$/;

  await test("manifest.json and package.json versions are plain x.y.z numbers", () => {
    assert.match(readJson("manifest.json").version, SEMVER);
    assert.match(readJson("package.json").version, SEMVER);
  });

  // The release tag is cut from manifest.json, so package.json must never drift from it.
  await test("package.json version equals manifest.json version", () => {
    assert.equal(
      readJson("package.json").version,
      readJson("manifest.json").version,
      "Bump version in both manifest.json and package.json (same number).",
    );
  });
}
