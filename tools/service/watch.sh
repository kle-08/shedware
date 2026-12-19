#!/bin/bash
# One look at the running OS, started every minute by pai-os-watch.timer (tools/install-service.sh).
# systemd starts a process again when it DIES. This is for the other case: a process that is still there and
# no longer answers, or a web server that says (503) that it is older than the code it serves. A part that
# fails the look three times in a row is started again.
#
# The settings below are for the test (orchestrator/tests/service-watch-test.mjs); a real install sets none.
set -u
HOST="${HOST:-127.0.0.1}"
# The counters live in the user's own runtime folder. Never in /tmp: another user could put a file there first.
STATE="${PAI_WATCH_STATE:-${XDG_RUNTIME_DIR:-}/pai-os-watch}"
case "$STATE" in /pai-os-watch) echo "no runtime folder for this user (XDG_RUNTIME_DIR): not looking" >&2; exit 0 ;; esac
LIMIT="${PAI_WATCH_FAILS:-3}"
ORCH_URL="${PAI_WATCH_ORCH_URL:-http://$HOST:8790/health}"
WEB_URL="${PAI_WATCH_WEB_URL:-http://$HOST:8787/}"

# look <name> <url> <unit>
look() {
  local name="$1" url="$2" unit="$3" count="$STATE.$1" n
  # A unit that is stopped, starting or being started again is systemd's business, not a failed look.
  if [ "$(systemctl --user is-active "$unit" 2>/dev/null)" != "active" ]; then
    rm -f "$count"
    return 0
  fi
  if curl -fsS -m 10 -o /dev/null "$url" 2>/dev/null; then
    rm -f "$count"
    return 0
  fi
  n="$(cat "$count" 2>/dev/null || echo 0)"
  case "$n" in '' | *[!0-9]*) n=0 ;; esac # a count is digits; anything else in that file is not one
  n=$((n + 1))
  if [ "$n" -ge "$LIMIT" ]; then
    echo "$name did not answer $n times in a row ($url): starting it again"
    rm -f "$count"
    systemctl --user restart "$unit"
  else
    echo "$name did not answer ($n of $LIMIT)"
    echo "$n" > "$count"
  fi
}

look orchestrator "$ORCH_URL" pai-os-orchestrator.service
look web "$WEB_URL" pai-os-web.service
