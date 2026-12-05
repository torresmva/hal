#!/bin/zsh
# Run by launchd at login and every minute. Starts Hal through Terminal if the screen session is gone.
if ! /usr/bin/screen -ls | /usr/bin/grep -q '\.halbot[[:space:]]'; then
  /usr/bin/open -a Terminal "$HOME/hal/bin/hal-start.command"
fi
# Keeps Messages running (with the typing helper loaded, when that is turned on).
"$HOME/hal/bin/hal-messages.sh"
exit 0
