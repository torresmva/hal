#!/bin/zsh
# Makes sure Messages is running, with Hal's helper loaded when
# config.messagesHelper is on and the helper has been built. Run by hal-start.command and the watchdog.
export PATH="$HOME/.bun/bin:$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
helper="$HOME/hal/helper/hal-helper.dylib"
alive="$HOME/Library/Containers/com.apple.MobileSMS/Data/hal/state/typing/.alive"
launched="$HOME/hal/state/typing-launched"
want=0
[[ -f "$helper" ]] && [[ "$(bun "$HOME/hal/tools/config-get.ts" messagesHelper.enabled 2>/dev/null)" == true ]] && want=1

pid=$(/usr/bin/pgrep -x Messages | /usr/bin/head -1)
if (( ! want )); then
  [[ -n "$pid" ]] || /usr/bin/open -gj -a Messages
  exit 0
fi
# The helper writes its pid to .alive every few seconds. A running Messages without
# a fresh, matching one was started some other way (AppleScript, a click), so it has
# no helper: restart it. Give a just-started Messages time to write the file.
if [[ -n "$pid" ]]; then
  [[ -f "$alive" && "$(<"$alive")" == "$pid" && -n "$(/usr/bin/find "$alive" -mmin -1 2>/dev/null)" ]] && exit 0
  [[ -n "$(/usr/bin/find "$launched" -mmin -1 2>/dev/null)" ]] && exit 0
  /usr/bin/osascript -e 'tell application "Messages" to quit' >/dev/null 2>&1
  for i in {1..15}; do /usr/bin/pgrep -xq Messages || break; sleep 1; done
fi
/usr/bin/touch "$launched"
/usr/bin/open -gj -a Messages --env "DYLD_INSERT_LIBRARIES=$helper"
exit 0
