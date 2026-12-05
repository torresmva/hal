#!/bin/zsh
# Run by launchd every hour on the hour. Types a check-in prompt into each
# conversation's session at the hours in config.json (heartbeat.hours). It goes in
# through the terminal, so no text message can produce one. launchd keeps the
# timezone the Mac booted with, so the hour is read in config.timezone here.
export PATH="$HOME/.bun/bin:/usr/bin:/bin"
cfg() { bun "$HOME/hal/tools/config-get.ts" "$@"; }
tz=$(cfg timezone) || exit 1
export TZ=$tz
hour=$(/bin/date +%-H)
(( ${${(z)$(cfg heartbeat.hours)}[(Ie)$hour]} )) || exit 0
now=$(/bin/date '+%A %B %-d, %Y at %-I:%M %p')
stamps="$HOME/hal/state/heartbeat"
/bin/mkdir -p "$stamps"
/usr/bin/screen -ls | /usr/bin/grep -oE 'hal-chat-[^[:space:]]+' | while read -r name; do
  # launchd can fire late after sleep, so never beat one chat twice within an hour.
  last=$(<"$stamps/$name") 2>/dev/null
  if (( $(/bin/date +%s) - ${last:-0} < 3600 )); then continue; fi
  /bin/date +%s > "$stamps/$name"
  /usr/bin/screen -S "$name" -p 0 -X stuff "Scheduled heartbeat, $now. Follow the Check-ins section of your instructions."
  # Enter has to arrive separately, or the terminal treats it as part of a paste.
  /bin/sleep 2
  /usr/bin/screen -S "$name" -p 0 -X stuff $'\r'
done
