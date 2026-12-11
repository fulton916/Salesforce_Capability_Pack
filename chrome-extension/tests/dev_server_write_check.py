# Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
# or distribute this software without written permission.

"""Offline check of dev/dev_server.py --allow-changes (run by tests/dev_server_tests.mjs; prints "OK ..." lines, exits 1 on a failure).

Starts a fake org (a local HTTP server that records what reaches it) and the real dev server handler in front of it, on free
local ports. No real org, no `sf`. Synthetic data only.
"""
import http.client
import importlib.util
import json
import socket
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("dev_server", HERE.parent / "dev" / "dev_server.py")
ds = importlib.util.module_from_spec(spec)
sys.dont_write_bytecode = True
spec.loader.exec_module(ds)

failures = []


def check(cond, what):
    if cond:
        print("OK", what)
    else:
        failures.append(what)
        print("FAIL", what)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


seen = []  # what reached the fake org: (method, path, headers dict, body bytes)


class FakeOrg(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n) if n else b""
        seen.append((self.command, self.path, dict(self.headers), body))
        out = json.dumps([{"id": "001000000000001AAA", "success": True, "errors": []}]).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    do_GET = do_POST = do_PATCH = do_PUT = do_DELETE = reply


class FakeLogin:
    def __init__(self, instance, edition="Developer Edition"):
        self.instance, self.token, self.edition = instance, "tok-123", edition

    def organization_type(self):
        if isinstance(self.edition, Exception):
            raise self.edition
        return self.edition

    def refresh(self):
        pass


org = ThreadingHTTPServer(("127.0.0.1", 0), FakeOrg)
threading.Thread(target=org.serve_forever, daemon=True).start()
instance = f"http://127.0.0.1:{org.server_address[1]}"


def start(allow, login=True):
    port = free_port()
    srv = ThreadingHTTPServer(("127.0.0.1", port), ds.make_handler(FakeLogin(instance) if login else None, port, FakeLogin(instance), allow))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, port


def call(port, method, path, body=None, headers=None, host=True, raw_headers=None):
    """One request. A refusal is sent before the server reads the body; on Windows the server then closes with unread data and
    the system may reset the connection before this side has read the answer (WinError 10053/10054, about 1 run in 5). That is
    a property of the connection, not of what is checked, so a reset is tried again (at most 5 times). Every check below
    still needs the real status, and `seen` still proves that nothing reached the org."""
    for attempt in range(5):
        try:
            return call_once(port, method, path, body, headers, host, raw_headers)
        except (ConnectionError, http.client.RemoteDisconnected):
            if attempt == 4:
                raise


def call_once(port, method, path, body=None, headers=None, host=True, raw_headers=None):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    c.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
    if host:
        c.putheader("Host", f"127.0.0.1:{port}")
    h = {"Content-Type": "application/json", "Sforce-Auto-Assign": "FALSE", **(headers or {})}
    data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
    for k, v in h.items():
        if v is not None:
            c.putheader(k, v)
    for k, v in raw_headers or []:
        c.putheader(k, v)
    if data is not None:
        c.putheader("Content-Length", str(len(data)))
    c.endheaders(data)
    r = c.getresponse()
    out = (r.status, r.read())
    c.close()
    return out


GOOD = "/sf/services/data/v67.0/composite/sobjects"
upd = {"allOrNone": False, "records": [{"attributes": {"type": "Account"}, "id": "001000000000001AAA", "Phone": "555"}]}
new = {"allOrNone": False, "records": [{"attributes": {"type": "Account"}, "Name": "ZZ Write 1"}]}

# 1. without the flag: everything except GET is refused, even a perfect request
srv, port = start(False)
before = len(seen)
for m in ("PATCH", "POST", "PUT", "DELETE"):
    check(call(port, m, GOOD, upd)[0] == 405, f"no flag: {m} refused")
check(len(seen) == before, "no flag: nothing reached the org")
st, body = call(port, "GET", "/__changes", None, {"Content-Type": None, "Sforce-Auto-Assign": None})
check(st == 200 and json.loads(body) == {"allowChanges": False}, "no flag: /__changes says false")
srv.shutdown()

# 2. with the flag
srv, port = start(True)
st, body = call(port, "GET", "/__changes", None, {"Content-Type": None, "Sforce-Auto-Assign": None})
check(st == 200 and json.loads(body) == {"allowChanges": True}, "flag: /__changes says true")
seen.clear()
st, _ = call(port, "PATCH", GOOD, upd, {"Cookie": "sid=secret", "Authorization": "Bearer from-the-page", "X-Other": "1"})
check(st == 200 and len(seen) == 1, "flag: a valid update is forwarded")
m, p, h, b = seen[0]
check(m == "PATCH" and p == "/services/data/v67.0/composite/sobjects", "flag: method and path forwarded as given")
check(h.get("Authorization") == "Bearer tok-123" and "Cookie" not in h and "X-Other" not in h, "flag: its own token, nothing else from the page")
check(h.get("Sforce-Auto-Assign") == "FALSE", "flag: Sforce-Auto-Assign FALSE forwarded")
check(json.loads(b) == upd, "flag: the body is forwarded unchanged")
seen.clear()
st, _ = call(port, "POST", GOOD, new)
check(st == 200 and seen[0][0] == "POST", "flag: a valid create is forwarded")
seen.clear()
st, _ = call(port, "POST", GOOD, {"allOrNone": False, "records": [{"attributes": {"type": "Invoice__c"}, "Name": "ZZ Write 1"}]})
check(st == 200 and len(seen) == 1, "flag: a custom object (__c) is forwarded")
check("Account" in ds.WRITE_STANDARD and "User" not in ds.WRITE_STANDARD and len(ds.WRITE_STANDARD) > 30, "the standard list is read from shared/org-write.js")

seen.clear()
bad_cases = [
    ("query string", "PATCH", GOOD + "?x=1", upd, {}),
    ("trailing slash", "PATCH", GOOD + "/", upd, {}),
    ("object path", "PATCH", GOOD + "/Account", upd, {}),
    ("other path", "PATCH", "/sf/services/data/v67.0/sobjects/Account/001000000000001AAA", upd, {}),
    ("query path", "POST", "/sf/services/data/v67.0/query", upd, {}),
    ("tooling path", "POST", "/sf/services/data/v67.0/tooling/sobjects/ApexClass", new, {}),
    ("version shape", "PATCH", "/sf/services/data/v67/composite/sobjects", upd, {}),
    ("encoded", "PATCH", "/sf/services/data/v67.0/composite/sobjects%2f..", upd, {}),
    ("dot segments", "PATCH", "/sf/services/data/v67.0/../v67.0/composite/sobjects", upd, {}),
    ("second org", "PATCH", "/sf2/services/data/v67.0/composite/sobjects", upd, {}),
    ("second org create", "POST", "/sf2/services/data/v67.0/composite/sobjects", new, {}),
    ("delete", "DELETE", GOOD, upd, {}),
    ("put", "PUT", GOOD, upd, {}),
    ("all or none true", "PATCH", GOOD, {**upd, "allOrNone": True}, {}),
    ("all or none missing", "PATCH", GOOD, {"records": upd["records"]}, {}),
    ("extra key", "PATCH", GOOD, {**upd, "x": 1}, {}),
    ("no records", "PATCH", GOOD, {"allOrNone": False, "records": []}, {}),
    ("201 records", "POST", GOOD, {"allOrNone": False, "records": [new["records"][0]] * 201}, {}),
    ("update without id", "PATCH", GOOD, new, {}),
    ("create with id", "POST", GOOD, upd, {}),
    ("bad id", "PATCH", GOOD, {"allOrNone": False, "records": [{"attributes": {"type": "Account"}, "id": "../x", "Phone": "1"}]}, {}),
    ("bad type", "POST", GOOD, {"allOrNone": False, "records": [{"attributes": {"type": "Account; x"}, "Name": "a"}]}, {}),
    ("attributes with url", "POST", GOOD, {"allOrNone": False, "records": [{"attributes": {"type": "Account", "url": "/x"}, "Name": "a"}]}, {}),
    ("bad field name", "POST", GOOD, {"allOrNone": False, "records": [{"attributes": {"type": "Account"}, "Name; x": "a"}]}, {}),
    ("setup object", "POST", GOOD, {"allOrNone": False, "records": [{"attributes": {"type": "User"}, "Name": "a"}]}, {}),
    ("permission set assignment", "POST", GOOD, {"allOrNone": False, "records": [{"attributes": {"type": "PermissionSetAssignment"}, "Name": "a"}]}, {}),
    ("external object", "POST", GOOD, {"allOrNone": False, "records": [{"attributes": {"type": "Thing__x"}, "Name": "a"}]}, {}),
    ("not json", "PATCH", GOOD, b"not json", {}),
    ("json list", "PATCH", GOOD, b"[]", {}),
    ("repeated name in the body", "PATCH", GOOD, b'{"allOrNone": false, "allOrNone": false, "records": [{"attributes": {"type": "Account"}, "id": "001000000000001AAA", "Phone": "1"}]}', {}),
    ("repeated field in a record", "PATCH", GOOD, b'{"allOrNone": false, "records": [{"attributes": {"type": "Account"}, "id": "001000000000001AAA", "Phone": "1", "Phone": "2"}]}', {}),
    ("wrong content type", "PATCH", GOOD, upd, {"Content-Type": "text/plain"}),
    ("no auto-assign header", "PATCH", GOOD, upd, {"Sforce-Auto-Assign": None}),
    ("auto-assign TRUE", "PATCH", GOOD, upd, {"Sforce-Auto-Assign": "TRUE"}),
    ("cross-site", "PATCH", GOOD, upd, {"Sec-Fetch-Site": "cross-site"}),
    ("foreign origin", "PATCH", GOOD, upd, {"Origin": "https://evil.example"}),
    ("big body", "PATCH", GOOD, b"x" * (ds.WRITE_MAX_BODY + 1), {}),
]
for name, m, p, b, h in bad_cases:
    st, _ = call(port, m, p, b, h)
    check(st in (403, 405, 413) and st != 200, f"flag: refused: {name} ({st})")
# the refused body is read before the answer: the 403 arrives on the first try, without the retry of `call` (20 times, a 600 kB body)
big_user = {"allOrNone": False, "records": [{"attributes": {"type": "User"}, "Name": "a" * 600_000}]}
check(all(call_once(port, "POST", GOOD, big_user)[0] == 403 for _ in range(20)), "flag: a refused big body gets its 403 without a reset (20 times)")
check(all(call_once(port, "PATCH", GOOD, upd, {"Sforce-Auto-Assign": "TRUE"})[0] == 403 for _ in range(20)), "flag: a refused header gets its 403 without a reset (20 times)")
st, _ = call(port, "PATCH", GOOD, upd, host=False)
check(st != 200, "flag: no Host header refused")
st, _ = call(port, "PATCH", GOOD, upd, {"Host": "evil.example"}, host=False)
check(st == 403, "flag: a Host that is not this server refused")
st, _ = call(port, "PATCH", GOOD, upd, raw_headers=[("Transfer-Encoding", "chunked")])
check(st in (411, 400, 403), "flag: chunked refused")
check(len(seen) == 0, "flag: none of the refused requests reached the org")

# the one named exception: a UserLogin may be unfrozen or unlocked (one record, one of two fields, only false) and nothing else
UL = "0Yw000000000001AAA"
def ul(**kw):
    return {"allOrNone": False, "records": [{"attributes": {"type": "UserLogin"}, "id": UL, **kw}]}
seen.clear()
for good in ({"IsFrozen": False}, {"IsPasswordLocked": False}):
    seen.clear()
    st, _ = call(port, "PATCH", GOOD, ul(**good))
    check(st == 200 and len(seen) == 1, f"flag: UserLogin {good} is forwarded")
seen.clear()
ul_bad = [
    ("UserLogin freeze (true)", "PATCH", ul(IsFrozen=True)),
    ("UserLogin lock (true)", "PATCH", ul(IsPasswordLocked=True)),
    ("UserLogin text false", "PATCH", ul(IsFrozen="false")),
    ("UserLogin number zero", "PATCH", ul(IsFrozen=0)),
    ("UserLogin null", "PATCH", ul(IsFrozen=None)),
    ("UserLogin both fields", "PATCH", ul(IsFrozen=False, IsPasswordLocked=False)),
    ("UserLogin other field", "PATCH", ul(UserId="005000000000001AAA")),
    ("UserLogin no field", "PATCH", ul()),
    ("UserLogin create", "POST", {"allOrNone": False, "records": [{"attributes": {"type": "UserLogin"}, "IsFrozen": False}]}),
    ("UserLogin create with id", "POST", ul(IsFrozen=False)),
    ("UserLogin two records", "PATCH", {"allOrNone": False, "records": ul(IsFrozen=False)["records"] * 2}),
    ("UserLogin and an account", "PATCH", {"allOrNone": False, "records": ul(IsFrozen=False)["records"] + upd["records"]}),
    ("UserLogin other id prefix", "PATCH", {"allOrNone": False, "records": [{"attributes": {"type": "UserLogin"}, "id": "001000000000001AAA", "IsFrozen": False}]}),
    ("UserLogin id with a long tail", "PATCH", {"allOrNone": False, "records": [{"attributes": {"type": "UserLogin"}, "id": UL + "AAA", "IsFrozen": False}]}),
    ("a user", "PATCH", {"allOrNone": False, "records": [{"attributes": {"type": "User"}, "id": "005000000000001AAA", "IsActive": False}]}),
    ("UserLogin lower case type", "PATCH", {"allOrNone": False, "records": [{"attributes": {"type": "userlogin"}, "id": UL, "IsFrozen": False}]}),
]
for name, m, b in ul_bad:
    st, _ = call(port, m, GOOD, b)
    check(st in (403, 405, 413) and st != 200, f"flag: refused: {name} ({st})")
check(len(seen) == 0, "flag: none of the refused UserLogin requests reached the org")

# the second named exception: add users to one Einstein Activity Capture configuration (a create, two fields, 005 and 063, one configuration, nobody twice)
CFG, CFG2 = "063000000000001AAA", "063000000000002AAA"
def eac(*rows):
    return {"allOrNone": False, "records": [{"attributes": {"type": "UserEmailCalendarSync"}, "AssignedId": u, "ConfigurationId": c} for u, c in rows]}
def usr(n):
    return f"005{n:012d}AAA"
seen.clear()
st, _ = call(port, "POST", GOOD, eac((usr(1), CFG), (usr(2), CFG)))
check(st == 200 and len(seen) == 1 and seen[0][0] == "POST", "flag: adding two users to one configuration is forwarded")
seen.clear()
st, _ = call(port, "POST", GOOD, eac(*[(usr(i), CFG) for i in range(200)]))
check(st == 200 and len(seen) == 1, "flag: 200 users in one request are forwarded")
seen.clear()
def rec_with(**kw):
    r = {"attributes": {"type": "UserEmailCalendarSync"}, "AssignedId": usr(1), "ConfigurationId": CFG}
    r.update(kw)
    return {"allOrNone": False, "records": [r]}
eac_bad = [
    ("EAC 201 users", "POST", eac(*[(usr(i), CFG) for i in range(201)])),
    ("EAC update", "PATCH", {"allOrNone": False, "records": [{"attributes": {"type": "UserEmailCalendarSync"}, "id": "000000000000000AAA", "ConfigurationId": CFG}]}),
    ("EAC update with the add fields", "PATCH", {"allOrNone": False, "records": [{"attributes": {"type": "UserEmailCalendarSync"}, "id": "000000000000000AAA", "AssignedId": usr(1), "ConfigurationId": CFG}]}),
    ("EAC a profile", "POST", eac(("00e000000000001AAA", CFG))),
    ("EAC a contact", "POST", eac(("003000000000001AAA", CFG))),
    ("EAC a configuration that is not 063", "POST", eac((usr(1), "001000000000001AAA"))),
    ("EAC two configurations", "POST", eac((usr(1), CFG), (usr(2), CFG2))),
    ("EAC a user twice", "POST", eac((usr(1), CFG), (usr(1), CFG))),
    ("EAC a user twice (15 characters)", "POST", eac((usr(1), CFG), (usr(1)[:15], CFG))),
    ("EAC ExternalId", "POST", rec_with(ExternalId="x")),
    ("EAC an Id", "POST", rec_with(id="000000000000000AAA")),
    ("EAC another field", "POST", rec_with(Name="x")),
    ("EAC no configuration", "POST", {"allOrNone": False, "records": [{"attributes": {"type": "UserEmailCalendarSync"}, "AssignedId": usr(1)}]}),
    ("EAC a number for the user", "POST", rec_with(AssignedId=5)),
    ("EAC null configuration", "POST", rec_with(ConfigurationId=None)),
    ("EAC mixed with an account", "POST", {"allOrNone": False, "records": eac((usr(1), CFG))["records"] + [{"attributes": {"type": "Account"}, "Name": "x"}]}),
    ("EAC lower case type", "POST", {"allOrNone": False, "records": [{"attributes": {"type": "useremailcalendarsync"}, "AssignedId": usr(1), "ConfigurationId": CFG}]}),
]
for name, m, b in eac_bad:
    st, _ = call(port, m, GOOD, b)
    check(st in (403, 405, 413) and st != 200, f"flag: refused: {name} ({st})")
check(len(seen) == 0, "flag: none of the refused UserEmailCalendarSync requests reached the org")
srv.shutdown()

# 3. with the flag but no org: nothing is forwarded
srv, port = start(True, login=False)
check(call(port, "PATCH", GOOD, upd)[0] == 405, "flag with no login: refused")
srv.shutdown()

# 4. the edition check and the combinations that refuse to start
def exits(fn):
    try:
        fn()
    except SystemExit as e:
        return str(e.code)
    return None


check(exits(lambda: ds.require_developer_org(FakeLogin(instance, "Developer Edition"))) is None, "edition: Developer Edition passes")
for ed in ("Enterprise Edition", "Unlimited Edition", "Team Edition", "Professional Edition", "", None, "developer edition", "Developer Edition "):
    out = exits(lambda ed=ed: ds.require_developer_org(FakeLogin(instance, ed)))
    check(out is not None and "Developer Edition" in out, f"edition: {ed!r} refused")
check(exits(lambda: ds.require_developer_org(FakeLogin(instance, RuntimeError("no")))) is not None, "edition: unreadable refused")
sys.argv = ["dev_server.py", "--allow-changes", "--no-org"]
out = exits(ds.main)
check(out is not None and "needs an org" in out, "--allow-changes with --no-org refused")

# 5. the development script that stands in for the changes switch is added only where it is meant to be
page = "tools/record-fields/record-fields.html"
check(ds.wants_dev_changes(page, "demo=1&changes=1", False, True), "dev script: --no-org with changes=1 gets it")
check(not ds.wants_dev_changes(page, "demo=1", False, True), "dev script: --no-org without changes=1 does not")
check(not ds.wants_dev_changes(page, "demo=1&changes=0", False, True) and not ds.wants_dev_changes(page, "changes=1&changes=2", False, True) and not ds.wants_dev_changes(page, "changes=11", False, True), "dev script: only changes=1 exactly")
check(ds.wants_dev_changes(page, "dev=1", True, False), "dev script: --allow-changes gets it")
check(not ds.wants_dev_changes(page, "dev=1&changes=1", False, False), "dev script: a read-only dev server with an org never gets it, whatever the address says")
check(not ds.wants_dev_changes("settings.html", "changes=1", True, True) and not ds.wants_dev_changes("menu.html", "changes=1", True, True), "dev script: only tool pages")
check(not ds.wants_dev_changes("tools/record-fields/record-fields.js", "changes=1", True, True) and not ds.wants_dev_changes("shared/pack.css", "changes=1", True, True), "dev script: only html")
doc = b"<html><head><title>x</title></head><body><script src=a.js></script></body></html>"
out = ds.with_dev_changes(doc)
check(out.index(b"dev-changes.js") < out.index(b"</head>") and out.count(b"dev-changes.js") == 1 and out.replace(ds.DEV_CHANGES_TAG, b"") == doc, "dev script: put just before </head>, once, nothing else changed")
check(ds.with_dev_changes(b"<p>no head</p>") == b"<p>no head</p>", "dev script: a page with no head is left alone")

org.shutdown()
print("DONE" if not failures else f"{len(failures)} FAILED")
sys.exit(1 if failures else 0)
