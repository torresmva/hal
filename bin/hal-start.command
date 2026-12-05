#!/bin/zsh
# Opened through Terminal.app so Hal inherits Terminal's Full Disk Access and Automation grants.
open -gj -a Messages
if ! screen -ls | grep -q '\.halbot[[:space:]]'; then
  screen -U -dmS halbot "$HOME/hal/bin/hal-run.sh"
fi
exit 0
