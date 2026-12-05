import base64
import hashlib
import re

MAX_KEYS = 16
KEY_TTL = 7 * 86400
MAX_BLOB = 4096
KEY_RE = re.compile(r"^[A-Za-z0-9_-]{43}$")
KEY_ID_RE = re.compile(r"^[0-9a-f]{16}$")
BLOB_RE = re.compile(r"^[A-Za-z0-9_-]{1,%d}$" % MAX_BLOB)

SCHEMA = """
CREATE TABLE IF NOT EXISTS peer_keys (id TEXT PRIMARY KEY, key TEXT NOT NULL, created INTEGER, device_id TEXT);
CREATE TABLE IF NOT EXISTS peer_links (
  device_id TEXT NOT NULL, key_id TEXT NOT NULL, blob TEXT NOT NULL, updated INTEGER,
  PRIMARY KEY (device_id, key_id)
);
"""


def init(db):
    db.executescript(SCHEMA)
    if "device_id" not in [r[1] for r in db.execute("PRAGMA table_info(peer_keys)")]:
        with db:
            db.execute("DROP TABLE peer_keys")
            db.execute("DELETE FROM peer_links")
        db.executescript(SCHEMA)
    if "owner_posted" in [r[1] for r in db.execute("PRAGMA table_info(peer_keys)")]:
        with db:
            for r in db.execute("SELECT id FROM peer_keys WHERE device_id IS NULL OR owner_posted=1").fetchall():
                _drop_key(db, r["id"])
            if not db.in_transaction:
                db.execute("BEGIN")
            db.execute("ALTER TABLE peer_keys RENAME TO peer_keys_old")
            db.execute("CREATE TABLE peer_keys (id TEXT PRIMARY KEY, key TEXT NOT NULL, created INTEGER, device_id TEXT)")
            db.execute("INSERT INTO peer_keys (id, key, created, device_id) SELECT id, key, created, device_id FROM peer_keys_old")
            db.execute("DROP TABLE peer_keys_old")


class KeyTaken(Exception):
    pass


def key_id(key):
    raw = base64.urlsafe_b64decode(key + "=")
    return hashlib.sha256(raw).hexdigest()[:16]


def _drop_key(db, kid):
    db.execute("DELETE FROM peer_keys WHERE id=?", (kid,))
    db.execute("DELETE FROM peer_links WHERE key_id=?", (kid,))


def add_key(db, key, now, device_id):
    key = str(key or "")
    if not KEY_RE.match(key):
        raise ValueError("key must be 32 bytes, base64url")
    kid = key_id(key)
    row = db.execute("SELECT device_id FROM peer_keys WHERE id=?", (kid,)).fetchone()
    if row and row["device_id"] != device_id:
        raise KeyTaken("this key belongs to another device")
    with db:
        db.execute("INSERT INTO peer_keys(id, key, created, device_id) VALUES(?,?,?,?) "
                   "ON CONFLICT(id) DO UPDATE SET created=excluded.created",
                   (kid, key, int(now), device_id))
        for r in db.execute("SELECT id FROM peer_keys WHERE device_id=? AND id!=?", (device_id, kid)).fetchall():
            _drop_key(db, r["id"])
        old = [r["id"] for r in db.execute("SELECT id FROM peer_keys ORDER BY created DESC, id LIMIT -1 OFFSET ?",
                                           (MAX_KEYS,))]
        old += [r["id"] for r in db.execute("SELECT id FROM peer_keys WHERE created < ?", (int(now) - KEY_TTL,))]
        for o in old:
            _drop_key(db, o)
    return kid


def keys(db):
    q = ("SELECT k.id AS id, k.key AS key, d.name AS device FROM peer_keys k "
         "LEFT JOIN cloud_devices d ON d.id = k.device_id AND d.status='approved' "
         "ORDER BY k.created DESC, k.id")
    return [{"id": r["id"], "key": r["key"], "device": r["device"]} for r in db.execute(q)]


def key_device(db, kid):
    r = db.execute("SELECT device_id FROM peer_keys WHERE id=?", (str(kid or ""),)).fetchone()
    return r["device_id"] if r else None


def set_links(db, device_id, sealed, now):
    if not isinstance(sealed, dict) or len(sealed) > MAX_KEYS:
        raise ValueError("sealed must be an object with at most %d entries" % MAX_KEYS)
    known = {r["id"] for r in db.execute("SELECT id FROM peer_keys")}
    rows = []
    for kid, blob in sealed.items():
        if not KEY_ID_RE.match(str(kid)) or not isinstance(blob, str) or not BLOB_RE.match(blob):
            raise ValueError("bad sealed entry")
        if kid in known:
            rows.append((device_id, kid, blob, int(now)))
    with db:
        db.execute("DELETE FROM peer_links WHERE device_id=?", (device_id,))
        db.executemany("INSERT INTO peer_links(device_id, key_id, blob, updated) VALUES(?,?,?,?)", rows)
    return len(rows)


def links(db, kid, reader):
    if not KEY_ID_RE.match(str(kid or "")):
        raise ValueError("key must be a key id")
    q = ("SELECT d.name AS device, l.blob AS blob, l.updated AS updated FROM peer_links l "
         "JOIN cloud_devices d ON d.id = l.device_id WHERE l.key_id=? AND d.status='approved' AND d.id!=? "
         "ORDER BY d.name")
    return [dict(r) for r in db.execute(q, (kid, reader))]


def forget_device(db, device_id):
    with db:
        db.execute("DELETE FROM peer_links WHERE device_id=?", (device_id,))
        for r in db.execute("SELECT id FROM peer_keys WHERE device_id=?", (device_id,)).fetchall():
            _drop_key(db, r["id"])
