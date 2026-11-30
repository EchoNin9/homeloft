#!/bin/sh
# Set sensor.docker_<name> in Home Assistant for every container, every INTERVAL seconds, and
# sensor.container_<name>_cpu / _memory every STATS_INTERVAL seconds.
# Shape: docs/contract.md "NAS container sensors". Runs in the `monitor` service (docker:cli, busybox).
# Only compose containers (any project): one-off `docker run` containers would raise false "Service down" chips.
# ponytail: states set through HA's REST API vanish on HA restart until the next push, and a removed
# container keeps its last state (restart HA to clear it, docs/synology.md §9). Use a custom HA integration if that ever matters.
# Deliberately not sent: env vars, mounts, host paths, IP addresses, logs.
set -u
# $p and $b belong to the Go template, not the shell.
# shellcheck disable=SC2016
FMT='{{slice .Name 1}} {"state":{{json .State.Status}},"attributes":{"friendly_name":{{json (slice .Name 1)}},"image":{{json .Config.Image}},"started_at":{{json .State.StartedAt}},"health":{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},"service":{{json (index .Config.Labels "com.docker.compose.service")}},"restart_count":{{.RestartCount}},"exit_code":{{.State.ExitCode}},"oom_killed":{{.State.OOMKilled}},"host_network":{{eq .HostConfig.NetworkMode "host"}},"ports":"{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{.HostPort}}:{{$p}} {{end}}{{end}}","icon":"mdi:docker"}}'

ids() { docker ps -aq --filter label=com.docker.compose.project; }
slug() { echo "$1" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9\n' '_'; }
# Compose renames the old container to <12 hex>_<name> while recreating it; that's not a service.
temporary() { echo "$1" | grep -Eq '^[0-9a-f]{12}_'; }
push() {  # push <entity id> <json>
  wget -q -T 10 -O /dev/null --header "Authorization: Bearer $HA_TOKEN" --header "Content-Type: application/json" \
    --post-data "$2" "$HA_URL/api/states/$1" || echo "push failed: $1" >&2
}

push_states() {
  # shellcheck disable=SC2046
  docker inspect --format "$FMT" $(ids) | while read -r name body; do
    temporary "$name" && continue
    push "sensor.docker_$(slug "$name")" "$body"
  done
}

# stdin: "<name> <cpu%> <used> / <limit>" -> "<name> <cpu> <MiB>". A stopped container reports "--" or 0: send 0.
parse_stats() {
  awk '
    function mib(s,  n) {
      n = s + 0
      if (s ~ /GiB$/) return n * 1024
      if (s ~ /MiB$/) return n
      if (s ~ /KiB$/) return n / 1024
      if (s ~ /TiB$/) return n * 1048576
      return n / 1048576
    }
    NF >= 3 { printf "%s %.1f %.0f\n", $1, $2 + 0, mib($3) }'
}

metric() {  # metric <container> <cpu|memory> <label> <unit> <value>
  push "sensor.container_$(slug "$1")_$2" \
    "{\"state\":\"$5\",\"attributes\":{\"friendly_name\":\"$1 $3\",\"unit_of_measurement\":\"$4\",\"icon\":\"mdi:docker\"}}"
}

push_stats() {
  # shellcheck disable=SC2046
  docker stats --all --no-stream --no-trunc --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' $(ids) | parse_stats |
    while read -r name cpu mem; do
      temporary "$name" && continue
      metric "$name" cpu CPU % "$cpu"
      metric "$name" memory Memory MiB "$mem"
    done
}

main() {
  next=0
  while :; do
    if [ -n "$(ids)" ]; then
      push_states
      now=$(date +%s)
      if [ "$now" -ge "$next" ]; then
        push_stats
        next=$((now + ${STATS_INTERVAL:-300}))
      fi
    fi
    sleep "${INTERVAL:-60}"
  done
}

[ "${MONITOR_TEST:-}" = 1 ] || main
