import hashlib
import hmac
import os
import re
import secrets
import threading
import time

ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
CODE_TTL = 15 * 60
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,30}$")
ID_RE = re.compile(r"^d[0-9a-f]{16}$")
MACHINE_RE = re.compile(r"^[0-9a-f]{32}$")
MAX_PENDING = 50
PENDING_MAX_AGE = 7 * 86400

SCHEMA = """
CREATE TABLE IF NOT EXISTS cloud_devices (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, asked_name TEXT, os TEXT, host TEXT,
  status TEXT NOT NULL,            -- pending, approved, ignored, revoked
  poll_hash TEXT, token_hash TEXT, token_sent INTEGER DEFAULT 0, via TEXT,
  created INTEGER, decided INTEGER, last_seen INTEGER, sessions INTEGER DEFAULT 0, last_error TEXT DEFAULT '',
  machine TEXT DEFAULT '',         -- collector.machine_id() of the computer that holds the token
  decided_by TEXT DEFAULT ''       -- who made the last decision: the deciding device's name
);
CREATE UNIQUE INDEX IF NOT EXISTS cloud_devices_token ON cloud_devices(token_hash);
CREATE TABLE IF NOT EXISTS join_codes (
  code_hash TEXT PRIMARY KEY, device_name TEXT NOT NULL, created INTEGER, expires INTEGER, used INTEGER DEFAULT 0,
  made_by TEXT DEFAULT '',         -- the id of the device that made the code ('' for the first-device code)
  kind TEXT DEFAULT 'device'       -- device: made for a named device; first: the first-device code
);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
"""


def new_token():
    return secrets.token_urlsafe(32)


def hash_secret(s):
    return hashlib.sha256(str(s).encode("utf-8")).hexdigest()


def same(a, b):
    a, b = str(a or ""), str(b or "")
    return bool(a) and bool(b) and hmac.compare_digest(a.encode(), b.encode())


def _checks(data):
    n, factor, total = len(ALPHA), 2, 0
    for ch in reversed(data):
        add = factor * ALPHA.index(ch)
        total += add // n + add % n
        factor = 3 - factor
    return ALPHA[(n - total % n) % n] + ALPHA[hashlib.sha256(data.encode()).digest()[0] % n]


def new_code():
    data = "".join(secrets.choice(ALPHA) for _ in range(8))
    s = data + _checks(data)
    return "%s-%s-%s" % (s[:4], s[4:8], s[8:])


def normalize_code(code):
    return re.sub(r"[\s-]", "", str(code or "")).upper()


def code_well_formed(code):
    s = normalize_code(code)
    return len(s) == 10 and all(c in ALPHA for c in s) and s[8:] == _checks(s[:8])


RECOVERY_META = "recovery_hash"
HASH_RE = re.compile(r"^[0-9a-f]{64}$")


def recovery_well_formed(key):
    s = normalize_code(key)
    return len(s) == 24 and all(c in ALPHA for c in s) and s[22:] == _checks(s[:22])


FIRST_SECRET_LEN = 52
FIRST_HASH_TTL = 24 * 3600


def first_secret_well_formed(s):
    s = normalize_code(s)
    return len(s) == FIRST_SECRET_LEN and all(c in ALPHA for c in s)


class RateLimiter:

    def __init__(self):
        self.hits = {}
        self.lock = threading.Lock()

    def _recent(self, key, window, now):
        lst = [t for t in self.hits.get(key, []) if t > now - window]
        if lst:
            self.hits[key] = lst
        else:
            self.hits.pop(key, None)
        return lst

    def over(self, key, limit, window, now=None):
        now = time.time() if now is None else now
        with self.lock:
            return len(self._recent(key, window, now)) >= limit

    def hit(self, key, limit, window, now=None):
        now = time.time() if now is None else now
        with self.lock:
            if len(self.hits) > 20000:
                for k in [k for k, v in self.hits.items() if not v or v[-1] < now - 3600]:
                    del self.hits[k]
            lst = self._recent(key, window, now)
            if len(lst) >= limit:
                return False
            self.hits.setdefault(key, []).append(now)
            return True

    def reset(self):
        with self.lock:
            self.hits.clear()


def init(db):
    db.executescript(SCHEMA)
    cols = [r[1] for r in db.execute("PRAGMA table_info(cloud_devices)")]
    for col in ("machine", "decided_by"):
        if col not in cols:
            with db:
                db.execute("ALTER TABLE cloud_devices ADD COLUMN %s TEXT DEFAULT ''" % col)
    if "made_by" not in [r[1] for r in db.execute("PRAGMA table_info(join_codes)")]:
        with db:
            db.execute("ALTER TABLE join_codes ADD COLUMN made_by TEXT DEFAULT ''")
    if "kind" not in [r[1] for r in db.execute("PRAGMA table_info(join_codes)")]:
        with db:
            db.execute("ALTER TABLE join_codes ADD COLUMN kind TEXT DEFAULT 'device'")


def clean_machine(m):
    m = str(m or "").strip().lower()
    return m if MACHINE_RE.match(m) else ""


def check_machine(db, dev, machine):
    machine = clean_machine(machine)
    if not machine:
        return True
    have = dev["machine"] if "machine" in dev.keys() else ""
    if not have:
        with db:
            db.execute("UPDATE cloud_devices SET machine=? WHERE id=? AND (machine IS NULL OR machine='')",
                       (machine, dev["id"]))
        row = db.execute("SELECT machine FROM cloud_devices WHERE id=?", (dev["id"],)).fetchone()
        return not row or row[0] == machine
    return same(have, machine)


def _identity_of(db, machine, skip_id=""):
    machine = clean_machine(machine)
    if not machine:
        return None
    return db.execute("SELECT * FROM cloud_devices WHERE machine=? AND status='approved' AND id!=? ORDER BY created LIMIT 1",
                      (machine, skip_id)).fetchone()


def came_back(db, name, machine):
    machine = clean_machine(machine)
    return bool(machine) and bool(db.execute(
        "SELECT 1 FROM cloud_devices WHERE name=? AND machine=? AND status='revoked' AND token_sent=1",
        (name, machine)).fetchone())


def _drop_revoked(db, name, machine, skip_id=""):
    machine = clean_machine(machine)
    if machine:
        db.execute("DELETE FROM cloud_devices WHERE name=? AND machine=? AND status='revoked' AND token_sent=1 AND id!=?",
                   (name, machine, skip_id))


def identity_of(db, machine, skip_id=""):
    return _identity_of(db, machine, skip_id)


def same_machine_as(db, dev):
    m = dev["machine"] if "machine" in dev.keys() else ""
    if not m:
        return []
    return [r[0] for r in db.execute("SELECT name FROM cloud_devices WHERE machine=? AND id!=? AND status='approved' "
                                     "ORDER BY created", (m, dev["id"]))]


def get_meta(db, k):
    r = db.execute("SELECT v FROM meta WHERE k=?", (k,)).fetchone()
    return r[0] if r else None


def set_meta(db, k, v):
    with db:
        db.execute("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", (k, v))


def clean_text(s, n):
    s = "".join(c for c in str(s or "") if c.isprintable())
    return s.strip()[:n]


def valid_name(name):
    return isinstance(name, str) and bool(NAME_RE.match(name))


def name_taken(db, name, reserved=()):
    if name in reserved:
        return True
    return bool(db.execute("SELECT 1 FROM cloud_devices WHERE name=? AND status IN ('pending','approved')",
                           (name,)).fetchone())


def pick_name(db, asked, reserved=()):
    if not name_taken(db, asked, reserved):
        return asked
    for i in range(2, 1000):
        cand = "%s-%d" % (asked[:31 - len(str(i)) - 1], i)
        if not name_taken(db, cand, reserved):
            return cand
    raise ValueError("no free device name")


DIGITS_KEY = "confirm_secret"


def confirm_digits(db, did, poll_hash):
    if not poll_hash:
        return ""
    key = get_meta(db, DIGITS_KEY)
    if not key:
        key = secrets.token_hex(32)
        with db:
            db.execute("INSERT OR IGNORE INTO meta (k, v) VALUES (?,?)", (DIGITS_KEY, key))
        key = get_meta(db, DIGITS_KEY)
    mac = hmac.new(key.encode(), ("%s:%s" % (did, poll_hash)).encode(), hashlib.sha256).digest()
    return "%06d" % (int.from_bytes(mac[:8], "big") % 1000000)


def _new_id():
    return "d" + secrets.token_hex(8)


def _prune(db, now):
    with db:
        db.execute("DELETE FROM cloud_devices WHERE status='pending' AND created < ?", (now - PENDING_MAX_AGE,))
        db.execute("DELETE FROM join_codes WHERE expires < ?", (now - 86400,))


def request_join(db, name, os_="", host="", reserved=(), now=None, machine=""):
    now = int(time.time() if now is None else now)
    _prune(db, now)
    secret = new_token()
    ign = db.execute("SELECT id, name FROM cloud_devices WHERE status='ignored' AND asked_name=? AND host=? "
                     "ORDER BY created DESC LIMIT 1", (name, host)).fetchone()
    if ign:
        with db:
            db.execute("UPDATE cloud_devices SET poll_hash=?, os=? WHERE id=?", (hash_secret(secret), os_, ign["id"]))
        return {"pending_id": ign["id"], "poll_secret": secret, "status": "pending", "device": ign["name"],
                "digits": confirm_digits(db, ign["id"], hash_secret(secret))}
    if db.execute("SELECT COUNT(*) FROM cloud_devices WHERE status='pending'").fetchone()[0] >= MAX_PENDING:
        raise OverflowError("too many devices are waiting; approve or ignore some first")
    final = pick_name(db, name, reserved)
    did = _new_id()
    with db:
        db.execute("INSERT INTO cloud_devices (id, name, asked_name, os, host, status, poll_hash, via, created, machine) "
                   "VALUES (?,?,?,?,?,'pending',?,'request',?,?)",
                   (did, final, name, os_, host, hash_secret(secret), now, clean_machine(machine)))
    return {"pending_id": did, "poll_secret": secret, "status": "pending", "device": final,
            "digits": confirm_digits(db, did, hash_secret(secret))}


def make_code(db, name, reserved=(), now=None, by=""):
    now = int(time.time() if now is None else now)
    if name_taken(db, name, reserved):
        raise ValueError('the name "%s" is already used by a device (approve, ignore or revoke it first)' % name)
    code = new_code()
    with db:
        db.execute("INSERT INTO join_codes (code_hash, device_name, created, expires, made_by) VALUES (?,?,?,?,?)",
                   (hash_secret(normalize_code(code)), name, now, now + CODE_TTL, by))
    return {"code": code, "device": name, "expires": now + CODE_TTL}


def has_device(db):
    return bool(db.execute("SELECT 1 FROM cloud_devices WHERE status='approved' LIMIT 1").fetchone())


FIRST_NAME = "computer"


def make_first_code(db, now=None):
    now = int(time.time() if now is None else now)
    if has_device(db):
        raise ValueError("the brain already has a device; join from one of its computers instead")
    code = new_code()
    with db:
        db.execute("DELETE FROM join_codes WHERE kind='first'")
        db.execute("INSERT INTO join_codes (code_hash, device_name, created, expires, kind) VALUES (?,'',?,?,'first')",
                   (hash_secret(normalize_code(code)), now, now + CODE_TTL))
    return {"code": code, "expires": now + CODE_TTL}


def register_first_hash(db, h, now=None):
    now = int(time.time() if now is None else now)
    h = str(h or "")
    if not HASH_RE.match(h):
        raise ValueError("the first-device hash must be a SHA-256 (64 lower-case hex characters)")
    if has_device(db):
        raise ValueError("the brain already has a device; join from one of its computers instead")
    with db:
        db.execute("DELETE FROM join_codes WHERE kind='first'")
        db.execute("INSERT INTO join_codes (code_hash, device_name, created, expires, kind) VALUES (?,'',?,?,'first')",
                   (h, now, now + FIRST_HASH_TTL))
    return {"expires": now + FIRST_HASH_TTL}


def _asked_name(name):
    name = name.strip().lower() if isinstance(name, str) else ""
    return name if valid_name(name) else FIRST_NAME


def _add_first(db, via, name, os_, host, reserved, now, machine, use_code=None, prepare=None, finish=None):
    asked = _asked_name(name)
    token, did = new_token(), _new_id()
    with db:
        if prepare is not None:
            prepare()
        if has_device(db):
            return None
        if use_code is not None:
            cur = db.execute("UPDATE join_codes SET used=1 WHERE code_hash=? AND used=0", (use_code,))
            if cur.rowcount != 1:
                return None
        final = pick_name(db, asked, reserved)
        db.execute("INSERT INTO cloud_devices (id, name, asked_name, os, host, status, token_hash, token_sent, via, "
                   "created, decided, machine) VALUES (?,?,?,?,?,'approved',?,1,?,?,?,?)",
                   (did, final, asked, os_, host, hash_secret(token), via, now, now, clean_machine(machine)))
        if finish is not None:
            finish(did, final)
    return {"id": did, "device": final, "token": token, "status": "approved", "first": True}


def join_with_code(db, code, os_="", host="", reserved=(), now=None, machine="", guarded=(), name=""):
    now = int(time.time() if now is None else now)
    h = hash_secret(normalize_code(code))
    row = None
    for r in db.execute("SELECT * FROM join_codes WHERE used=0 AND expires > ?", (now,)).fetchall():
        if same(h, r["code_hash"]):
            row = r
    if not row:
        return None
    if row["kind"] == "first":
        return _add_first(db, "first", name, os_, host, reserved, now, machine, use_code=row["code_hash"])
    name = row["device_name"]
    token, did = new_token(), _new_id()
    if not row["made_by"] or not db.execute("SELECT 1 FROM cloud_devices WHERE id=? AND status='approved'",
                                            (row["made_by"],)).fetchone():
        raise PermissionError("the device that made this code was revoked or removed; ask another computer for a new one")
    if _identity_of(db, machine):
        raise PermissionError("this computer already has a device; a code made by a device cannot join it again")
    back = came_back(db, name, machine)
    reserved = set(reserved) | (set(guarded) - ({name} if back else set()))
    if name_taken(db, name, reserved):
        name = pick_name(db, name, reserved)
    with db:
        cur = db.execute("UPDATE join_codes SET used=1 WHERE code_hash=? AND used=0", (row["code_hash"],))
        if cur.rowcount != 1:
            return None
        if back and name == row["device_name"]:
            _drop_revoked(db, name, machine)
        db.execute("INSERT INTO cloud_devices (id, name, asked_name, os, host, status, token_hash, token_sent, via, "
                   "created, decided, machine) VALUES (?,?,?,?,?,'approved',?,1,'code',?,?,?)",
                   (did, name, row["device_name"], os_, host, hash_secret(token), now, now, clean_machine(machine)))
    return {"id": did, "device": name, "token": token, "status": "approved"}


RECOVERY_BY = "recovery_by"
RECOVERY_WINDOW = 3600


def has_recovery(db):
    return bool(get_meta(db, RECOVERY_META))


def recovery_info(db):
    h = get_meta(db, RECOVERY_META) or ""
    return {"set": bool(h), "hash": h, "by": (get_meta(db, RECOVERY_BY) or "") if h else ""}


def may_set_recovery(dev, now=None):
    now = int(time.time() if now is None else now)
    return dev["via"] in ("first", "recovery") and now - int(dev["created"] or 0) <= RECOVERY_WINDOW


def set_recovery_hash(db, h, by="", replace=False):
    h = str(h or "")
    if not HASH_RE.match(h):
        raise ValueError("hash must be a SHA-256 (64 lower-case hex characters)")
    with db:
        verb = "INSERT OR REPLACE" if replace else "INSERT OR IGNORE"
        cur = db.execute(verb + " INTO meta (k, v) VALUES (?, ?)", (RECOVERY_META, h))
        if cur.rowcount == 1:
            db.execute("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)", (RECOVERY_BY, clean_text(by, 40)))
            db.execute("DELETE FROM meta WHERE k=?", (RECOVERY_PENDING,))
    return cur.rowcount == 1


def clear_recovery(db):
    with db:
        db.execute("DELETE FROM meta WHERE k IN (?, ?, ?)", (RECOVERY_META, RECOVERY_BY, RECOVERY_PENDING))


RECOVERY_PENDING = "recovery_pending"


def join_with_recovery(db, key, os_="", host="", reserved=(), now=None, machine="", name=""):
    now = int(time.time() if now is None else now)
    have = get_meta(db, RECOVERY_META)
    if not have or not same(hash_secret(normalize_code(key)), have):
        return None
    old = []

    def revoke_all():
        old.extend(r[0] for r in db.execute("SELECT id FROM cloud_devices WHERE status IN ('pending','approved','ignored')"))
        db.execute("UPDATE cloud_devices SET status='revoked', token_hash=NULL, poll_hash=NULL, decided=?, "
                   "decided_by='recovery key' WHERE status IN ('pending','approved','ignored')", (now,))
        db.execute("DELETE FROM join_codes WHERE used=0")

    def mark(did, final):
        db.execute("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
                   (RECOVERY_PENDING, did))
        _drop_revoked(db, final, machine, skip_id=did)

    r = _add_first(db, "recovery", name, os_, host, reserved, now, machine, prepare=revoke_all, finish=mark)
    if r:
        r.update(revoked=len(old), revoked_ids=old)
    return r


def recovery_used(db, dev):
    if dev["via"] != "recovery" or get_meta(db, RECOVERY_PENDING) != dev["id"]:
        return False
    with db:
        db.execute("DELETE FROM meta WHERE k IN (?, ?, ?)", (RECOVERY_META, RECOVERY_BY, RECOVERY_PENDING))
    return True


def poll(db, did, secret, now=None):
    if not ID_RE.match(str(did or "")) or not secret:
        return None
    row = db.execute("SELECT * FROM cloud_devices WHERE id=?", (did,)).fetchone()
    if not row or not same(hash_secret(secret), row["poll_hash"]):
        return None
    out = {"status": row["status"], "device": row["name"]}
    if row["status"] in ("pending", "ignored"):
        out["digits"] = confirm_digits(db, did, row["poll_hash"])
    if row["status"] == "approved" and not row["token_sent"]:
        token = new_token()
        mine = _identity_of(db, row["machine"], skip_id=did)
        if mine:
            with db:
                cur = db.execute("DELETE FROM cloud_devices WHERE id=? AND token_sent=0", (did,))
                if cur.rowcount == 1:
                    db.execute("UPDATE cloud_devices SET token_hash=?, token_sent=1, decided=? WHERE id=?",
                               (hash_secret(token), int(time.time() if now is None else now), mine["id"]))
            if cur.rowcount == 1:
                return {"status": "approved", "device": mine["name"], "token": token, "same_computer": True}
            return out
        with db:
            cur = db.execute("UPDATE cloud_devices SET token_hash=?, token_sent=1 WHERE id=? AND token_sent=0",
                             (hash_secret(token), did))
        if cur.rowcount == 1:
            out["token"] = token
    return out


def withdraw(db, did, secret):
    if not ID_RE.match(str(did or "")) or not secret:
        return None
    row = db.execute("SELECT * FROM cloud_devices WHERE id=?", (did,)).fetchone()
    if not row or not same(hash_secret(secret), row["poll_hash"]):
        return None
    with db:
        cur = db.execute("DELETE FROM cloud_devices WHERE id=? AND (status='pending' OR "
                         "(status='approved' AND token_sent=0))", (did,))
    return {"withdrawn": cur.rowcount == 1, "status": row["status"], "device": row["name"]}


def decide(db, did, action, reserved=(), now=None, by="", digits=None):
    now = int(time.time() if now is None else now)
    row = db.execute("SELECT * FROM cloud_devices WHERE id=?", (str(did),)).fetchone()
    if not row:
        raise LookupError("no device with this id")
    st = row["status"]
    allowed = {"approve": ("pending", "ignored", "approved"), "ignore": ("pending", "ignored"),
               "unignore": ("ignored", "pending"), "revoke": ("pending", "approved", "ignored", "revoked")}
    if action not in allowed:
        raise LookupError("unknown action")
    if st not in allowed[action]:
        raise ValueError("cannot %s a device that is %s" % (action, st))
    if action == "approve" and st != "approved":
        shown = re.sub(r"\s", "", str(digits or ""))
        if not shown:
            raise ValueError("this Approve has no confirmation digits: update Thoth on the computer that approves "
                             "(it then shows the digits to compare), then choose Approve again")
        if not same(shown, confirm_digits(db, did, row["poll_hash"])):
            raise ValueError("the digits do not match this join request (it may have asked again): "
                             "compare the digits it shows now")
    with db:
        if action == "approve" and st != "approved":
            if st == "ignored" and name_taken(db, row["name"], reserved):
                db.execute("UPDATE cloud_devices SET name=? WHERE id=?", (pick_name(db, row["name"], reserved), did))
            db.execute("UPDATE cloud_devices SET status='approved', decided=? WHERE id=?", (now, did))
            now_name = db.execute("SELECT name FROM cloud_devices WHERE id=?", (did,)).fetchone()[0]
            _drop_revoked(db, now_name, row["machine"], skip_id=did)
        elif action == "ignore":
            db.execute("UPDATE cloud_devices SET status='ignored', decided=? WHERE id=?", (now, did))
        elif action == "unignore" and st == "ignored":
            if name_taken(db, row["name"], reserved):
                db.execute("UPDATE cloud_devices SET name=? WHERE id=?", (pick_name(db, row["name"], reserved), did))
            db.execute("UPDATE cloud_devices SET status='pending', decided=? WHERE id=?", (now, did))
        elif action == "revoke":
            db.execute("UPDATE cloud_devices SET status='revoked', token_hash=NULL, poll_hash=NULL, decided=? "
                       "WHERE id=?", (now, did))
        after = db.execute("SELECT status FROM cloud_devices WHERE id=?", (did,)).fetchone()["status"]
        if after != st:
            db.execute("UPDATE cloud_devices SET decided_by=? WHERE id=?", (clean_text(by, 40), did))
    return public(db.execute("SELECT * FROM cloud_devices WHERE id=?", (did,)).fetchone(), db)


def remove(db, name):
    with db:
        return db.execute("DELETE FROM cloud_devices WHERE name=?", (str(name),)).rowcount


def device_by_token(db, token):
    if not token:
        return None
    h = hash_secret(token)
    row = db.execute("SELECT * FROM cloud_devices WHERE token_hash=? AND status='approved'", (h,)).fetchone()
    return row if row and same(h, row["token_hash"]) else None


def touch(db, did, **kw):
    cols = [k for k in kw if k in ("last_seen", "sessions", "last_error", "os")]
    if cols:
        with db:
            db.execute("UPDATE cloud_devices SET " + ",".join(c + "=?" for c in cols) + " WHERE id=?",
                       [kw[c] for c in cols] + [did])


PUBLIC_COLS = ("id", "name", "os", "host", "status", "via", "created", "decided", "last_seen", "sessions", "last_error")


def public(row, db=None):
    d = {k: row[k] for k in PUBLIC_COLS}
    d["digits"] = (confirm_digits(db, row["id"], row["poll_hash"])
                   if db is not None and row["status"] in ("pending", "ignored") else "")
    d["decided_by"] = (row["decided_by"] if "decided_by" in row.keys() else "") or ""
    d["transport"] = "cloud"
    d["waiting_for_token"] = bool(row["status"] == "approved" and not row["token_sent"])
    return d


def list_devices(db):
    return [public(r, db) for r in db.execute("SELECT * FROM cloud_devices ORDER BY created").fetchall()]
