#!/bin/sh
# Tests monitor.sh with fake docker and wget. Run: sh nas/scripts/monitor_test.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
export MONITOR_TEST=1 HA_URL=http://ha HA_TOKEN=t
# shellcheck source=/dev/null
. "$here/monitor.sh"

fails=0
eq() { [ "$2" = "$3" ] || { printf 'FAIL %s\n got: %s\nwant: %s\n' "$1" "$2" "$3"; fails=$((fails + 1)); }; }

eq mib "$(echo 'a-1 0.19% 251.9MiB / 3.797GiB' | parse_stats)" 'a-1 0.2 252'
eq kib "$(echo 'a-1 0.00% 856KiB / 3.797GiB' | parse_stats)" 'a-1 0.0 1'
eq gib "$(echo 'a-1 215.04% 1.5GiB / 3.797GiB' | parse_stats)" 'a-1 215.0 1536'
eq stopped "$(echo 'a-1 -- -- / --' | parse_stats)" 'a-1 0.0 0'
eq zero "$(echo 'a-1 0.00% 0B / 0B' | parse_stats)" 'a-1 0.0 0'
eq blank "$(echo '' | parse_stats)" ''
eq slug "$(slug 'My-App.2')" 'my_app_2'

# shellcheck disable=SC2329
wget() { for a in "$@"; do last=$a; done; echo "$last"; }
# shellcheck disable=SC2329
docker() {
  case "$1" in
    ps) echo abc ;;
    stats) printf '%s\n' 'app-web-1 1.25% 10MiB / 1GiB' '0123456789ab_app-web-1 9% 9MiB / 1GiB' ;;
    inspect) printf '%s\n' 'app-web-1 {"state":"running"}' '0123456789ab_app-web-1 {"state":"exited"}' ;;
  esac
}
eq stats "$(push_stats)" 'http://ha/api/states/sensor.container_app_web_1_cpu
http://ha/api/states/sensor.container_app_web_1_memory'
eq states "$(push_states)" 'http://ha/api/states/sensor.docker_app_web_1'
# shellcheck disable=SC2329
wget() { return 1; }
eq 'failed push is reported, not fatal' "$(push sensor.x '{}' 2>&1)" 'push failed: sensor.x'

[ "$fails" = 0 ] && echo "monitor.sh: ok"
[ "$fails" = 0 ]
