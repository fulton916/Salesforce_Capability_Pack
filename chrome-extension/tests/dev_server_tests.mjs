// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The dev server only forwards /services/data/ paths (GitHub issue 72). This starts the real server with
// --no-org on a free port and sends raw requests: a bad path must get 403 before the "no org" 503.
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = path.join(here, "..");

function findPython() {
  for (const cmd of ["python3", "python"]) {
    const r = spawnSync(cmd, ["--version"], { encoding: "utf-8" });
    if (!r.error && r.status === 0) return cmd;
  }
  return null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/** Sends the path exactly as given (no normalising), with a Host header the server accepts. */
function get(port, p, extra = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method: "GET", headers: { Host: `127.0.0.1:${port}`, ...extra } }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.setTimeout(5000, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

async function waitUntilUp(port, child) {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`The dev server stopped at start (exit ${child.exitCode}).`);
    try {
      if ((await get(port, "/__version")) === 200) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("The dev server did not answer within 10 seconds.");
}

/** Sends a request with the given method; resolves to the status code. */
function send(port, p, method) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method, headers: { Host: `127.0.0.1:${port}` } }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.setTimeout(5000, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

export async function run(test) {
  console.log("dev server");

  await test("the dev server refuses paths outside /services/data/ (dot segments, encoded or not) before forwarding", async () => {
    const py = findPython();
    assert.ok(py, "No working Python found (tried python3 and python). This test needs one to start dev/dev_server.py.");
    const port = await freePort();
    const child = spawn(py, [path.join(ext, "dev", "dev_server.py"), "--no-org", "--port", String(port)], {
      stdio: "ignore",
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    });
    try {
      await waitUntilUp(port, child);
      const bad = [
        "/sf/services/data/../../secur/x",
        "/sf2/services/data/../../secur/x",
        "/sf/services/data/%2e%2e/%2e%2e/secur/x",
        "/sf/services/data/%2E%2e/x",
        "/sf/services/data/.%2e/x",
        "/sf/services/data/%2e./x",
        "/sf/services/data/v67.0/./x",
        "/sf/services/data/..%2fsecur",
        "/sf/services/data/..%2Fsecur",
        "/sf/services/data/v67.0%5c..%5cx",
        "/sf/services/data/v67.0\\x",
        "/sf/services/data/%252e%252e/x",
        "/sf/services/data/../../secur/x?q=1",
        "/sf/secur/x",
        "/sf2/secur/x",
        "/sf/services/data/%2e%2e;/x",
        "/sf/services/data/..;/x",
        "/sf/services/data/v67.0;a=b/x",
        "/sf/services/data/%u002e%u002e/x",
      ];
      for (const p of bad) assert.equal(await get(port, p), 403, p);
      const good = [
        "/sf/services/data/v67.0/query?q=SELECT+Id+FROM+Account+WHERE+Name+%3D+%27..%27",
        "/sf/services/data/v67.0/query?q=..%2f..",
        "/sf/services/data/v67.0/query?q=SELECT+Id+FROM+Account+WHERE+Name+%3D+%27a%3Bb%27",
        "/sf/services/data/v67.0/query?q=a;b",
        "/sf2/services/data/",
        "/sf/services/data/v67.0/sobjects/Account/describe/",
      ];
      for (const p of good) assert.equal(await get(port, p), 503, p); // passes the path check; no org
      assert.equal(await get(port, "/tools/compare-groups/compare-groups.html"), 200);
    } finally {
      child.kill();
    }
    assert.ok(!existsSync(path.join(ext, "dev", "__pycache__")), "dev/__pycache__ was created");
  });

  await test("the dev server adds the dev script for the changes switch to tool pages only with --no-org and changes=1 (never to anything else)", async () => {
    const py = findPython();
    assert.ok(py, "No working Python found.");
    const port = await freePort();
    const child = spawn(py, [path.join(ext, "dev", "dev_server.py"), "--no-org", "--port", String(port)], { stdio: "ignore", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    const body = (p) => new Promise((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path: p, headers: { Host: `127.0.0.1:${port}` } }, (res) => { let t = ""; res.setEncoding("utf8"); res.on("data", (c) => (t += c)); res.on("end", () => resolve(t)); }).on("error", reject);
    });
    try {
      await waitUntilUp(port, child);
      const page = "/tools/record-fields/record-fields.html";
      assert.ok((await body(`${page}?demo=1&changes=1`)).includes('<script type="module" src="/dev/dev-changes.js"></script>'));
      assert.ok(!(await body(`${page}?demo=1`)).includes("dev-changes"), "no parameter, no script");
      assert.ok(!(await body(`${page}?demo=1&changes=2`)).includes("dev-changes"));
      assert.ok(!(await body("/settings.html?changes=1")).includes("dev-changes"), "not Settings");
      assert.ok(!(await body("/tools/record-fields/record-fields.js?changes=1")).includes("dev-changes"), "not a script");
      assert.ok((await body("/dev/dev-changes.js")).includes("useDevStorage"), "the script itself is served");
    } finally {
      child.kill();
    }
  });

  await test("the dev server refuses Tooling API paths that run code, and cross-site requests on all four forwarding routes", async () => {
    const py = findPython();
    assert.ok(py, "No working Python found.");
    const port = await freePort();
    const child = spawn(py, [path.join(ext, "dev", "dev_server.py"), "--no-org", "--port", String(port)], { stdio: "ignore", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    try {
      await waitUntilUp(port, child);
      const bad = [
        "/sf/services/data/v67.0/tooling/executeAnonymous?anonymousBody=x",
        "/sf/services/data/v67.0/tooling/executeAnonymous/?anonymousBody=x",
        "/sf/services/data/v67.0/tooling/executeAnonymous/extra",
        "/sf/services/data/v1.0/tooling/executeAnonymous",
        "/sf/services/data/v67.0/tooling/runTestsAsynchronous",
        "/sf/services/data/v67.0/tooling/runTestsSynchronous",
        "/sf/services/data/v67.0/tooling/run",
        "/sf/services/data/v67.0/tooling//executeAnonymous",
        "/sf/services/data/v67.0//tooling///executeAnonymous",
        "/sf/services/data/v67.0/tooling/%65xecuteAnonymous",
        "/sf/services/data/v67.0/tooling/%2565xecuteAnonymous",
        "/sf/services/data/v67.0/tooling/EXECUTEANONYMOUS",
        "/sf/services/data/v67.0/ToolIng/ExecuteAnonymous",
        "/sf/services/data/v67.0/%74ooling/executeAnonymous",
        "/sf2/services/data/v67.0/tooling/executeAnonymous",
        "/sf/services/data/v67.0/tooling/%20executeAnonymous",
        "/sf/services/data/v67.0/tooling/%C2%A0executeAnonymous",
        "/sf/services/data/v67.0/tooling/+executeAnonymous",
        "/sf/services/data/v67.0/tooling/%EF%BC%A5xecuteAnonymous",
        "/sf/services/data/v67.0/tooling/%3FexecuteAnonymous",
        "/sf/services/data/v67.0/tooling/%E2%80%8BexecuteAnonymous",
        "/sf2/services/data/v67.0/tooling/%20executeAnonymous",
      ];
      for (const p of bad) assert.equal(await get(port, p), 403, p);
      const good = [
        "/sf/services/data/v67.0/tooling/query?q=SELECT+Id+FROM+ApexClass",
        "/sf/services/data/v67.0/tooling/query/01gxx-2000",
        "/sf/services/data/v67.0/tooling/sobjects/ApexClass/describe",
        "/sf2/services/data/v67.0/tooling/query?q=x",
      ];
      for (const p of good) assert.equal(await get(port, p), 503, p);

      const routes = [
        "/sf/services/data/v67.0/limits",
        "/sf2/services/data/v67.0/limits",
        "/sfmeta/read?type=SharingRules&names=Account",
        "/sf2meta/read?type=SharingRules&names=Account",
      ];
      const own = `http://127.0.0.1:${port}`;
      const badHeaders = [
        { "Sec-Fetch-Site": "cross-site" }, { "Sec-Fetch-Site": "same-site" }, { "Sec-Fetch-Site": "none" },
        { Origin: "https://evil.example" }, { Origin: "null" }, { Origin: `http://127.0.0.1:${port + 1}` },
        { Origin: `https://127.0.0.1:${port}` }, { "Sec-Fetch-Site": "same-origin", Origin: "https://evil.example" },
      ];
      // a second copy of a header counts too: good first, bad second
      const dupHeaders = [
        { "Sec-Fetch-Site": ["same-origin", "cross-site"] }, { Origin: [own, "https://evil.example"] },
        { "Sec-Fetch-Site": ["same-origin", "same-origin"], Origin: [own, "null"] },
      ];
      for (const r of routes) {
        for (const h of dupHeaders) assert.equal(await get(port, r, h), 403, `${r} ${JSON.stringify(h)}`);
        assert.equal(await get(port, r, { Origin: [own, own] }), 503, `${r} two good copies`);
        for (const h of badHeaders) assert.equal(await get(port, r, h), 403, `${r} ${JSON.stringify(h)}`);
        for (const h of [{}, { "Sec-Fetch-Site": "same-origin" }, { Origin: own }, { Origin: `http://localhost:${port}` }, { "Sec-Fetch-Site": "same-origin", Origin: own }]) {
          assert.equal(await get(port, r, h), 503, `${r} ${JSON.stringify(h)}`); // passes; no org
        }
      }
      // the version check and static pages stay reachable from anywhere
      assert.equal(await get(port, "/__version", { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" }), 200);
      assert.equal(await get(port, "/tools/compare-groups/compare-groups.html", { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" }), 200);
    } finally {
      child.kill();
    }
  });

  await test("the dev server's one metadata route (sharing rules): refuses other types and names before the org, 503 without an org, POST stays 405", async () => {
    const py = findPython();
    assert.ok(py, "No working Python found.");
    const port = await freePort();
    const child = spawn(py, [path.join(ext, "dev", "dev_server.py"), "--no-org", "--port", String(port)], { stdio: "ignore", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    try {
      await waitUntilUp(port, child);
      const bad = [
        "/sfmeta/read?type=CustomObject&names=Account", // not on the allow-list
        "/sfmeta/read?type=Flow&names=Account",
        "/sfmeta/read?type=SharingRules&names=Account%3C%2FfullNames%3E", // markup in a name
        "/sfmeta/read?type=SharingRules&names=Acc%20ount",
        "/sfmeta/read?type=SharingRules&names=1Account",
        "/sfmeta/read?type=SharingRules&names=Account,",
        "/sfmeta/read?type=SharingRules&names=",
        "/sfmeta/read?type=SharingRules",
        "/sfmeta/read?names=Account",
        "/sfmeta/read?type=SharingRules&names=A,B,C,D,E,F,G,H,I,J,K", // 11 names
        "/sfmeta/read?type=SharingRules&type=Flow&names=Account",
        "/sfmeta/read?type=SharingRules&names=Account&extra=1",
        "/sf2meta/read?type=Flow&names=Account",
        "/sfmeta/read?type=assignmentrules&names=Case", // the allowed type is spelled exactly
        "/sfmeta/read?type=escalationrules&names=Case", // the allowed type is spelled exactly
        "/sfmeta/read?type=EscalationRule&names=Case",
        "/sfmeta/read?type=EscalationRules&names=Case%3C%2FfullNames%3E",
        "/sfmeta/read?type=EscalationRules&names=",
        "/sfmeta/read?type=EscalationRules&names=Case&extra=1",
        "/sfmeta/read?type=AssignmentRule&names=Case",
        "/sfmeta/read?type=AssignmentRules&names=Case%3C%2FfullNames%3E",
        "/sfmeta/read?type=AssignmentRules&names=",
        "/sfmeta/read?type=AssignmentRules&type=SharingRules&names=Case",
        "/sfmeta/read?type=AssignmentRules&names=Case&extra=1",
        "/sf2meta/read?type=Workflow&names=Case",
      ];
      for (const p of bad) assert.equal(await get(port, p), 403, p);
      for (const p of ["/sfmeta/read?type=SharingRules&names=Account", "/sfmeta/read?type=SharingRules&names=Account,Case,My_Object__c", "/sf2meta/read?type=SharingRules&names=Account", "/sfmeta/read?type=AssignmentRules&names=Case", "/sf2meta/read?type=AssignmentRules&names=Case", "/sfmeta/read?type=EscalationRules&names=Case", "/sf2meta/read?type=EscalationRules&names=Case"]) {
        assert.equal(await get(port, p), 503, p); // allowed, but no org
      }
      for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
        assert.equal(await send(port, "/sfmeta/read?type=SharingRules&names=Account", m), 405, m);
        assert.equal(await send(port, "/sfmeta/read?type=AssignmentRules&names=Case", m), 405, m);
        assert.equal(await send(port, "/sfmeta/read?type=EscalationRules&names=Case", m), 405, m);
        assert.equal(await send(port, "/sf/services/data/v67.0/query", m), 405, m);
      }
      assert.equal(await get(port, "/sf/services/data/../x"), 403, "the /sf/ forwarding check is unchanged");
    } finally {
      child.kill();
    }
    // The request the server builds is fixed and escaped.
    const r = spawnSync(py, ["-c", "import sys; sys.path.insert(0, sys.argv[1]); import dev_server as d; print(d.meta_envelope('tok<&>', 'SharingRules', ['A', 'B_c']).decode())", path.join(ext, "dev")], { encoding: "utf-8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), '<?xml version="1.0" encoding="UTF-8"?><env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/" xmlns="http://soap.sforce.com/2006/04/metadata"><env:Header><SessionHeader><sessionId>tok&lt;&amp;&gt;</sessionId></SessionHeader></env:Header><env:Body><readMetadata><type>SharingRules</type><fullNames>A</fullNames><fullNames>B_c</fullNames></readMetadata></env:Body></env:Envelope>');
    const r2 = spawnSync(py, ["-c", "import sys; sys.path.insert(0, sys.argv[1]); import dev_server as d; print(d.META_TYPES); print(d.meta_args('type=AssignmentRules&names=Case')); print(d.meta_args('type=Workflow&names=Case'))", path.join(ext, "dev")], { encoding: "utf-8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.stdout.trim().replace(/\r/g, ""), "('SharingRules', 'AssignmentRules', 'EscalationRules')\n('AssignmentRules', ['Case'])\nNone");
    assert.ok(!existsSync(path.join(ext, "dev", "__pycache__")), "dev/__pycache__ was created");
  });

  await test("dev server --allow-changes: only PATCH and POST to the composite address pass, with the fixed checks; refused without the flag, for a non-developer org, with --no-org and for the second org", () => {
    const py = findPython();
    assert.ok(py, "No working Python found.");
    const r = spawnSync(py, [path.join(here, "dev_server_write_check.py")], { encoding: "utf-8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", PYTHONIOENCODING: "utf-8" } });
    const fails = r.stdout.split(/\r?\n/).filter((l) => l.startsWith("FAIL"));
    assert.deepEqual(fails, [], r.stdout.slice(-1500) + r.stderr.slice(-1500));
    assert.equal(r.status, 0, r.stderr.slice(-1500));
    assert.ok(r.stdout.includes("DONE") && (r.stdout.match(/^OK /gm) || []).length >= 60, "the checks ran");
    assert.ok(!existsSync(path.join(ext, "dev", "__pycache__")), "dev/__pycache__ was created");
  });

  await test("dev server --allow-changes: the real program refuses to start with --no-org, and a plain start still refuses PATCH and POST", async () => {
    const py = findPython();
    const r = spawnSync(py, [path.join(ext, "dev", "dev_server.py"), "--allow-changes", "--no-org", "--port", String(await freePort())], { encoding: "utf-8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, timeout: 15000 });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--allow-changes needs an org/);
    const port = await freePort();
    const child = spawn(py, [path.join(ext, "dev", "dev_server.py"), "--no-org", "--port", String(port)], { stdio: "ignore", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    try {
      await waitUntilUp(port, child);
      for (const m of ["PATCH", "POST", "PUT", "DELETE"]) assert.equal(await send(port, "/sf/services/data/v67.0/composite/sobjects", m), 405, m);
    } finally {
      child.kill();
    }
  });
}
