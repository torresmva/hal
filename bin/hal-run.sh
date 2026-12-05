#!/bin/zsh
# Runs inside the "halbot" screen session. Hosts the approval watcher and the router,
# which keeps one hal-chat-* screen session running per approved conversation.
export PATH="$HOME/.bun/bin:$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export LANG=en_US.UTF-8
cd "$HOME/hal" || exit 1

# Only one copy of this script may run: stop any earlier copy first.
pidfile="$HOME/hal/logs/hal-run.pid"
if [[ -f "$pidfile" ]] && kill -0 "$(cat "$pidfile")" 2>/dev/null; then
  kill "$(cat "$pidfile")"
  sleep 2
fi
echo $$ > "$pidfile"

# Stay awake (idle and on AC power) for as long as this script runs.
caffeinate -ims -w $$ &

pkill -f 'tools/approvals.ts'
pkill -f 'tools/router.ts'
( while true; do bun run "$HOME/hal/tools/approvals.ts" >> "$HOME/hal/logs/approvals.log" 2>&1; sleep 5; done ) &
approvals=$!
( while true; do bun run "$HOME/hal/tools/router.ts" >> "$HOME/hal/logs/router.log" 2>&1; sleep 5; done ) &
router=$!
pkill -f 'tools/monitor.ts'
( while true; do bun run "$HOME/hal/tools/monitor.ts" >> "$HOME/hal/logs/monitor.log" 2>&1; sleep 5; done ) &
monitor=$!

cleanup() {
  trap - EXIT HUP TERM
  kill $approvals $router $monitor 2>/dev/null
  pkill -f 'tools/approvals.ts'
  pkill -f 'tools/router.ts'
  pkill -f 'tools/monitor.ts'
  exit 0
}
trap cleanup EXIT HUP TERM

wait
