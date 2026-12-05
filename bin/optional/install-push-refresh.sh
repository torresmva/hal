#!/bin/zsh
# Restarts apsd, Apple's push service, every 5 minutes, so a dead push connection can
# hold texts for about 5 minutes at most instead of up to its 10-15 minute keep-alive.
# Install:   sudo zsh ~/hal/bin/install-push-refresh.sh
# Uninstall: sudo zsh ~/hal/bin/install-push-refresh.sh remove
set -u
label=com.hal.pushrefresh
plist=/Library/LaunchDaemons/$label.plist

if [[ $EUID -ne 0 ]]; then
  echo "Run this with sudo."
  exit 1
fi

if [[ ${1:-} == remove ]]; then
  /bin/launchctl bootout system/$label 2>/dev/null
  /bin/rm -f "$plist"
  echo "Removed. apsd is back to its normal behavior."
  exit 0
fi

/bin/cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array><string>/usr/bin/killall</string><string>apsd</string></array>
  <key>StartInterval</key><integer>300</integer>
</dict>
</plist>
EOF
/usr/sbin/chown root:wheel "$plist"
/bin/chmod 644 "$plist"
/bin/launchctl bootout system/$label 2>/dev/null
/bin/launchctl bootstrap system "$plist" || { echo "Install failed."; exit 1; }

before=$(/usr/bin/pgrep -x apsd)
/usr/bin/killall apsd
/bin/sleep 8
after=$(/usr/bin/pgrep -x apsd)
echo "apsd before: ${before:-none}, after: ${after:-none}"
if [[ -n $after && $after != "$before" ]]; then
  echo "Installed, and apsd came back after a restart."
else
  echo "Installed, but apsd didn't come back as a new process. Tell Claude."
fi
