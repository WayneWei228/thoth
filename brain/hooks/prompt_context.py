#!/usr/bin/env python3
import json
import os
import sys
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from client_conf import brain_location  # noqa: E402



def main():
    brain, token = brain_location()
    try:
        data = json.loads(sys.stdin.read() or "{}")
        body = json.dumps({"prompt": data.get("prompt", ""), "cwd": data.get("cwd", ""),
                           "session_id": data.get("session_id", ""), "mode": "keywords"}).encode()
        req = urllib.request.Request(brain + "/api/enrich", data=body, method="POST",
                                     headers={"Content-Type": "application/json",
                                              **({"Authorization": "Bearer " + token} if token else {})})
        ctx = json.loads(urllib.request.urlopen(req, timeout=15).read()).get("context", "")
    except Exception:
        return
    if ctx.strip():
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "UserPromptSubmit",
                                                 "additionalContext": ctx[:9000]}}, ensure_ascii=False))


if __name__ == "__main__":
    main()
