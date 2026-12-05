#!/bin/zsh
# Claude Code's status line calls this with session data. It saves the account's
# plan usage for the monitor and for usage reports. It stores no message content.
dir="$HOME/hal/state/usage"
/bin/mkdir -p "$dir"
input=$(/bin/cat)
now=$(/bin/date +%s)
saved=$(print -r -- "$input" | /usr/bin/jq -c --argjson now "$now" 'select(.rate_limits.five_hour or .rate_limits.seven_day) | {updated: $now, session_id, five_hour: .rate_limits.five_hour, seven_day: .rate_limits.seven_day}' 2>/dev/null)
if [[ -n "$saved" ]]; then
  print -r -- "$saved" > "$dir/plan.tmp.$$" && /bin/mv "$dir/plan.tmp.$$" "$dir/plan.json"
fi
print -r -- "$input" | /usr/bin/jq -r '"\(.model.display_name) | 5h \(.rate_limits.five_hour.used_percentage // "?")% | 7d \(.rate_limits.seven_day.used_percentage // "?")%"' 2>/dev/null
