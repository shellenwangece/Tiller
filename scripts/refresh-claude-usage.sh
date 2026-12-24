#!/usr/bin/env bash
# usage: refresh-claude-usage.sh [FILE]   (default: claude-usage.json beside this script)
# Asks Claude Code how much of the plan is used (`claude -p "/usage"`: a local command, no model call, no tokens) and
# writes it to FILE in one step:
#   {"h5":8,"h5_resets_at":ISO,"week":60,"week_resets_at":ISO,"models":[{"name":"Fable","week":3,"week_resets_at":ISO}],"at":MS}
# Percent USED. A window the plan does not have, and a reset time that was not printed, are left out: readers must not
# expect `h5`. An answer without the week changes nothing and exits 1.
# Tiller's daemon and the policy hook both start this for the same FILE: the lock lets one of them run, and a reading
# younger than 4 minutes is not asked for again. The lock ends with its process, so nothing is left to clean up.
f="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/claude-usage.json}"
d="$(dirname "$f")"
exec 9>>"$d/.refresh.lock" || exit 1
flock -n 9 || exit 0
now=$(date +%s)
[ -e "$f" ] && [ $((now - $(stat -c %Y "$f"))) -lt 240 ] && exit 0
cd "$d" || exit 1
export PATH="$PATH:$HOME/.local/bin"
# no settings, no MCP servers, no session file: the answer needs none of them, and starting them took over a minute on a busy machine
o=$(AGENT_POLICY_PROBE=1 LC_ALL=C.UTF-8 timeout --foreground -k 5 150 claude -p "/usage" --strict-mcp-config --setting-sources "" --no-session-persistence < /dev/null 2>/dev/null)

# "... resets Dec 26, 10pm (America/New_York)" or "... resets 3:59pm (America/New_York)" -> ISO time, or nothing
resets() {
  local re='resets ([A-Za-z0-9:, ]+) \(([A-Za-z0-9_/+-]+)\)' when tz t
  [[ $1 =~ $re ]] || return
  when="${BASH_REMATCH[1]//,/}" tz="${BASH_REMATCH[2]}"
  [ -e "/usr/share/zoneinfo/$tz" ] || return
  t=$(TZ="$tz" date -d "$when" +%s 2>/dev/null) || return
  if [ "$t" -lt $((now - 86400)) ]; then t=$(TZ="$tz" date -d "$when next year" +%s) # printed without a year, across New Year
  elif [ "$t" -lt "$now" ] && [[ $when != *' '* ]]; then t=$(TZ="$tz" date -d "$when tomorrow" +%s); fi # a bare time already past
  date -u -d "@$t" +%Y-%m-%dT%H:%M:%S.000Z
}

h5='' week='' models=''
line='^Current (session|week \(([A-Za-z0-9 ._-]+)\)): ([0-9]+(\.[0-9]+)?)% used'
while IFS= read -r l; do
  [[ $l =~ $line ]] || continue
  what="${BASH_REMATCH[1]}" name="${BASH_REMATCH[2]}" used="${BASH_REMATCH[3]}"
  r=$(resets "$l")
  if [ "$what" = session ]; then h5="\"h5\":$used,${r:+\"h5_resets_at\":\"$r\",}"
  elif [ "$name" = 'all models' ]; then week="\"week\":$used,${r:+\"week_resets_at\":\"$r\",}"
  else models="$models${models:+,}{\"name\":\"$name\",\"week\":$used${r:+,\"week_resets_at\":\"$r\"}}"; fi
done <<< "$o"
[ -n "$week" ] || { echo 'claude /usage gave no weekly number' >&2; exit 1; }
printf '{%s%s"models":[%s],"at":%s}\n' "$h5" "$week" "$models" "$(date +%s%3N)" > "$f.tmp" && mv "$f.tmp" "$f"
