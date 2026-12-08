#!/usr/bin/env python3
import hashlib
import json
import os
import platform
import re
import socket
import sqlite3
import subprocess
import sys
from urllib.parse import quote, unquote, urlparse

VERSION = 2
HOME = os.path.expanduser("~")
CLAUDE_DIR = os.path.join(HOME, ".claude", "projects")
CODEX_DIR = os.path.join(HOME, ".codex", "sessions")
CODEX_INDEX = os.path.join(HOME, ".codex", "session_index.jsonl")
CLAUDE_USER_MD = os.path.join(HOME, ".claude", "CLAUDE.md")
CODEX_AGENTS_MD = os.path.join(HOME, ".codex", "AGENTS.md")
CODEX_MEMORIES = os.path.join(HOME, ".codex", "memories")
OMP_DIR = os.path.join(os.environ.get("PI_CODING_AGENT_DIR") or os.path.join(HOME, ".omp", "agent"), "sessions")
OMP_FILE = re.compile(r"^.+_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$")
AGY_STATE = os.path.join(os.environ.get("CC_PANEL_AGY_DIR") or os.path.join(HOME, ".gemini"), "antigravity-cli")
AGY_SID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
AGY_TRANSCRIPTS = ("transcript_full.jsonl", "transcript.jsonl")
OPENCODE_DB = os.path.join(os.environ.get("XDG_DATA_HOME") or os.path.join(HOME, ".local", "share"), "opencode", "opencode.db")
OPENCODE_SID = re.compile(r"^ses_[0-9A-Za-z]{26}$")
MEMORY_MAX = 6000
STATE_DIR = os.path.join(HOME, ".cc-brain")
STATE_FILE = os.path.join(STATE_DIR, "collector-state.json")
HEAD_BYTES = 256 * 1024
TAIL_BYTES = 1024 * 1024
TEXT_MAX = 300
DIALOGUE_MSG_MAX = 4000
DIALOGUE_MAX = 400 * 1000

SECRET_PATTERNS = [
    re.compile(r"sk-[A-Za-z0-9_-]{16,}"),
    re.compile(r"gh[pousr]_[A-Za-z0-9]{20,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"xox[baprs]-[A-Za-z0-9-]{10,}"),
    re.compile(r"(?i)(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+"),
]


def redact(text):
    for p in SECRET_PATTERNS:
        text = p.sub("[redacted]", text)
    return text


def clip(text, n=TEXT_MAX):
    text = re.sub(r"\s+", " ", text or "").strip()
    return redact(text[:n])


def read_lines(path):
    size = os.path.getsize(path)
    with open(path, "rb") as f:
        if size <= HEAD_BYTES + TAIL_BYTES:
            data = f.read().decode("utf-8", "replace").split("\n")
            return data, data
        head = f.read(HEAD_BYTES).decode("utf-8", "replace").split("\n")[:-1]
        f.seek(size - TAIL_BYTES)
        tail = f.read().decode("utf-8", "replace").split("\n")[1:]
        return head, tail


def parse_json_lines(lines):
    out = []
    for line in lines:
        line = line.strip()
        if not line:
            continue
        try:
            out.append(json.loads(line))
        except ValueError:
            continue
    return out


def content_text(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for c in content:
            if isinstance(c, dict) and c.get("type") in ("text", "input_text", "output_text"):
                parts.append(c.get("text", ""))
        return " ".join(parts)
    return ""


CLAUDE_SKIP = re.compile(r"^\s*(<|\[Request interrupted|Caveat:)")


def parse_claude(path):
    head, tail = read_lines(path)
    hj, tj = parse_json_lines(head), parse_json_lines(tail)
    s = {"agent": "claude", "sid": os.path.basename(path)[:-6], "path": path,
         "cwd": "", "title": "", "first_prompt": "", "last_prompt": "", "last_reply": "",
         "started": "", "updated": ""}
    for j in hj:
        if not s["cwd"] and j.get("cwd"):
            s["cwd"] = j["cwd"]
        if not s["started"] and j.get("timestamp"):
            s["started"] = j["timestamp"]
        if not s["first_prompt"] and j.get("type") == "user" and isinstance(j.get("message"), dict):
            t = content_text(j["message"].get("content"))
            if t.strip() and not CLAUDE_SKIP.match(t):
                s["first_prompt"] = clip(t)
    for j in reversed(tj):
        t = j.get("type")
        if not s["updated"] and j.get("timestamp"):
            s["updated"] = j["timestamp"]
        if not s["title"] and t == "custom-title" and j.get("customTitle"):
            s["title"] = clip(j["customTitle"], 120)
        if not s["title"] and t == "ai-title" and j.get("aiTitle"):
            s["title"] = clip(j["aiTitle"], 120)
        if not s["last_prompt"] and t == "last-prompt" and j.get("lastPrompt"):
            s["last_prompt"] = clip(j["lastPrompt"])
        if isinstance(j.get("message"), dict):
            txt = content_text(j["message"].get("content"))
            if not s["last_reply"] and t == "assistant" and txt.strip():
                s["last_reply"] = clip(txt)
            if not s["last_prompt"] and t == "user" and txt.strip() and not CLAUDE_SKIP.match(txt):
                s["last_prompt"] = clip(txt)
    if not s["cwd"]:
        for j in tj:
            if j.get("cwd"):
                s["cwd"] = j["cwd"]
                break
    if not s["title"]:
        for j in hj:
            if j.get("type") in ("custom-title", "ai-title"):
                s["title"] = clip(j.get("customTitle") or j.get("aiTitle") or "", 120)
    return s


CODEX_REQUEST = re.compile(r"##\s*My request for Codex:\s*", re.I)


def codex_user_text(t):
    m = CODEX_REQUEST.search(t)
    if m:
        return t[m.end():]
    s = t.strip()
    if (not s or s.startswith("<") or s.startswith("# Files mentioned") or s.startswith("# AGENTS.md")
            or s.startswith("The following is the Codex agent history")):
        return ""
    return t


def load_codex_index():
    names = {}
    if os.path.exists(CODEX_INDEX):
        with open(CODEX_INDEX, encoding="utf-8", errors="replace") as f:
            for j in parse_json_lines(f):
                if j.get("id") and j.get("thread_name"):
                    names[j["id"]] = j["thread_name"]
    return names


def parse_codex(path, names=None):
    head, tail = read_lines(path)
    hj, tj = parse_json_lines(head), parse_json_lines(tail)
    s = {"agent": "codex", "sid": "", "path": path, "cwd": "", "title": "", "first_prompt": "",
         "last_prompt": "", "last_reply": "", "started": "", "updated": ""}
    for j in hj:
        p = j.get("payload") or {}
        if j.get("type") == "session_meta":
            s["sid"] = p.get("id") or p.get("session_id") or ""
            s["cwd"] = p.get("cwd", "")
            s["started"] = p.get("timestamp") or j.get("timestamp", "")
        if not s["first_prompt"] and j.get("type") == "response_item" and p.get("type") == "message" and p.get("role") == "user":
            t = codex_user_text(content_text(p.get("content")))
            if t.strip():
                s["first_prompt"] = clip(t)
    for j in reversed(tj):
        p = j.get("payload") or {}
        if not s["updated"] and j.get("timestamp"):
            s["updated"] = j["timestamp"]
        if j.get("type") == "response_item" and p.get("type") == "message":
            t = content_text(p.get("content"))
            if not s["last_reply"] and p.get("role") == "assistant" and t.strip():
                s["last_reply"] = clip(t)
            if not s["last_prompt"] and p.get("role") == "user":
                u = codex_user_text(t)
                if u.strip():
                    s["last_prompt"] = clip(u)
    if not s["sid"]:
        m = re.search(r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})", os.path.basename(path))
        s["sid"] = m.group(1) if m else os.path.basename(path)
    if names and names.get(s["sid"]):
        s["title"] = clip(names[s["sid"]], 120)
    return s


_git_cache = {}


def is_omp_file(path):
    return bool(OMP_FILE.match(os.path.basename(path)))


def omp_message(j):
    if j.get("type") != "message":
        return None, ""
    m = j.get("message") or {}
    role = m.get("role")
    if role == "user" and (m.get("attribution") or "user") == "user":
        return "user", content_text(m.get("content"))
    if role == "assistant":
        return "assistant", content_text(m.get("content"))
    return None, ""


def parse_omp(path):
    head, tail = read_lines(path)
    hj, tj = parse_json_lines(head), parse_json_lines(tail)
    m = OMP_FILE.match(os.path.basename(path))
    s = {"agent": "omp", "sid": m.group(1) if m else os.path.basename(path), "path": path, "cwd": "",
         "title": "", "first_prompt": "", "last_prompt": "", "last_reply": "", "started": "", "updated": ""}
    for j in hj:
        if j.get("type") == "session":
            s["sid"] = j.get("id") or s["sid"]
            s["cwd"] = j.get("cwd", "")
            s["started"] = j.get("timestamp", "")
        if j.get("type") in ("title", "title_change") and j.get("title"):
            s["title"] = clip(j["title"], 120)
        role, t = omp_message(j)
        if not s["first_prompt"] and role == "user" and t.strip():
            s["first_prompt"] = clip(t)
    for j in reversed(tj):
        if not s["updated"] and j.get("timestamp"):
            s["updated"] = j["timestamp"]
        role, t = omp_message(j)
        if not s["last_reply"] and role == "assistant" and t.strip():
            s["last_reply"] = clip(t)
        if not s["last_prompt"] and role == "user" and t.strip():
            s["last_prompt"] = clip(t)
    for j in reversed(tj):
        if j.get("type") == "title_change" and j.get("title"):
            s["title"] = clip(j["title"], 120)
            break
    return s


def agy_sid_of(path):
    parts = os.path.normpath(path).split(os.sep)
    return parts[-4] if len(parts) >= 4 and AGY_SID.match(parts[-4]) else ""


def is_agy_file(path):
    return os.path.basename(path) in AGY_TRANSCRIPTS and bool(agy_sid_of(path))


def agy_request(content):
    t = content if isinstance(content, str) else ""
    a = t.find("<USER_REQUEST>\n")
    if a < 0:
        return t.strip()
    b = t.rfind("\n</USER_REQUEST>")
    return (t[a + 15:b] if b > a else t[a + 15:]).strip()


def agy_message(j):
    if j.get("type") == "USER_INPUT":
        return "user", agy_request(j.get("content"))
    if j.get("type") == "PLANNER_RESPONSE":
        return "assistant", j.get("content") if isinstance(j.get("content"), str) else ""
    return None, ""


def agy_tools(j):
    if j.get("type") != "PLANNER_RESPONSE":
        return []
    out = []
    for c in j.get("tool_calls") or []:
        if not isinstance(c, dict):
            continue
        a = c.get("args") if isinstance(c.get("args"), dict) else {}
        brief = ""
        for k in ("CommandLine", "AbsolutePath", "TargetFile", "Path", "File", "DirectoryPath", "toolSummary"):
            v = a.get(k)
            if isinstance(v, str) and v:
                try:
                    v = json.loads(v)
                except ValueError:
                    pass
                brief = v if isinstance(v, str) else json.dumps(v)
                break
        out.append("%s %s" % (c.get("name"), (brief or json.dumps(a))[:300]))
    return out


def agy_folder(uri):
    p = unquote(urlparse(uri).path)
    return p[1:].replace("/", "\\") if re.match(r"^/[A-Za-z]:/", p) else p


def agy_summary(sid):
    db = os.path.join(AGY_STATE, "conversation_summaries.db")
    if not os.path.isfile(db):
        return None
    try:
        con = sqlite3.connect("file:%s?mode=ro" % quote(db), uri=True, timeout=1)
        try:
            row = con.execute("SELECT title, workspace_uris, parent_conversation_id FROM conversation_summaries "
                              "WHERE conversation_id = ?", (sid,)).fetchone()
        finally:
            con.close()
    except Exception:
        return None
    if not row:
        return None
    cwd = ""
    try:
        uris = json.loads(row[1] or "[]")
    except ValueError:
        uris = []
    for u in uris if isinstance(uris, list) else []:
        if isinstance(u, str) and u.startswith("file://"):
            cwd = agy_folder(u)
            break
    return row[0] or "", cwd, row[2] or ""


AGY_LATER = "later"


def parse_agy(path, summary=None, subagents=False):
    sid = agy_sid_of(path)
    summary = summary or agy_summary(sid)
    if summary is None:
        return AGY_LATER
    title, cwd, parent = summary
    if parent and not subagents:
        return None
    head, tail = read_lines(path)
    hj, tj = parse_json_lines(head), parse_json_lines(tail)
    s = {"agent": "agy", "sid": sid, "path": path, "cwd": cwd, "title": clip(title, 120), "first_prompt": "",
         "last_prompt": "", "last_reply": "", "started": "", "updated": ""}
    for j in hj:
        if not s["started"] and j.get("created_at"):
            s["started"] = j["created_at"]
        role, t = agy_message(j)
        if not s["first_prompt"] and role == "user" and t.strip():
            s["first_prompt"] = clip(t)
    for j in reversed(tj):
        if not s["updated"] and j.get("created_at"):
            s["updated"] = j["created_at"]
        role, t = agy_message(j)
        if not s["last_reply"] and role == "assistant" and t.strip():
            s["last_reply"] = clip(t)
        if not s["last_prompt"] and role == "user" and t.strip():
            s["last_prompt"] = clip(t)
    return s


def opencode_ref(path):
    db, sep, sid = path.rpartition("#")
    return (db, sid) if sep and OPENCODE_SID.match(sid) and db.endswith("opencode.db") else ("", "")


def is_opencode_path(path):
    return bool(opencode_ref(path)[1])


class OpenCodeUnreadable(Exception):
    pass


def opencode_query(db, sql, args=()):
    if not os.path.isfile(db):
        return []
    try:
        con = sqlite3.connect("file:%s?mode=ro" % quote(db), uri=True, timeout=1)
        try:
            return con.execute(sql, args).fetchall()
        finally:
            con.close()
    except Exception as e:
        raise OpenCodeUnreadable(str(e)[:200]) from e


def opencode_sessions(db=None):
    db = db or OPENCODE_DB
    rows = opencode_query(db, "SELECT s.id, s.time_updated, "
                              "(SELECT count(*) || ':' || coalesce(max(p.time_updated), 0) || ':' || coalesce(sum(length(p.data)), 0) "
                              "FROM part p WHERE p.session_id = s.id) "
                              "FROM session s WHERE s.parent_id IS NULL AND s.time_archived IS NULL "
                              "AND EXISTS (SELECT 1 FROM message m WHERE m.session_id = s.id)")
    return [(r[0], int(r[1] or 0), str(r[2] or "0:0:0")) for r in rows if OPENCODE_SID.match(r[0] or "")]


def opencode_listing():
    try:
        return opencode_sessions()
    except (OpenCodeUnreadable, ValueError, TypeError):
        return None


def opencode_iso(ms):
    import datetime
    if not ms:
        return ""
    return datetime.datetime.fromtimestamp(ms / 1000, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def opencode_messages(path):
    db, sid = opencode_ref(path)
    if not sid:
        return []
    msgs, by_id = [], {}
    for mid, created, data in opencode_query(db, "SELECT id, time_created, data FROM message WHERE session_id = ? "
                                                 "ORDER BY time_created, id", (sid,)):
        try:
            d = json.loads(data or "{}")
        except ValueError:
            d = {}
        m = {"role": d.get("role") or "", "ts": opencode_iso((d.get("time") or {}).get("created") or created), "parts": []}
        msgs.append(m)
        by_id[mid] = m
    for mid, data in opencode_query(db, "SELECT message_id, data FROM part WHERE session_id = ? ORDER BY message_id, id", (sid,)):
        try:
            by_id.get(mid, {"parts": []})["parts"].append(json.loads(data or "{}"))
        except ValueError:
            pass
    return msgs


def opencode_text(m):
    return "\n".join(p.get("text") or "" for p in m["parts"]
                     if p.get("type") == "text" and not p.get("synthetic") and not p.get("ignored")).strip()


def opencode_items(path):
    items = []
    for m in opencode_messages(path):
        if m["role"] == "user":
            t = opencode_text(m)
            if t:
                items.append(("user", t, m["ts"]))
            continue
        if m["role"] != "assistant":
            continue
        for p in m["parts"]:
            if p.get("type") == "text" and not p.get("synthetic") and (p.get("text") or "").strip():
                items.append(("assistant", p["text"].strip(), m["ts"]))
            elif p.get("type") == "tool":
                inp = (p.get("state") or {}).get("input") or {}
                brief = (inp.get("command") or inp.get("filePath") or json.dumps(inp)[:200]) if isinstance(inp, dict) else inp
                items.append(("tool", "%s %s" % (p.get("tool"), str(brief)[:300]), m["ts"]))
    return items


def parse_opencode(path):
    db, sid = opencode_ref(path)
    rows = opencode_query(db, "SELECT directory, title, time_created, time_updated FROM session WHERE id = ?", (sid,))
    if not rows:
        raise OpenCodeUnreadable("session %s is not in %s" % (sid, db))
    cwd, title, created, updated = rows[0]
    if re.match(r"^New session - \d{4}-", title or ""):
        title = ""
    s = {"agent": "opencode", "sid": sid, "path": path, "cwd": cwd or "", "title": clip(title, 120), "first_prompt": "",
         "last_prompt": "", "last_reply": "", "started": opencode_iso(created), "updated": opencode_iso(updated)}
    items = opencode_items(path)
    for r, txt, _ in items:
        if r == "user" and not s["first_prompt"]:
            s["first_prompt"] = clip(txt)
    for r, txt, _ in reversed(items):
        if r == "user" and not s["last_prompt"]:
            s["last_prompt"] = clip(txt)
        if r == "assistant" and not s["last_reply"]:
            s["last_reply"] = clip(txt)
    return s


def normalize_remote(url):
    url = url.strip()
    url = re.sub(r"\.git$", "", url)
    m = re.match(r"^[\w.-]+@([\w.-]+):(.+)$", url)
    if m:
        return (m.group(1) + "/" + m.group(2)).lower()
    m = re.match(r"^\w+://(?:[^@/]+@)?([^/]+)/(.+)$", url)
    if m:
        return (m.group(1) + "/" + m.group(2)).lower()
    return url.lower()


def project_key(cwd):
    if not cwd:
        return ""
    if cwd in _git_cache:
        return _git_cache[cwd]
    key = ""
    if os.path.isdir(cwd):
        try:
            out = subprocess.run(["git", "-C", cwd, "config", "--get", "remote.origin.url"],
                                 capture_output=True, text=True, timeout=5, env=clean_git_env())
            if out.returncode == 0 and out.stdout.strip():
                key = "git:" + normalize_remote(out.stdout)
        except (OSError, subprocess.SubprocessError):
            pass
    if not key:
        base = re.split(r"[\\/]", cwd.rstrip("\\/"))[-1]
        key = "folder:" + base.lower()
    _git_cache[cwd] = key
    return key


def read_text(path):
    with open(path, encoding="utf-8", errors="replace") as f:
        return f.read()


def parse_frontmatter(text):
    meta, body = {}, text
    if text.startswith("---"):
        end = text.find("\n---", 3)
        if end > 0:
            for line in text[3:end].splitlines():
                m = re.match(r"^\s*(name|description|type)\s*:\s*(.*)$", line)
                if m:
                    meta[m.group(1)] = m.group(2).strip().strip('"')
            body = text[end + 4:].lstrip("\n")
    return meta, body


def memory(source, scope, path, name, body, description="", kind="", project="", folder=""):
    try:
        mtime = int(os.path.getmtime(path))
    except OSError:
        mtime = 0
    return {"source": source, "scope": scope, "path": path, "name": clip(name, 120),
            "description": clip(description, 300), "kind": kind, "project": project, "folder": folder,
            "body": redact(body.strip()[:MEMORY_MAX]), "mtime": mtime}


def claude_folder_of(slug_dir):
    for f in sorted(os.listdir(slug_dir)):
        if f.endswith(".jsonl"):
            try:
                head, _ = read_lines(os.path.join(slug_dir, f))
            except OSError:
                continue
            for j in parse_json_lines(head[:50]):
                if j.get("cwd"):
                    return j["cwd"]
    return ""


def split_codex_task_groups(text):
    parts = re.split(r"(?m)^# Task Group:\s*", text)
    out = []
    for part in parts[1:]:
        title, _, rest = part.partition("\n")
        m = re.search(r"applies_to:\s*cwd=([^;\n]+)", rest)
        scope_m = re.search(r"(?m)^scope:\s*(.+)$", rest)
        out.append({"title": title.strip(), "folder": m.group(1).strip() if m else "",
                    "scope": scope_m.group(1).strip() if scope_m else "", "body": "# " + title.strip() + "\n" + rest})
    return out


def collect_memories():
    mems = []
    if os.path.isfile(CLAUDE_USER_MD):
        mems.append(memory("claude", "user", CLAUDE_USER_MD, "Global CLAUDE.md", read_text(CLAUDE_USER_MD),
                           "User-level instructions for every Claude Code session", "instructions"))
    if os.path.isdir(CLAUDE_DIR):
        for d in sorted(os.listdir(CLAUDE_DIR)):
            mdir = os.path.join(CLAUDE_DIR, d, "memory")
            if not os.path.isdir(mdir):
                continue
            folder = claude_folder_of(os.path.join(CLAUDE_DIR, d))
            proj = project_key(folder) if folder else "folder:" + d.rstrip("-").split("-")[-1].lower()
            for f in sorted(os.listdir(mdir)):
                if not f.endswith(".md") or f == "MEMORY.md":
                    continue
                path = os.path.join(mdir, f)
                meta, body = parse_frontmatter(read_text(path))
                mems.append(memory("claude", "project", path, meta.get("name") or f[:-3], body,
                                   meta.get("description", ""), meta.get("type", ""), proj, folder))
    if os.path.isfile(CODEX_AGENTS_MD):
        mems.append(memory("codex", "user", CODEX_AGENTS_MD, "Global AGENTS.md", read_text(CODEX_AGENTS_MD),
                           "User-level instructions for every Codex session", "instructions"))
    summary = os.path.join(CODEX_MEMORIES, "memory_summary.md")
    if os.path.isfile(summary):
        mems.append(memory("codex", "user", summary, "Codex user profile and preferences", read_text(summary),
                           "Summary Codex keeps of the user", "user"))
    index = os.path.join(CODEX_MEMORIES, "MEMORY.md")
    if os.path.isfile(index):
        groups = split_codex_task_groups(read_text(index))
        if not groups and read_text(index).strip():
            groups = [{"title": "Codex MEMORY.md", "folder": "", "scope": "", "body": read_text(index)}]
        for g in groups:
            mems.append(memory("codex", "project" if g["folder"] else "user", index, g["title"], g["body"],
                               g["scope"], "task-group", project_key(g["folder"]) if g["folder"] else "", g["folder"]))
    return mems


HANDOFF_DIR = os.path.join(STATE_DIR, "handoffs")


GIT_LOCAL_VARS = ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
                  "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_NAMESPACE", "GIT_CEILING_DIRECTORIES", "GIT_IMPLICIT_WORK_TREE",
                  "GIT_GRAFT_FILE", "GIT_REPLACE_REF_BASE", "GIT_SHALLOW_FILE", "GIT_CONFIG", "GIT_CONFIG_PARAMETERS",
                  "GIT_CONFIG_COUNT", "GIT_EXEC_PATH_UNUSED")


def clean_git_env(extra=None):
    env = {k: v for k, v in os.environ.items() if k not in GIT_LOCAL_VARS and not k.startswith("GIT_CONFIG_KEY_")
           and not k.startswith("GIT_CONFIG_VALUE_")}
    env.update(extra or {})
    return env


def _git(cwd, *args, env=None, check=True, binary=False):
    p = subprocess.run(["git", *args], cwd=cwd, capture_output=True, env=env or clean_git_env(), timeout=600)
    if check and p.returncode != 0:
        raise RuntimeError("git %s: %s" % (args[0], p.stderr.decode("utf-8", "replace").strip()[-400:]))
    return p.stdout if binary else p.stdout.decode("utf-8", "replace").strip()


def git_info(cwd):
    if not os.path.isdir(cwd):
        return {"git": False, "error": "folder not found"}
    top = subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=cwd, capture_output=True, text=True,
                         env=clean_git_env())
    if top.returncode != 0:
        return {"git": False, "root": os.path.abspath(cwd), "branch": "(no git)", "head": "", "status": "",
                "remote": "", "log": "", "files": plain_info(cwd), "task_files": task_files(cwd)}
    root = top.stdout.strip()
    has_head = subprocess.run(["git", "rev-parse", "--verify", "HEAD"], cwd=root, capture_output=True,
                              env=clean_git_env()).returncode == 0
    return {"git": True, "root": root,
            "branch": _git(root, "rev-parse", "--abbrev-ref", "HEAD", check=False),
            "head": _git(root, "rev-parse", "HEAD") if has_head else "",
            "status": _git(root, "status", "--porcelain", "--untracked-files=all", check=False),
            "remote": _git(root, "config", "--get", "remote.origin.url", check=False),
            "log": _git(root, "log", "--oneline", "-8", check=False) if has_head else "",
            "task_files": task_files(root)}


TASK_FILE_NAMES = ("TASK.md", "TODO.md", "NOTES.md", "README.md", "PLAN.md", "AGENTS.md", "CLAUDE.md")


def task_files(root, limit=3000):
    out = {}
    for name in TASK_FILE_NAMES:
        p = os.path.join(root, name)
        if os.path.isfile(p):
            with open(p, encoding="utf-8", errors="replace") as f:
                out[name] = redact(f.read(limit))
    return out


def snapshot(cwd, hid):
    if not re.match(r"^[A-Za-z0-9_-]{4,40}$", hid):
        raise ValueError("bad handoff id")
    info = git_info(cwd)
    if not info.get("git"):
        if info.get("error"):
            raise RuntimeError("%s: %s" % (info["error"], cwd))
        return snapshot_plain(cwd, hid)
    root = info["root"]
    os.makedirs(STATE_DIR, exist_ok=True)
    tmp_index = os.path.join(STATE_DIR, "index-" + hid)
    env = clean_git_env({"GIT_INDEX_FILE": tmp_index, "GIT_AUTHOR_NAME": "handoff", "GIT_AUTHOR_EMAIL": "handoff@cc-brain",
                         "GIT_COMMITTER_NAME": "handoff", "GIT_COMMITTER_EMAIL": "handoff@cc-brain"})
    ref = "refs/handoff/" + hid
    bundle_path = os.path.join(STATE_DIR, "bundle-" + hid)
    try:
        if info["head"]:
            _git(root, "read-tree", "HEAD", env=env)
        _git(root, "add", "-A", env=env)
        tree = _git(root, "write-tree", env=env)
        parents = ["-p", info["head"]] if info["head"] else []
        commit = _git(root, "commit-tree", tree, *parents, "-m", "handoff %s: work in progress from %s"
                      % (hid, socket.gethostname()), env=env)
        _git(root, "update-ref", ref, commit)
        _git(root, "bundle", "create", bundle_path, ref)
        with open(bundle_path, "rb") as f:
            return f.read()
    finally:
        subprocess.run(["git", "update-ref", "-d", ref], cwd=root, capture_output=True, env=clean_git_env())
        for p in (tmp_index, bundle_path):
            if os.path.exists(p):
                os.remove(p)


PLAIN_EXCLUDES = ["node_modules/", ".venv/", "venv/", "env/", "__pycache__/", "*.pyc", ".DS_Store", "Thumbs.db",
                  "dist/", "build/", ".next/", ".cache/", "target/", "bin/Debug/", "bin/Release/", "obj/",
                  ".idea/", ".vs/", "*.log", ".git/"]
PLAIN_MAX_FILE = 20 * 1024 * 1024
PLAIN_MAX_TOTAL = 300 * 1024 * 1024


def _rmtree(path):
    import shutil
    import stat

    def again(func, p, _exc):
        try:
            os.chmod(p, stat.S_IWRITE)
            func(p)
        except OSError:
            pass
    if sys.version_info >= (3, 12):
        shutil.rmtree(path, onexc=again)
    else:
        shutil.rmtree(path, onerror=again)


def snapshot_plain(folder, hid):
    folder = os.path.abspath(folder)
    gitdir = os.path.join(STATE_DIR, "plain-" + hid + ".git")
    bundle_path = os.path.join(STATE_DIR, "bundle-" + hid)
    os.makedirs(STATE_DIR, exist_ok=True)
    skipped, total = [], 0
    for root, dirs, files in os.walk(folder):
        rel_root = os.path.relpath(root, folder).replace("\\", "/")
        dirs[:] = [d for d in dirs if (d + "/") not in PLAIN_EXCLUDES and d != ".git"]
        for f in files:
            p = os.path.join(root, f)
            try:
                size = os.path.getsize(p)
            except OSError:
                continue
            rel = f if rel_root == "." else rel_root + "/" + f
            if size > PLAIN_MAX_FILE:
                skipped.append("%s (%d MB)" % (rel, size // (1024 * 1024)))
            else:
                total += size
    if total > PLAIN_MAX_TOTAL:
        raise RuntimeError("folder too large to hand off without git: %d MB" % (total // (1024 * 1024)))
    env = clean_git_env({"GIT_DIR": gitdir, "GIT_WORK_TREE": folder, "GIT_AUTHOR_NAME": "handoff",
                         "GIT_AUTHOR_EMAIL": "handoff@cc-brain", "GIT_COMMITTER_NAME": "handoff",
                         "GIT_COMMITTER_EMAIL": "handoff@cc-brain"})
    try:
        _git(STATE_DIR, "init", "-q", env=env)
        with open(os.path.join(gitdir, "info", "exclude"), "w") as f:
            f.write("\n".join(PLAIN_EXCLUDES + [s.split(" (")[0] for s in skipped]) + "\n")
        _git(STATE_DIR, "add", "-A", env=env)
        if skipped:
            note = "Files not copied by the handoff (too large):\n" + "\n".join(skipped) + "\n"
            blob = subprocess.run(["git", "hash-object", "-w", "--stdin"], input=note.encode(), capture_output=True,
                                  env=env, cwd=STATE_DIR, check=True).stdout.decode().strip()
            _git(STATE_DIR, "update-index", "--add", "--cacheinfo", "100644,%s,.handoff-skipped.txt" % blob, env=env)
        tree = _git(STATE_DIR, "write-tree", env=env)
        commit = _git(STATE_DIR, "commit-tree", tree, "-m", "handoff %s: folder snapshot from %s (no git)"
                      % (hid, socket.gethostname()), env=env)
        _git(STATE_DIR, "update-ref", "refs/handoff/" + hid, commit, env=env)
        _git(STATE_DIR, "bundle", "create", bundle_path, "refs/handoff/" + hid, env=env)
        with open(bundle_path, "rb") as f:
            return f.read()
    finally:
        _rmtree(gitdir)
        if os.path.exists(bundle_path):
            os.remove(bundle_path)


def plain_info(folder, limit=60):
    names = []
    for root, dirs, files in os.walk(folder):
        dirs[:] = [d for d in dirs if (d + "/") not in PLAIN_EXCLUDES and d != ".git"]
        for f in files:
            names.append(os.path.relpath(os.path.join(root, f), folder).replace("\\", "/"))
            if len(names) >= limit:
                return names
    return names


def apply_bundle(data, hid, name):
    if not re.match(r"^[A-Za-z0-9_-]{4,40}$", hid):
        raise ValueError("bad handoff id")
    name = re.sub(r"[^A-Za-z0-9._-]", "_", name or "project")[:60] or "project"
    target = os.path.join(HANDOFF_DIR, hid, name)
    if os.path.exists(target):
        raise RuntimeError("target exists: %s" % target)
    os.makedirs(target)
    bundle_path = os.path.join(HANDOFF_DIR, hid, "code.bundle")
    with open(bundle_path, "wb") as f:
        f.write(data)
    _git(target, "init", "-q")
    _git(target, "fetch", "-q", bundle_path, "refs/handoff/%s:refs/heads/handoff/%s" % (hid, hid))
    _git(target, "checkout", "-q", "handoff/" + hid)
    os.remove(bundle_path)
    return {"target_path": target, "branch": "handoff/" + hid, "head": _git(target, "rev-parse", "HEAD")}


def dialogue_items(path):
    if is_opencode_path(path):
        return opencode_items(path)
    is_codex = "rollout-" in os.path.basename(path)
    is_omp = is_omp_file(path)
    is_agy = is_agy_file(path)
    items = []
    with open(path, encoding="utf-8", errors="replace") as f:
        for j in parse_json_lines(f):
            ts = j.get("timestamp") or ""
            if is_agy:
                ts = j.get("created_at") or ""
                role, t = agy_message(j)
                if role and t.strip():
                    items.append((role, t.strip(), ts))
                items.extend(("tool", t, ts) for t in agy_tools(j))
                continue
            if is_omp:
                role, t = omp_message(j)
                if role and t.strip():
                    items.append((role, t.strip(), ts))
                m = j.get("message") or {}
                if j.get("type") == "message" and m.get("role") == "assistant" and isinstance(m.get("content"), list):
                    for part in m["content"]:
                        if isinstance(part, dict) and part.get("type") == "toolCall":
                            a = part.get("arguments") or {}
                            brief = (a.get("command") or a.get("path") or json.dumps(a)[:200]) if isinstance(a, dict) else a
                            items.append(("tool", "%s %s" % (part.get("name"), str(brief)[:300]), ts))
                continue
            if is_codex:
                p = j.get("payload") or {}
                if j.get("type") == "response_item" and p.get("type") == "message" and p.get("role") in ("user", "assistant"):
                    t = content_text(p.get("content"))
                    t = codex_user_text(t) if p["role"] == "user" else t
                    if t.strip():
                        items.append((p["role"], t.strip(), ts))
                elif j.get("type") == "response_item" and p.get("type") in ("function_call", "custom_tool_call"):
                    items.append(("tool", "%s %s" % (p.get("name"), str(p.get("arguments") or p.get("input") or "")[:300]), ts))
                continue
            m = j.get("message")
            if not isinstance(m, dict):
                continue
            c = m.get("content")
            if j.get("type") == "user":
                t = content_text(c)
                if t.strip() and not CLAUDE_SKIP.match(t):
                    items.append(("user", t.strip(), ts))
            elif j.get("type") == "assistant" and isinstance(c, list):
                for part in c:
                    if not isinstance(part, dict):
                        continue
                    if part.get("type") == "text" and part.get("text", "").strip():
                        items.append(("assistant", part["text"].strip(), ts))
                    elif part.get("type") == "tool_use":
                        inp = part.get("input") or {}
                        brief = inp.get("file_path") or inp.get("command") or inp.get("pattern") or json.dumps(inp)[:200]
                        items.append(("tool", "%s %s" % (part.get("name"), str(brief)[:300]), ts))
    return items


def transcript_digest(path, max_chars=40000):
    lines = ["%s: %s" % (r, redact(t)) for r, t, _ in dialogue_items(path)]
    first = lines[:3]
    text = "\n".join(lines)
    if len(text) > max_chars:
        tail = text[-(max_chars - 3000):]
        text = "\n".join(first)[:3000] + "\n[... earlier part omitted ...]\n" + tail
    return text


def dialogue(path, msg_max=None, total_max=None):
    msg_max = msg_max or DIALOGUE_MSG_MAX
    total_max = total_max or DIALOGUE_MAX
    out = []
    for r, t, ts in dialogue_items(path):
        t = redact(t)
        if len(t) > msg_max:
            t = t[:msg_max] + " [... cut ...]"
        out.append({"r": r, "t": t, "ts": ts})
    if sum(len(m["t"]) for m in out) > total_max:
        head, used, tail = out[:3], sum(len(m["t"]) for m in out[:3]), []
        for m in reversed(out[3:]):
            if used + len(m["t"]) > total_max:
                break
            used += len(m["t"])
            tail.append(m)
        out = head + [{"r": "tool", "t": "[... %d earlier messages left out ...]" % (len(out) - 3 - len(tail)), "ts": ""}] + tail[::-1]
    return out


def session_files(opencode=None):
    if os.path.isdir(CLAUDE_DIR):
        for d in os.listdir(CLAUDE_DIR):
            full = os.path.join(CLAUDE_DIR, d)
            if not os.path.isdir(full):
                continue
            for f in os.listdir(full):
                if f.endswith(".jsonl"):
                    yield "claude", os.path.join(full, f)
    if os.path.isdir(CODEX_DIR):
        for root, _, files in os.walk(CODEX_DIR):
            for f in files:
                if f.endswith(".jsonl"):
                    yield "codex", os.path.join(root, f)
    if os.path.isdir(OMP_DIR):
        for d in os.listdir(OMP_DIR):
            full = os.path.join(OMP_DIR, d)
            if not os.path.isdir(full):
                continue
            for f in os.listdir(full):
                if OMP_FILE.match(f):
                    yield "omp", os.path.join(full, f)
    agy_brain = os.path.join(AGY_STATE, "brain")
    if os.path.isdir(agy_brain):
        for d in os.listdir(agy_brain):
            if not AGY_SID.match(d):
                continue
            logs = os.path.join(agy_brain, d, ".system_generated", "logs")
            f = next((os.path.join(logs, n) for n in AGY_TRANSCRIPTS if os.path.isfile(os.path.join(logs, n))), None)
            if f:
                yield "agy", f
    for sid, _, _ in (opencode_listing() if opencode is None else opencode) or []:
        yield "opencode", OPENCODE_DB + "#" + sid


def load_state():
    try:
        with open(STATE_FILE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_state(state):
    os.makedirs(STATE_DIR, exist_ok=True)
    tmp = STATE_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f)
    os.replace(tmp, STATE_FILE)


def machine_id():
    raw = os.environ.get("CC_MACHINE_ID", "")
    try:
        if raw:
            pass
        elif sys.platform == "darwin":
            out = subprocess.run(["ioreg", "-rd1", "-c", "IOPlatformExpertDevice"], capture_output=True,
                                 text=True, timeout=5).stdout
            m = re.search(r'"IOPlatformUUID"\s*=\s*"([^"]+)"', out)
            raw = m.group(1) if m else ""
        elif sys.platform == "win32":
            out = subprocess.run(["reg", "query", r"HKLM\SOFTWARE\Microsoft\Cryptography", "/v", "MachineGuid"],
                                 capture_output=True, text=True, timeout=5).stdout
            m = re.search(r"MachineGuid\s+REG_SZ\s+(\S+)", out)
            raw = m.group(1) if m else ""
        else:
            for f in ("/etc/machine-id", "/var/lib/dbus/machine-id"):
                if os.path.exists(f):
                    raw = open(f).read().strip()
                    break
    except (OSError, subprocess.SubprocessError):
        raw = ""
    if not raw:
        return ""
    import hashlib
    return hashlib.sha256(("cc-brain-machine:" + raw).encode()).hexdigest()[:32]


def collect(all_sessions=False, dialogue_too=True):
    state = {} if all_sessions else load_state()
    new_state = {}
    names = load_codex_index()
    sessions, errors = [], []
    listing = opencode_listing()
    if listing is None:
        for p, v in state.items():
            if is_opencode_path(p):
                new_state[p] = v
    oc = {OPENCODE_DB + "#" + sid: (updated, parts) for sid, updated, parts in listing or []}
    for agent, path in session_files(listing or []):
        if agent == "opencode":
            updated, parts = oc[path]
            mtime, size = updated // 1000, int(parts.split(":")[0])
            stamp = "%d:%s" % (updated, parts) + (":v%d" % VERSION if dialogue_too else "")
        else:
            try:
                st = os.stat(path)
            except OSError:
                continue
            mtime, size = int(st.st_mtime), st.st_size
            stamp = "%d:%d" % (mtime, size) + (":v%d" % VERSION if dialogue_too else "")
        summary = agy_summary(agy_sid_of(path)) if agent == "agy" else None
        if summary:
            stamp += ":" + hashlib.sha1(summary[0].encode("utf-8")).hexdigest()[:8]
        new_state[path] = stamp
        if state.get(path) == stamp:
            continue
        try:
            if agent == "claude":
                s = parse_claude(path)
            elif agent == "opencode":
                s = parse_opencode(path)
            elif agent == "omp":
                s = parse_omp(path)
            elif agent == "agy":
                s = parse_agy(path, summary)
                if s == AGY_LATER:
                    if path in state:
                        new_state[path] = state[path]
                    else:
                        del new_state[path]
                    continue
                if s is None:
                    continue
            else:
                s = parse_codex(path, names)
            if not (s["first_prompt"] or s["last_prompt"] or s["title"]):
                continue
            s["project"] = project_key(s["cwd"])
            s["size"] = size
            s["mtime"] = mtime
            if dialogue_too:
                s["messages"] = dialogue(path)
            sessions.append(s)
        except Exception as e:
            errors.append({"path": path, "error": str(e)[:200]})
            if agent == "opencode":
                if path in state:
                    new_state[path] = state[path]
                else:
                    new_state.pop(path, None)
    known = set(new_state)
    removed = [p for p in state if p not in known]
    return {
        "version": VERSION,
        "device": socket.gethostname().split(".")[0].lower(),
        "os": platform.system(),
        "home": HOME,
        "machine": machine_id(),
        "sessions": sessions,
        "memories": collect_memories(),
        "removed": removed,
        "errors": errors,
    }, new_state


def main(argv):
    if "--git-info" in argv:
        out = git_info(argv[argv.index("--git-info") + 1])
    elif "--snapshot" in argv:
        i = argv.index("--snapshot")
        data = snapshot(argv[i + 1], argv[i + 2])
        sys.stdout.buffer.write(data)
        sys.stdout.flush()
        return
    elif "--apply" in argv:
        i = argv.index("--apply")
        out = apply_bundle(sys.stdin.buffer.read(), argv[i + 1], argv[i + 2])
    elif "--transcript" in argv:
        out = {"text": transcript_digest(argv[argv.index("--transcript") + 1])}
    elif "--file" in argv:
        path = argv[argv.index("--file") + 1]
        if is_opencode_path(path):
            s = parse_opencode(path)
        elif "rollout-" in os.path.basename(path):
            s = parse_codex(path)
        elif is_omp_file(path):
            s = parse_omp(path)
        elif is_agy_file(path):
            s = parse_agy(path, agy_summary(agy_sid_of(path)) or ("", "", ""), subagents=True)
        else:
            s = parse_claude(path)
        s["project"] = project_key(s["cwd"])
        out = s
    else:
        out, new_state = collect(all_sessions="--all" in argv)
        if "--dry-run" not in argv:
            save_state(new_state)
    data = json.dumps(out, ensure_ascii=False)
    try:
        sys.stdout.buffer.write(data.encode("utf-8"))
    except AttributeError:
        sys.stdout.write(data)
    sys.stdout.flush()


if __name__ == "__main__":
    main(sys.argv[1:])
