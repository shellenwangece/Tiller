#!/bin/sh
# A machine reports its own disk, memory, CPU and containers to a Tiller machine ping (a Healthchecks ping URL
# that the factory's `machines` source reads). Outbound HTTPS only, nothing listens. Without MACHINE_PING_URL it only prints.
# The body is what `parseReport` (packages/daemon/src/machines/commands.ts) reads. `containers` has one row per
# `docker ps -a` container: name, status (up|exited|restarting|paused|created|dead), health (healthy|unhealthy|starting|none)
# and group (the compose project, else "docker"). No docker, or no right to use it: the field is left out, never sent empty.
set -eu
export LC_ALL=C
disks=$(df -Pk / | awk 'NR==2 {printf "{\"mount\":\"/\",\"used_pct\":%.1f,\"free_gb\":%.1f}", 100*$3/($3+$4), $4/1048576}')
mem=$(awk '/^MemTotal:/ {t=$2} /^MemAvailable:/ {a=$2} END {printf "\"mem_used_pct\":%.1f,\"mem_avail_gb\":%.1f,\"mem_total_gb\":%.1f", 100*(1-a/t), a/1048576, t/1048576}' /proc/meminfo)
# CPU busy share over one second (iowait counts as idle)
cpu=$( { head -1 /proc/stat; sleep 1; head -1 /proc/stat; } | awk '{i=$5+$6; t=0; for(k=2;k<=NF;k++) t+=$k} NR==1 {i0=i; t0=t} NR==1 {w0=$6} NR==2 {printf "\"cpu_pct\":%.1f,\"iowait_pct\":%.1f", (t>t0) ? 100*(1-(i-i0)/(t-t0)) : 0, (t>t0) ? 100*($6-w0)/(t-t0) : 0}')
containers=
if command -v docker >/dev/null 2>&1; then
  # name <TAB> status text <TAB> compose project; the status text reads "Up 3 hours (healthy)", "Exited (1) 2 days ago", ...
  rows=$(docker ps -a --format '{{.Names}}	{{.Status}}	{{.Label "com.docker.compose.project"}}' 2>/dev/null </dev/null || true)
  if [ -n "$rows" ]; then
    containers=$(printf '%s\n' "$rows" | awk -F '\t' '
      function clean(s) { gsub(/[^A-Za-z0-9_.-]/, "", s); return s }
      NF >= 2 && clean($1) != "" {
        n = clean($1); st = tolower($2); g = clean($3); if (g == "") g = "docker"
        s = "created"
        if (st ~ /^up/) s = "up"; else if (st ~ /^exited/) s = "exited"; else if (st ~ /^restarting/) s = "restarting"
        else if (st ~ /^paused/) s = "paused"; else if (st ~ /^dead/) s = "dead"; else if (st ~ /^removal/) s = "dead"
        if (st ~ /paused/) s = "paused"
        h = "none"
        if (st ~ /\(unhealthy\)/) h = "unhealthy"; else if (st ~ /\(healthy\)/) h = "healthy"; else if (st ~ /health: starting/) h = "starting"
        printf "%s{\"group\":\"%s\",\"name\":\"%s\",\"status\":\"%s\",\"health\":\"%s\"}", (c++ ? "," : ""), g, n, s, h
      }')
  fi
fi
body="{\"disks\":[$disks],$mem${cpu:+,$cpu}${containers:+,\"containers\":[$containers]}}"
echo "$body"
if [ -n "${MACHINE_PING_URL:-}" ]; then
  # the URL goes through stdin so it is not visible in the process list
  printf 'url = "%s"\n' "$MACHINE_PING_URL" | curl -fsS -m 10 --retry 2 -o /dev/null -K - --data-raw "$body"
fi
