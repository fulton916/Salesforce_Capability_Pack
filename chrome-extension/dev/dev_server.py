#!/usr/bin/env python3
# Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
# or distribute this software without written permission.

"""Local dev server for the chrome-extension folder (the Salesforce Capability Pack).

Two jobs, both for development only:

1. Run a tool page against a real org with no extension reloads.
   Open http://127.0.0.1:8765/tools/compare-groups/compare-groups.html?dev=1 . The page sends its API calls to /sf/...,
   and this server forwards them to the org with the login the Salesforce CLI already holds
   (`sf org display`). The access token stays in this process; the page never sees it.
   Only GET requests are forwarded, so the page can read the org but cannot change it (unless --allow-changes, below).

2. Live reload. /__version changes whenever a file of the extension changes (tests/ and dev/ do not count). The page polls it
   and reloads itself, both here and in an unpacked copy of the extension loaded in Chrome
   (unpacked extensions read their pages from disk, so no "Reload" click is needed for
   page/JS/CSS edits; manifest.json changes still need one).

Usage:
    python dev/dev_server.py                      # sf default org
    python dev/dev_server.py --target-org my-sbx  # a specific org alias
    python dev/dev_server.py --no-org             # pages and demo only, no org
    python dev/dev_server.py --target-org a --second-org b   # a second org under /sf2/ (user access: same person in two orgs)

The second org is forwarded the same read-only way (GET only, /services/data/ only) under /sf2/. Without
--second-org, /sf2/ answers 503.

One narrow extra route, for the record access page's sharing rules and the case routing page's assignment and escalation rules:
GET /sfmeta/read?type=SharingRules&names=Account,Case, GET /sfmeta/read?type=AssignmentRules&names=Case or
GET /sfmeta/read?type=EscalationRules&names=Case
(and /sf2meta/read for the second org). These can only be read through the Metadata API (a SOAP POST that changes
nothing). The page never sends that POST: this server checks the type against its own allow-list (META_TYPES) and each name
against a plain API-name pattern (at most 10), builds the request itself with its own token, and returns the answer. Nothing
else can be sent through it.

One more switch, for testing the pack's change panel (shared/org-write.js) against a throwaway org: --allow-changes.
Without it everything except GET is refused. With it, and only then, PATCH and POST to exactly
/sf/services/data/vNN.N/composite/sobjects are forwarded (updating or creating records, at most 200 per request,
allOrNone false, the header Sforce-Auto-Assign: FALSE required, a JSON body of at most 1 MB, no query string, same-origin and
Host checks as for GET, and record types that are custom objects (ending in __c) or on the ordinary standard list read from shared/org-write.js), plus one named exception: a UserLogin record may be updated, one record in the request, to set IsFrozen or IsPasswordLocked (one of them) to false (Unfreeze and Unlock on the login check page), and nothing else about it, and a second named exception: a create (POST) of 1 to 200 UserEmailCalendarSync records, each with exactly AssignedId (a user, 005) and ConfigurationId (063), one configuration for all, no user twice (the Add list of the Einstein Activity Capture page; the developer org has no Einstein Activity Capture, so this is not used in practice). Nothing else is forwarded: no DELETE, no PUT, no other path, never the second org (/sf2/). The flag is
refused at start unless the org's OrganizationType, read from the org, is "Developer Edition" (so never production or a
sandbox), and it cannot be combined with --no-org. /__changes tells a page whether the flag is on.

For trying a tool that changes data (the first is "All fields of this record"): a page of a tool has no browser storage here to hold the
"Allow changes to Salesforce" switch, so this server adds the development script /dev/dev-changes.js to the tool pages it serves, which
stands in for that switch and turns it on. It does so only (a) with --allow-changes, or (b) with --no-org and `changes=1` on the page's
address (the made-up demo, for example tools/record-fields/record-fields.html?demo=1&changes=1). Never otherwise, and the script is not part of
the released extension (dev/ is left out of the zip).

Requests to /sf/, /sf2/, /sfmeta/read and /sf2meta/read are refused with 403 when they come from another site: a
Sec-Fetch-Site header that is not same-origin, or an Origin header that is not this server's own address. (Requests
with neither header still work.) Tooling API paths that run code (executeAnonymous, runTests...) are refused too.
/__version and the static pages are answered to any page.

Listens on 127.0.0.1 only.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import threading
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

EXT = Path(__file__).resolve().parent.parent
SKIP_DIRS = {".git", "node_modules", "__pycache__", "tests", "dev"}  # not part of the loaded extension
SF = shutil.which("sf") or shutil.which("sf.cmd") or "sf"

# The one Metadata API read the dev server can make for a page (see Handler.meta). Keep in step with shared/metadata-read.js.
META_TYPES = ("SharingRules", "AssignmentRules", "EscalationRules")
META_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_]*$")
META_MAX_NAMES = 10
META_VERSION = "67.0"


def meta_args(query: str):
    """(type, names) from the query string of a /sfmeta/read request, or None when anything is not allowed. Fail-closed."""
    q = parse_qs(query, keep_blank_values=True)
    if set(q) - {"type", "names"} or len(q.get("type", [])) != 1 or len(q.get("names", [])) != 1:
        return None
    type_ = q["type"][0]
    names = q["names"][0].split(",")
    if type_ not in META_TYPES or not 1 <= len(names) <= META_MAX_NAMES:
        return None
    if not all(len(n) <= 80 and META_NAME.fullmatch(n) for n in names):
        return None
    return type_, names


def meta_envelope(token: str, type_: str, names: list) -> bytes:
    """The fixed read-only readMetadata request. Everything that varies is XML-escaped."""
    def esc(t):
        return t.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;").replace("'", "&apos;")
    full = "".join(f"<fullNames>{esc(n)}</fullNames>" for n in names)
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/" xmlns="http://soap.sforce.com/2006/04/metadata">'
        f"<env:Header><SessionHeader><sessionId>{esc(token)}</sessionId></SessionHeader></env:Header>"
        f"<env:Body><readMetadata><type>{esc(type_)}</type>{full}</readMetadata></env:Body>"
        "</env:Envelope>"
    ).encode("utf-8")

# The one write the dev server can make (only with --allow-changes): see Handler.write and the module doc above.
WRITE_PATH = re.compile(r"/sf/services/data/v\d{2}\.\d/composite/sobjects")
WRITE_MAX_BODY = 1_000_000
WRITE_MAX_RECORDS = 200
WRITE_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_]*$")
WRITE_ID = re.compile(r"^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$")


def standard_objects() -> frozenset:
    """The ordinary standard objects the page may change, read from shared/org-write.js (CHANGEABLE_STANDARD) so the list is written once.
    An empty answer (the list cannot be read) leaves only custom objects (names ending in __c): fail-closed."""
    try:
        text = (EXT / "shared" / "org-write.js").read_text(encoding="utf-8")
        m = re.search(r"CHANGEABLE_STANDARD\s*=\s*Object\.freeze\(\[(.*?)\]\)", text, re.S)
        return frozenset(re.findall(r'"([A-Za-z][A-Za-z0-9_]*)"', m.group(1))) if m else frozenset()
    except OSError:
        return frozenset()


WRITE_STANDARD = standard_objects()


def _no_repeated_names(pairs):
    """json.loads hook: an object that names the same key twice is refused (the last one would silently win)."""
    names = [k for k, _ in pairs]
    if len(set(names)) != len(names):
        raise KeyError("a name is repeated")
    return dict(pairs)


WRITE_USER_LOGIN = "UserLogin"
WRITE_USER_LOGIN_FIELDS = ("IsFrozen", "IsPasswordLocked")
WRITE_USER_LOGIN_ID = re.compile(r"^0Yw[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$")


def user_login_refusal(method: str, recs: list, r: dict):
    """Why a UserLogin record may not be forwarded, or None. Allowed: an update (PATCH) of exactly one record, which holds only its Id and
    one of the two checkboxes IsFrozen / IsPasswordLocked, set to false (never true, never a text or a number). That is "Unfreeze" and "Unlock"."""
    if method != "PATCH" or len(recs) != 1:
        return "a UserLogin may only be updated, one record at a time"
    if not isinstance(r.get("id"), str) or not WRITE_USER_LOGIN_ID.fullmatch(r["id"]):
        return "a UserLogin Id must start with 0Yw"
    fields = [k for k in r if k not in ("attributes", "id")]
    if len(fields) != 1 or fields[0] not in WRITE_USER_LOGIN_FIELDS or r[fields[0]] is not False:
        return "a UserLogin may only be changed by setting IsFrozen or IsPasswordLocked (one of them) to false"
    return None


WRITE_EAC_SYNC = "UserEmailCalendarSync"
WRITE_EAC_USER = re.compile(r"^005[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$")
WRITE_EAC_CONFIG = re.compile(r"^063[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$")


def eac_sync_refusal(method: str, recs: list):
    """Why a UserEmailCalendarSync request may not be forwarded, or None. Allowed (the page's "Add these people from here"): a create (POST) of 1 to 200
    records and nothing else in the request, each holding exactly AssignedId (a user, 005, never a profile) and ConfigurationId (063), the same
    configuration in all of them, no user twice. Never an update, an Id, ExternalId or any other field."""
    if method != "POST":
        return "a UserEmailCalendarSync may only be created"
    if any(not isinstance(r, dict) or not isinstance(r.get("attributes"), dict) or r["attributes"].get("type") != WRITE_EAC_SYNC for r in recs):
        return "a UserEmailCalendarSync request may hold nothing else"
    users, configs = set(), set()
    for r in recs:
        if set(r) != {"attributes", "AssignedId", "ConfigurationId"}:
            return "a UserEmailCalendarSync may only be created with AssignedId and ConfigurationId"
        u, c = r["AssignedId"], r["ConfigurationId"]
        if not isinstance(u, str) or not WRITE_EAC_USER.fullmatch(u):
            return "AssignedId must be a user (005)"
        if not isinstance(c, str) or not WRITE_EAC_CONFIG.fullmatch(c):
            return "ConfigurationId must start with 063"
        if u[:15] in users:
            return "a user appears twice"
        users.add(u[:15])
        configs.add(c[:15])
    if len(configs) != 1:
        return "everyone must go into the same configuration"
    return None


def write_body_ok(method: str, raw: bytes):
    """True when `raw` is a body the dev server may forward for this method; otherwise a short reason. Fail-closed."""
    try:
        body = json.loads(raw.decode("utf-8"), object_pairs_hook=_no_repeated_names)
    except KeyError:
        return "the body repeats a name"
    except (UnicodeDecodeError, json.JSONDecodeError):
        return "the body is not JSON"
    if not isinstance(body, dict) or set(body) != {"allOrNone", "records"}:
        return "the body must hold exactly allOrNone and records"
    if body["allOrNone"] is not False:
        return "allOrNone must be false"
    recs = body["records"]
    if not isinstance(recs, list) or not 1 <= len(recs) <= WRITE_MAX_RECORDS:
        return f"between 1 and {WRITE_MAX_RECORDS} records are allowed"
    for r in recs:
        if not isinstance(r, dict) or not isinstance(r.get("attributes"), dict) or set(r["attributes"]) != {"type"}:
            return "each record needs attributes with a type only"
        t = r["attributes"]["type"]
        if not isinstance(t, str) or len(t) > 80 or not WRITE_NAME.fullmatch(t):
            return "a record type is not a plain API name"
        if t == WRITE_USER_LOGIN:
            why = user_login_refusal(method, recs, r)  # the one named exception: unfreeze or unlock one user, nothing else
            if why:
                return why
        elif t == WRITE_EAC_SYNC:
            why = eac_sync_refusal(method, recs)  # the second named exception: add users to one Einstein Activity Capture configuration, nothing else
            if why:
                return why
        elif not t.endswith("__c") and t not in WRITE_STANDARD:
            return "a record type is not an ordinary business object or a custom object"
        if any(not isinstance(k, str) or (k not in ("attributes", "id") and not WRITE_NAME.fullmatch(k)) for k in r):
            return "a field name is not a plain API name"
        has_id = "id" in r
        if method == "PATCH" and not (has_id and isinstance(r["id"], str) and WRITE_ID.fullmatch(r["id"])):
            return "an update needs the Id of each record"
        if method == "POST" and has_id:
            return "a create must not carry an Id"
    return True


def require_developer_org(login) -> None:
    """Exit unless the org says it is a Developer Edition org (read from the org, never guessed from the name)."""
    try:
        edition = login.organization_type()
    except Exception as e:  # noqa: BLE001 - any failure means "cannot tell": refuse
        sys.exit(f"--allow-changes was refused: the org's edition could not be read ({type(e).__name__}).")
    if edition != "Developer Edition":
        sys.exit(f"--allow-changes was refused: this org is a {edition or 'unknown kind of'} org, and changes are allowed only in a Developer Edition org.")


ANSI = re.compile(r"\x1b\[[0-9;]*m")


class OrgLogin:
    """Access token and instance URL from the Salesforce CLI. Refreshed on a 401."""

    def __init__(self, alias: str | None):
        self.alias = alias
        self.lock = threading.Lock()
        self.token = None
        self.instance = None
        self.refresh()

    def _sf(self, *args: str) -> dict:
        cmd = [SF, *args, "--json"]
        if self.alias:
            cmd += ["--target-org", self.alias]
        env = {**os.environ, "NO_COLOR": "1", "FORCE_COLOR": "0", "SF_DISABLE_LOG_FILE": "true"}
        out = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", env=env, shell=sys.platform == "win32")
        try:
            data = json.loads(ANSI.sub("", out.stdout))
        except json.JSONDecodeError:
            # Never echo the output: it may hold a token.
            sys.exit(f"`sf {' '.join(args)}` did not return JSON (exit {out.returncode}).")
        if data.get("status") != 0:
            sys.exit(f"`sf {' '.join(args)}` failed: {data.get('message')}\nLog in first: sf org login web --alias <alias>")
        return data["result"]

    def refresh(self) -> None:
        info = self._sf("org", "display")
        token = info.get("accessToken", "")
        # Newer CLI versions redact the token in `org display`; ask for it explicitly.
        if not token or " " in token or "REDACTED" in token:
            token = self._sf("org", "auth", "show-access-token")["accessToken"]
        with self.lock:
            self.token = token
            self.instance = info["instanceUrl"].rstrip("/")
        print(f"Org: {info.get('username')} at {self.instance}")

    def organization_type(self) -> str:
        """OrganizationType of the org (for example "Developer Edition"), read with a GET."""
        req = urllib.request.Request(f"{self.instance}/services/data/v{META_VERSION}/query?q=SELECT+OrganizationType+FROM+Organization",
                                     headers={"Authorization": f"Bearer {self.token}", "Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=60) as res:
            return json.loads(res.read())["records"][0]["OrganizationType"]


def tree_version() -> str:
    h = hashlib.sha1()
    for p in sorted(EXT.rglob("*")):
        if p.is_file() and not SKIP_DIRS & set(p.relative_to(EXT).parts):
            st = p.stat()
            h.update(f"{p.relative_to(EXT)}:{st.st_mtime_ns}:{st.st_size}".encode())
    return h.hexdigest()[:12]


def forward_path_ok(api_path: str) -> bool:
    """True only for a plain path under /services/data/. Fail-closed; only the path is checked, not the query.

    Refused: a '.' or '..' segment (also percent-encoded, also encoded twice), a backslash, an encoded slash,
    control characters, a ';' (path parameters such as '..;' that some servers treat as '..'), a '%' still
    left after decoding (such as %u002e, which some servers decode), any character outside ASCII letters, digits
    and / . _ - ~ , : (so a space, '+', '?', a non-breaking space or a zero-width or full-width look-alike cannot
    disguise a segment), and anything that does not start with /services/data/ once decoded. Also refused (compared in lower case, any API version, empty segments skipped): a
    Tooling API path whose segment after 'tooling' starts with 'execute' or 'run' (executeAnonymous, runTests and the like
    run code in the org); /tooling/query and /tooling/sobjects stay allowed. The query string after '?' is never checked.
    """
    path = api_path.split("?", 1)[0]
    if "#" in path:
        return False
    slashes = path.count("/")
    for _ in range(5):  # decode until stable, so %252e cannot hide a dot
        decoded = unquote(path)
        if decoded == path:
            break
        path = decoded
    else:
        return False
    if ";" in path or "%" in path:
        return False
    if not re.fullmatch(r"[A-Za-z0-9/._~,:-]+", path):
        return False
    if "\\" in path or path.count("/") != slashes or any(ord(c) < 32 or ord(c) == 127 for c in path):
        return False
    if any(seg in (".", "..") for seg in path.split("/")):
        return False
    if not path.startswith("/services/data/"):
        return False
    segs = [x for x in path.lower().split("/") if x]  # empty segments (/tooling//executeAnonymous) must not hide it
    for i, seg in enumerate(segs[:-1]):
        if seg == "tooling" and segs[i + 1].startswith(("execute", "run")):
            return False
    return True


def cross_site(headers, port: int) -> bool:
    """True when a request to a forwarding route looks like it came from another site (a web page, not our own pages).

    Refused: any copy of Sec-Fetch-Site that is not 'same-origin' ('none' too), or any copy of Origin that is not
    http://127.0.0.1:PORT or http://localhost:PORT. A request with neither header (curl, the tests) is not refused.
    """
    own = (f"http://127.0.0.1:{port}", f"http://localhost:{port}")
    if any(v.strip().lower() != "same-origin" for v in headers.get_all("Sec-Fetch-Site") or []):
        return True
    return any(v.strip() not in own for v in headers.get_all("Origin") or [])


DEV_CHANGES_TAG = b'<script type="module" src="/dev/dev-changes.js"></script>\n'


def wants_dev_changes(rel: str, query: str, allow_changes: bool, no_org: bool) -> bool:
    """True when a tool page gets the development script that stands in for the changes switch (see the module doc). Fail-closed."""
    if not (rel.startswith("tools/") and rel.endswith(".html")):
        return False
    return allow_changes or (no_org and parse_qs(query).get("changes") == ["1"])


def with_dev_changes(html: bytes) -> bytes:
    """The page with the development script added just before </head> (so it runs before the page's own scripts)."""
    i = html.find(b"</head>")
    return html if i < 0 else html[:i] + DEV_CHANGES_TAG + html[i:]


def make_handler(login: OrgLogin | None, port: int, login2: OrgLogin | None = None, allow_changes: bool = False):
    allowed_hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}

    class Handler(BaseHTTPRequestHandler):
        server_version = "pack-dev"

        def log_message(self, fmt, *args):  # quieter: one line per API call only
            if self.path.startswith("/sf/"):
                sys.stderr.write(f"  {self.command} {urlsplit(self.path).path[3:80]}\n")

        def send(self, code: int, body: bytes, ctype: str, extra: dict | None = None):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def refuse(self, code: int, msg: str):
            self.send(code, json.dumps([{"message": msg, "errorCode": "DEV_SERVER"}]).encode(), "application/json")

        def do_GET(self):
            # Block DNS-rebinding: only answer requests addressed to this machine.
            if self.headers.get("Host") not in allowed_hosts:
                return self.refuse(403, "Host not allowed")
            path = urlsplit(self.path).path
            # Block other web pages from reading the org through this server (/__version and static pages stay open).
            if (path in ("/sfmeta/read", "/sf2meta/read") or path.startswith(("/sf/", "/sf2/"))) and cross_site(self.headers, port):
                return self.refuse(403, "Cross-site request refused")
            if path == "/__changes":
                return self.send(200, json.dumps({"allowChanges": allow_changes}).encode(), "application/json")
            if path == "/__version":
                return self.send(200, json.dumps({"v": tree_version()}).encode(), "application/json",
                                 {"Access-Control-Allow-Origin": "*"})
            if path == "/sfmeta/read":
                return self.meta(urlsplit(self.path).query, login, "Dev server started with --no-org")
            if path == "/sf2meta/read":
                return self.meta(urlsplit(self.path).query, login2, "Dev server started without --second-org")
            if path.startswith("/sf/"):
                return self.proxy(self.path[3:], login, "Dev server started with --no-org")
            if path.startswith("/sf2/"):
                return self.proxy(self.path[4:], login2, "Dev server started without --second-org")
            return self.static(path, urlsplit(self.path).query)

        def refuse_write(self):
            self.refuse(405, "Read-only dev server: only GET is forwarded")

        do_PUT = do_DELETE = refuse_write

        def do_PATCH(self):
            self.write("PATCH")

        def do_POST(self):
            self.write("POST")

        def write(self, method: str):
            """The one write (PATCH or POST to the composite sobjects address), only with --allow-changes. Fail-closed."""
            def deny(code: int, msg: str):
                # A refused body is read (up to the limit) before the answer, so the connection is not reset under the 403 (Windows does that).
                try:
                    n = int(self.headers.get("Content-Length") or 0)
                    if 0 < n:
                        self.rfile.read(min(n, WRITE_MAX_BODY))
                except (ValueError, OSError):
                    pass
                self.close_connection = True
                return self.refuse(code, msg)

            if not allow_changes or login is None or not WRITE_PATH.fullmatch(self.path):
                return deny(405, "Read-only dev server: only GET is forwarded")
            if self.headers.get("Host") not in allowed_hosts or cross_site(self.headers, port):
                return deny(403, "Cross-site request refused")
            if self.headers.get_all("Transfer-Encoding") or len(self.headers.get_all("Content-Length") or []) != 1:
                return self.refuse(411, "A single Content-Length is required")
            ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            if ctype != "application/json" or self.headers.get_all("Sforce-Auto-Assign") != ["FALSE"]:
                return deny(403, "Content-Type application/json and Sforce-Auto-Assign: FALSE are required")
            try:
                n = int(self.headers["Content-Length"])
            except ValueError:
                return self.refuse(400, "Bad Content-Length")
            if not 1 <= n <= WRITE_MAX_BODY:
                return deny(413, "The body is empty or too large")
            raw = self.rfile.read(n)
            ok = write_body_ok(method, raw)
            if ok is not True:
                return self.refuse(403, f"Refused: {ok}")
            sys.stderr.write(f"  {method} {self.path[3:]} ({n} bytes)\n")
            req = urllib.request.Request(login.instance + self.path[3:], data=raw, method=method, headers={
                "Authorization": f"Bearer {login.token}", "Content-Type": "application/json", "Accept": "application/json",
                "Sforce-Auto-Assign": "FALSE"})
            try:  # one try, never repeated: the answer of a save must not be guessed at
                with urllib.request.urlopen(req, timeout=120) as res:
                    return self.send(res.status, res.read(), res.headers.get("Content-Type", "application/json"))
            except urllib.error.HTTPError as e:
                return self.send(e.code, e.read(), e.headers.get("Content-Type", "application/json"))
            except urllib.error.URLError as e:
                return self.refuse(502, f"Could not reach the org: {e.reason}")

        def static(self, path: str, query: str = ""):
            rel = path.lstrip("/") or "tools/compare-groups/compare-groups.html"
            target = (EXT / rel).resolve()
            if EXT not in target.parents and target != EXT or not target.is_file():
                return self.send(404, b"Not found", "text/plain")
            ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
            if target.suffix == ".js":
                ctype = "text/javascript"
            body = target.read_bytes()
            if wants_dev_changes(target.relative_to(EXT).as_posix(), query, allow_changes, login is None):
                body = with_dev_changes(body)
            self.send(200, body, ctype)

        def meta(self, query: str, login, missing: str):
            args = meta_args(query)
            if args is None:  # first, so a bad request is refused even with no org
                return self.refuse(403, "Only a read of an allowed metadata type with plain API names is made")
            if login is None:
                return self.refuse(503, missing)
            for attempt in (1, 2):
                req = urllib.request.Request(
                    f"{login.instance}/services/Soap/m/{META_VERSION}", data=meta_envelope(login.token, *args),
                    headers={"Content-Type": "text/xml", "SOAPAction": '""'})  # a body makes it a POST: the only one this server makes
                try:
                    with urllib.request.urlopen(req, timeout=120) as res:
                        return self.send(res.status, res.read(), "text/xml")
                except urllib.error.HTTPError as e:
                    body = e.read()
                    if attempt == 1 and b"INVALID_SESSION_ID" in body:
                        login.refresh()
                        continue
                    return self.send(e.code, body, "text/xml")
                except urllib.error.URLError as e:
                    return self.refuse(502, f"Could not reach the org: {e.reason}")

        def proxy(self, api_path: str, login: OrgLogin | None, missing: str):
            if not forward_path_ok(api_path):  # first, so a bad path is refused even with no org
                return self.refuse(403, "Only /services/data/ is forwarded")
            if login is None:
                return self.refuse(503, missing)
            for attempt in (1, 2):
                req = urllib.request.Request(login.instance + api_path, headers={
                    "Authorization": f"Bearer {login.token}", "Accept": "application/json"})
                try:
                    with urllib.request.urlopen(req, timeout=120) as res:
                        return self.send(res.status, res.read(), res.headers.get("Content-Type", "application/json"))
                except urllib.error.HTTPError as e:
                    if e.code == 401 and attempt == 1:
                        login.refresh()  # the CLI renews an expired token
                        continue
                    return self.send(e.code, e.read(), e.headers.get("Content-Type", "application/json"))
                except urllib.error.URLError as e:
                    return self.refuse(502, f"Could not reach the org: {e.reason}")

    return Handler


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-o", "--target-org", help="sf org alias or username (default: the sf default org)")
    ap.add_argument("--second-org", help="a second sf org alias, forwarded read-only under /sf2/ (for comparing one person across two orgs)")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-org", action="store_true", help="serve pages only; no org connection")
    ap.add_argument("--allow-changes", action="store_true", help="also forward record updates and creates (PATCH and POST to composite/sobjects) to the org; only for a Developer Edition org")
    a = ap.parse_args()
    if a.allow_changes and a.no_org:
        sys.exit("--allow-changes needs an org: drop --no-org. (The demo of the change panel needs no server flag.)")

    if a.no_org and a.second_org:
        sys.exit("--second-org needs an org: drop --no-org.")
    login = None if a.no_org else OrgLogin(a.target_org)
    login2 = OrgLogin(a.second_org) if a.second_org else None
    if a.allow_changes:
        require_developer_org(login)
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), make_handler(login, a.port, login2, a.allow_changes))
    print(f"Live org:  http://127.0.0.1:{a.port}/tools/compare-groups/compare-groups.html?dev=1")
    print(f"Demo:      http://127.0.0.1:{a.port}/tools/compare-groups/compare-groups.html?demo=1")
    print(f"Hierarchy: http://127.0.0.1:{a.port}/tools/hierarchy/hierarchy.html?demo=1")
    print(f"Flows:     http://127.0.0.1:{a.port}/tools/flow-usage/flow-usage.html?demo=1   (live org: ...?dev=1)")
    print(f"Case routing: http://127.0.0.1:{a.port}/tools/case-routing/case-routing.html?demo=1   (live org: ...?dev=1)")
    print(f"Others:    http://127.0.0.1:{a.port}/tools/<user-access|record-access|page-details>/<same name>.html?demo=1")
    print(f"Settings:  http://127.0.0.1:{a.port}/settings.html   (changes are not kept outside the extension)")
    if a.allow_changes:
        print(f"Change panel: http://127.0.0.1:{a.port}/dev/change-panel.html?live=1   (changes ARE forwarded to this Developer Edition org)")
        print("Writes allowed: PATCH and POST to composite/sobjects only. Ctrl+C to stop.")
    else:
        print("Read-only: only GET requests are accepted from the page (plus the fixed sharing-rule, assignment-rule and escalation-rule read). Ctrl+C to stop.")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
