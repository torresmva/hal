#!/bin/zsh
# Runs inside one hal-chat-* screen session. Keeps that conversation's Claude
# alive and resumes its own transcript after any restart.
slug=$1 guid=$2 admin=$3 role=${4:-chat}
state="$HOME/hal/state/chats/$slug"
chatdir="$HOME/hal-chats/$slug"

export PATH="$HOME/.bun/bin:$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export LANG=en_US.UTF-8
export IMESSAGE_APPEND_SIGNATURE=false
export CLAUDE_CODE_DISABLE_AUTO_MEMORY=1
export HAL_CHAT_GUID="$guid"
export HAL_CHAT_DIR="$chatdir"
export HAL_WATERMARK_FILE="$state/watermark"
export HAL_IS_ADMIN="$admin"
# No compaction override. Nov 9 2026: compacting at 55k thrashed (Hal's fixed
# prompt and tools nearly fill that) and Claude Code stopped answering every chat.
cd "$HOME/hal" || exit 1
cfg() { bun "$HOME/hal/tools/config-get.ts" "$@"; }
transcripts=$(cfg transcripts)
cfg model "$slug" > /dev/null || exit 1
# 1 where Hal shows the typing indicator and marks texts read (config.messagesHelper,
# one-to-one chats); bin/hal-typing.sh reads it.
export HAL_TYPING=$(cfg typing "$guid" 2>/dev/null)
trap 'exit 0' HUP TERM

# Exactly one loop per conversation: a newer loop replaces any older one, and a
# loop stops as soon as it no longer owns the chat or its screen session is gone.
loopfile="$state/loop.pid"
if [[ -s "$loopfile" ]]; then
  old=$(<"$loopfile")
  if [[ "$old" != "$$" ]] && /bin/ps -p "$old" -o command= 2>/dev/null | /usr/bin/grep -q 'hal-chat'; then
    kill -9 "$old" 2>/dev/null
  fi
fi
echo $$ > "$loopfile"
still_mine() {
  [[ "$(<"$loopfile")" == "$$" ]] || return 1
  /usr/bin/screen -ls | /usr/bin/grep -q "[[:space:]]${STY}[[:space:]]" || return 1
}

context="This session serves exactly one conversation. Its chat_id is $guid. Its private folder is $chatdir, holding notes.md, checkins.md, images/, and, where the file store is set up, files/. Admin chat: $admin."
[[ "$role" == "admin" ]] && context="$context

$(<"$HOME/hal/admin-prompt.md")"
fast_failures=0

while still_mine; do
  [[ -s "$state/session-id" ]] || /usr/bin/uuidgen | /usr/bin/tr 'A-Z' 'a-z' > "$state/session-id"
  sid=$(<"$state/session-id")
  if [[ -f "$transcripts/$sid.jsonl" ]]; then
    session=(--resume "$sid")
  else
    session=(--session-id "$sid")
  fi
  # This chat's model from config.models (tools/models.ts): the admin's DMs and
  # individual chats can each have their own. While that model is out of credits the
  # monitor has every chat set to it start on the fallback instead. Asked on every
  # start, so a restart is all it takes to switch.
  model=$(cfg model "$slug") || { sleep 15; continue; }
  started=$(/bin/date +%s)
  # Chrome in the admin's number DM and the chats in config.browser; every other chat
  # gets --no-chrome.
  chrome=--no-chrome
  [[ "$(cfg browser "$guid" 2>/dev/null)" == 1 ]] && chrome=--chrome
  claude $session --model "$model" $chrome --channels plugin:imessage@claude-plugins-official \
    --permission-mode dontAsk --settings "$state/settings.json" \
    --append-system-prompt "$context"
  code=$?
  echo "$(/bin/date '+%F %T') $slug exited with code $code" >> "$HOME/hal/logs/restarts.log"
  still_mine || exit 0
  if (($(/bin/date +%s) - started < 60 )); then
    (( fast_failures++ ))
    # A transcript that won't resume must not keep the chat down. Start a new
    # one; the notes file and native chat history still provide context.
    if (( fast_failures >= 3 )); then
      echo "$(/bin/date '+%F %T') $slug starting a new transcript" >> "$HOME/hal/logs/restarts.log"
      rm -f "$state/session-id"
      fast_failures=0
    fi
    sleep 15
  else
    fast_failures=0
    sleep 3
  fi
done
