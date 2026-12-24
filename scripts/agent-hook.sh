#!/usr/bin/env bash
# Claude Code PreToolUse hook: no agent without a card. The task name of an Agent call must begin with a card of the factory,
# else the call is refused. Tiller reads the card from that same name. No model is asked. $1: `<home>/factories/<id>/agent-hook`.
exec python3 -I -c '
import json, os, re, sqlite3, sys
call = json.load(sys.stdin)
db = os.path.join(os.path.dirname(sys.argv[1]), "log.db")
if call.get("hook_event_name") != "PreToolUse" or call.get("tool_name") not in ("Agent", "Task") or not os.path.exists(db):
    sys.exit(0)
name = re.match(r"\s*([A-Z][A-Z0-9]*-\d+)\b", str(call.get("tool_input", {}).get("description", "")))
try:
    found = name and sqlite3.connect("file:%s?mode=ro" % db, uri=True, timeout=3).execute("SELECT 1 FROM event WHERE kind = ? AND card = ?", ("card", name[1])).fetchone()
except sqlite3.Error as e:
    print("Tiller cannot check the card: %s" % e, file=sys.stderr)
    sys.exit(2)
if not found:
    print("Refused: no agent without a card. Begin the description with the number of an existing card, e.g. \"REQ-12 fix the list\". No card for this work yet: make one first (tiller card new).", file=sys.stderr)
    sys.exit(2)
' "${1:-}"
