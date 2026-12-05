#!/bin/zsh
# Claude Code hook in every chat session: tells the helper inside Messages
# (helper/hal-helper.m) when Hal has picked up a text and is working on it. Does nothing unless
# hal-chat.sh turned typing on for this chat. Never blocks or fails a tool call.
#   hal-typing.sh prompt   a message reached the session (UserPromptSubmit)
#   hal-typing.sh touch    Hal is still working (any tool call)
#   hal-typing.sh stop     Hal is sending his reply, or the turn ended
[[ "${HAL_TYPING:-}" == 1 && -n "${HAL_CHAT_GUID:-}" ]] || exit 0
dir=${HAL_TYPING_DIR:-$HOME/Library/Containers/com.apple.MobileSMS/Data/hal/state/typing}
cmddir=${dir:h}/commands
marker="$dir/${HAL_CHAT_GUID//[^A-Za-z0-9]/_}"
case "${1:-}" in
  prompt)
    # Only a real text starts the dots. Heartbeats and scheduled checks are typed
    # into the session and often end with nothing to say.
    input=$(/usr/bin/head -c 4000)
    if [[ "$input" == *'<channel source=\"plugin:imessage'* ]]; then
      # A tapback on one of Hal's messages arrives the same way but rarely gets an
      # answer, so it doesn't start the dots.
      [[ -d "$dir" && "$input" != *' reaction=\"'* ]] && print -rn -- "$HAL_CHAT_GUID" > "$marker"
      # And the text shows as read, the way it would when a person opens it. The
      # guid goes into JSON as is, so only ones made of plain characters qualify.
      if [[ -d "$cmddir" && "$HAL_CHAT_GUID" =~ '^[A-Za-z0-9;+@._-]+$' ]]; then
        print -rn -- "{\"action\":\"read\",\"chat\":\"$HAL_CHAT_GUID\"}" > "$cmddir/.read-${marker:t}" && /bin/mv "$cmddir/.read-${marker:t}" "$cmddir/read-${marker:t}.json"
      fi
    fi ;;
  # -c: never create it, so this can't bring back a marker that "stop" just removed.
  touch) /usr/bin/touch -c "$marker" 2>/dev/null ;;
  stop) /bin/rm -f "$marker" ;;
esac
exit 0
