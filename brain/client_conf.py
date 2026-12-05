import json
import os
import urllib.parse

LOCAL = "http://127.0.0.1:7879"


def panel_home(env=os.environ):
    return env.get("CC_PANEL_HOME") or os.path.join(os.path.expanduser("~"), ".config", "cc-panel")


def read_json(path):
    try:
        with open(path) as f:
            j = json.load(f)
        return j if isinstance(j, dict) else None
    except (OSError, ValueError):
        return None


def device_conf(env=os.environ):
    ok = lambda c: bool(c and c.get("token") and c.get("mode") == "cloud")  # noqa: E731
    agent = read_json(env.get("CC_DEVICE_AGENT_FILE")
                       or os.path.join(os.path.expanduser("~"), ".cc-brain", "device.json"))
    own = read_json(os.path.join(panel_home(env), "cloud-device.json"))
    if ok(agent) and (not ok(own) or own.get("hub") == agent.get("hub")):
        return agent
    return own if ok(own) else None


def secure_hub(url):
    try:
        u = urllib.parse.urlsplit(url)
        return u.scheme == "https" and bool(u.hostname) or (
            u.scheme == "http" and u.hostname in ("127.0.0.1", "localhost", "::1"))
    except ValueError:
        return False


def brain_location(env=os.environ):
    if env.get("CC_BRAIN_URL"):
        return env["CC_BRAIN_URL"].rstrip("/"), None
    c = device_conf(env)
    hub = str((c or {}).get("hub") or "")
    if secure_hub(hub):
        return hub.rstrip("/"), str(c["token"])
    return LOCAL, None
