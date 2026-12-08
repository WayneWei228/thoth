import json
import re

OFFLINE_AFTER = 90
MAX_PROJECTS = 200
MAX_BODY = 64 * 1024
ROLES = ("main", "helper")
OSES = ("macos", "linux", "windows", "windows-wsl")

SCHEMA = """
CREATE TABLE IF NOT EXISTS heartbeats (
  device TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL
);
"""
_CTRL = re.compile(r"[\x00-\x1f\x7f]")
_USERINFO = re.compile(r"^([a-z][a-z0-9+.-]*://)[^/]*@", re.I)
_SCP_PASSWORD = re.compile(r"^[^/:@]*:[^/]*@")
_VERSION = re.compile(r"^[0-9A-Za-z.+-]{1,40}$")
_COMMIT = re.compile(r"^[0-9a-f]{40}$")
MAX_AGENTS = 16
_AGENT_ID = re.compile(r"^[a-z][a-z0-9_-]{0,23}$")
_ACCOUNT = re.compile(r"^[0-9a-f]{16}$")
_PLAN = re.compile(r"^[\w .+-]{0,40}$", re.A)
_SOURCE = re.compile(r"^[a-z]{0,12}$")
QUOTA = ("available", "exhausted", "unknown")
MAX_WINDOWS = 8
_WINDOW = re.compile(r"^[a-z0-9_]{1,48}$")


def init(db):
    db.executescript(SCHEMA)


def _text(v, n):
    return _CTRL.sub("", v)[:n] if isinstance(v, str) else ""


def _bool(v):
    return v if isinstance(v, bool) else None


def _num(v, lo, hi):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v != v:
        return None
    return max(lo, min(hi, v))


def _windows(raw):
    out = []
    for w in raw if isinstance(raw, list) else []:
        if len(out) >= MAX_WINDOWS:
            break
        if not isinstance(w, dict) or not isinstance(w.get("name"), str) or not _WINDOW.match(w["name"]):
            continue
        left = _num(w.get("remaining_percent"), 0, 100)
        if left is None:
            continue
        item = {"name": w["name"], "remaining_percent": left, "resets_at": _num(w.get("resets_at"), 0, 99999999999)}
        if isinstance(w.get("scope"), str) and _WINDOW.match(w["scope"]):
            item["scope"] = w["scope"]
        out.append(item)
    return out


def agents(raw):
    out = []
    for a in raw[:MAX_AGENTS] if isinstance(raw, list) else []:
        if not isinstance(a, dict) or not isinstance(a.get("id"), str) or not _AGENT_ID.match(a["id"]):
            continue
        if any(x["id"] == a["id"] for x in out):
            continue
        plan, account = a.get("plan"), a.get("account")
        item = {"id": a["id"], "installed": a.get("installed") is True, "logged_in": _bool(a.get("logged_in")),
                "plan": plan if isinstance(plan, str) and _PLAN.match(plan) else "",
                "account": account if isinstance(account, str) and _ACCOUNT.match(account) else ""}
        q = a.get("quota")
        if isinstance(q, dict):
            src = q.get("source")
            item["quota"] = {"status": q.get("status") if q.get("status") in QUOTA else "unknown",
                             "remaining_percent": _num(q.get("remaining_percent"), 0, 100),
                             "resets_at": _num(q.get("resets_at"), 0, 99999999999),
                             "source": src if isinstance(src, str) and _SOURCE.match(src) else ""}
            observed = _num(q.get("observed_at"), 0, 99999999999)
            if observed is not None:
                item["quota"]["observed_at"] = observed
            windows = _windows(q.get("windows"))
            if windows:
                item["quota"]["windows"] = windows
        out.append(item)
    return out


def safe_remote(url):
    url = _text(url, 300).strip()
    if len(url) >= 2 and url[0] == url[-1] == '"':
        url = url[1:-1]
    url = _SCP_PASSWORD.sub("", _USERINFO.sub(r"\1", url))
    return url.split("?")[0].split("#")[0]


def clean(body):
    b = body if isinstance(body, dict) else {}
    projects = []
    raw = b.get("projects")
    for p in raw[:MAX_PROJECTS] if isinstance(raw, list) else []:
        if not isinstance(p, dict):
            continue
        path = _text(p.get("path"), 500)
        if path:
            projects.append({"path": path, "remote": safe_remote(p.get("remote"))})
    sessions = _num(b.get("running_sessions"), 0, 10000)
    working = _num(b.get("working_sessions"), 0, 10000)
    cpus = _num(b.get("cpus"), 0, 4096)
    out = {
        "role": b.get("role") if b.get("role") in ROLES else "main",
        "on_ac": _bool(b.get("on_ac")),
        "cpu_load": _num(b.get("cpu_load"), 0, 100000),
        "cpus": int(cpus) if cpus is not None else None,
        "running_sessions": int(sessions) if sessions is not None else None,
        "working_sessions": int(working) if working is not None else None,
        "projects": projects,
        "claude": _bool(b.get("claude")),
        "codex": _bool(b.get("codex")),
        "omp": _bool(b.get("omp")),
        "agy": _bool(b.get("agy")),
        "opencode": _bool(b.get("opencode")),
        "can_confirm": b.get("can_confirm") is True,
        "thoth_version": v if isinstance(v := b.get("thoth_version"), str) and _VERSION.match(v) else "",
        "thoth_commit": c if isinstance(c := b.get("thoth_commit"), str) and _COMMIT.match(c) else "",
    }
    if "agents" in b:
        out["agents"] = agents(b["agents"])
    if b.get("os") in OSES:
        out["os"] = b["os"]
    return out


def store(db, device, hb, now):
    db.execute("INSERT INTO heartbeats (device, at, data) VALUES (?, ?, ?) "
               "ON CONFLICT(device) DO UPDATE SET at=excluded.at, data=excluded.data",
               (device, int(now), json.dumps(hb, ensure_ascii=False)))
    db.commit()


def latest(db):
    out = {}
    for r in db.execute("SELECT device, at, data FROM heartbeats"):
        try:
            out[r[0]] = (r[1], json.loads(r[2]))
        except ValueError:
            continue
    return out


def attach(devices, db, now):
    beats = latest(db)
    for d in devices:
        b = beats.get(d.get("name"))
        if b is None:
            d.update(online=None, last_heartbeat=None)
            continue
        at, fields = b
        d.update(fields)
        d.update(online=now - at <= OFFLINE_AFTER, last_heartbeat=at)
    return devices


def forget(db, device):
    db.execute("DELETE FROM heartbeats WHERE device=?", (device,))
