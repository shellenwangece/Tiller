#!/usr/bin/env bash
# Claude Code Stop hook for `tiller stop-gate` (REQ-414). Stdin: the Stop hook JSON. Not installed anywhere: see docs/stop-gate.md.
#
#   allow=true            prints nothing, exit 0 (the turn ends)
#   allow=false           prints {"decision":"block","reason":"..."} (the session carries on with the reasons)
#   3 blocks in a row with identical reasons, then the next stop: lets the turn end and shows the reasons to the user
#   any failure (command missing, too slow, bad output, no node): lets the turn end. It never traps a session, and it is
#   never silent: the reason goes to stderr, to the user (systemMessage) and to $TILLER_STOP_GATE_STATE/gate.log
#
# TILLER_STOP_GATE_CMD      command that prints the verdict (default: this checkout's `stop-gate`, with plain node)
# TILLER_STOP_GATE_STATE    directory for the per-session block counter and gate.log (default: ${XDG_STATE_HOME:-~/.local/state}/tiller/stop-gate)
# TILLER_STOP_GATE_TIMEOUT  seconds the command gets (default 10)
set -u -o pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CMD="${TILLER_STOP_GATE_CMD:-node --disable-warning=ExperimentalWarning '$HERE/../packages/factory/src/cli.ts' stop-gate}"
STATE_DIR="${TILLER_STOP_GATE_STATE:-${XDG_STATE_HOME:-$HOME/.local/state}/tiller/stop-gate}"
LIMIT="${TILLER_STOP_GATE_TIMEOUT:-10}"
MAX_BLOCKS=3
LOG="$STATE_DIR/gate.log"

# one line to stderr and to the log; the log keeps its newest lines
trace() {
  local line
  line="$(date -u +%Y-%m-%dT%H:%M:%SZ) $(printf '%s' "$1" | tr '\n' ' ' | cut -c1-500)"
  printf 'stop-gate: %s\n' "$line" >&2
  mkdir -p "$STATE_DIR" 2>/dev/null || return 0
  { printf '%s\n' "$line" >> "$LOG"; } 2>/dev/null || return 0
  if [ "$(wc -c < "$LOG")" -gt 262144 ]; then tail -n 500 "$LOG" > "$LOG.$$" && mv "$LOG.$$" "$LOG"; fi
}

if ! command -v node >/dev/null 2>&1; then
  trace "no answer, the turn ends unchecked: node is not on PATH"
  printf '{"systemMessage":"stop-gate gave no answer, the turn ended unchecked: node is not on PATH"}\n'
  exit 0
fi

json_str() { printf '%s' "$1" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify(s)))'; }

# fail open, visibly
unchecked() {
  trace "no answer, the turn ends unchecked: $1"
  printf '{"systemMessage":%s}\n' "$(json_str "stop-gate gave no answer, the turn ended unchecked: $1")"
  exit 0
}

input="$(cat)"
session="$(printf '%s' "$input" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);process.stdout.write(String(j.session_id||"default").replace(/[^A-Za-z0-9_.-]/g,"_"))}catch{process.stdout.write("default")}})')"
state="$STATE_DIR/$session"

err="$(mktemp)" || unchecked "no temporary file"
trap 'rm -f "$err"' EXIT
verdict="$(timeout -k 1 "$LIMIT" bash -c "$CMD" 2>"$err" | tail -n 1)"
code=$?
case "$code" in
  0) ;;
  124 | 137) unchecked "the command took longer than ${LIMIT} s" ;;
  *) unchecked "the command failed (exit $code) $(tail -n 1 "$err")" ;;
esac

# prints "allow", "block<TAB>reason text" or "bad<TAB>why"
parsed="$(printf '%s' "$verdict" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const out=x=>process.stdout.write(x);let j;try{j=JSON.parse(s)}catch{return out("bad\tthe output is not JSON")}if(j&&j.error)return out("bad\t"+j.error);if(j&&j.allow===true)return out("allow");if(!j||j.allow!==false||!Array.isArray(j.reasons)||j.reasons.length===0)return out("bad\tthe verdict has no allow or no reasons");out("block\t"+j.reasons.map(r=>`${r.code} ${r.ref}: ${r.action}`).join("; "))})')"

case "${parsed%%$'\t'*}" in
  block) ;;
  allow)
    [ -s "$err" ] && trace "$(tail -n 1 "$err")"
    rm -f "$state"
    exit 0
    ;;
  *) unchecked "${parsed#*$'\t'}" ;;
esac
[ -s "$err" ] && trace "$(tail -n 1 "$err")"
reason="${parsed#*$'\t'}"
hash="$(printf '%s' "$reason" | cksum | cut -d' ' -f1)"

count=0
if [ -f "$state" ]; then
  read -r old_hash old_count < "$state" || true
  if [ "${old_hash:-}" = "$hash" ]; then count="${old_count:-0}"; fi
fi

if [ "$count" -ge "$MAX_BLOCKS" ]; then
  rm -f "$state"
  printf '{"systemMessage":%s}\n' "$(json_str "stop-gate let the turn end after $MAX_BLOCKS identical blocks. Left undone: $reason")"
  exit 0
fi

mkdir -p "$STATE_DIR" 2>/dev/null && printf '%s %s\n' "$hash" "$((count + 1))" > "$state"
printf '{"decision":"block","reason":%s}\n' "$(json_str "Machine-doable work is left (stop-gate): $reason")"
exit 0
