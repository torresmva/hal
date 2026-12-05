#!/bin/zsh
# Turns on the kernel's own TCP keepalive for every connection on this Mac: a tiny
# probe after 60 seconds idle, then every 10 seconds, 5 tries. A dead connection is
# noticed within about 2 minutes instead of 10-20, and the probes keep the router's
# connection table fresh. These are documented macOS sysctl settings, applied now
# and again at every boot.
# Install:   sudo zsh ~/hal/bin/install-tcp-keepalive.sh
# Uninstall: sudo zsh ~/hal/bin/install-tcp-keepalive.sh remove
set -u
label=com.hal.tcpkeepalive
plist=/Library/LaunchDaemons/$label.plist
settings=(net.inet.tcp.always_keepalive=1 net.inet.tcp.keepidle=60000 net.inet.tcp.keepintvl=10000 net.inet.tcp.keepcnt=5)
defaults_back=(net.inet.tcp.always_keepalive=0 net.inet.tcp.keepidle=7200000 net.inet.tcp.keepintvl=75000 net.inet.tcp.keepcnt=8)

if [[ $EUID -ne 0 ]]; then
  echo "Run this with sudo."
  exit 1
fi

if [[ ${1:-} == remove ]]; then
  /bin/launchctl bootout system/$label 2>/dev/null
  /bin/rm -f "$plist"
  for s in $defaults_back; do /usr/sbin/sysctl -w "$s" >/dev/null; done
  echo "Removed. Kernel keepalive is back to Apple's defaults."
  exit 0
fi

args=""
for s in $settings; do args+="<string>$s</string>"; done
/bin/cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array><string>/usr/sbin/sysctl</string><string>-w</string>$args</array>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
EOF
/usr/sbin/chown root:wheel "$plist"
/bin/chmod 644 "$plist"
/bin/launchctl bootout system/$label 2>/dev/null
/bin/launchctl bootstrap system "$plist" || { echo "Install failed."; exit 1; }
/bin/sleep 2
echo "Now in effect:"
/usr/sbin/sysctl net.inet.tcp.always_keepalive net.inet.tcp.keepidle net.inet.tcp.keepintvl net.inet.tcp.keepcnt
echo
echo "Push connection socket flags (KEEPALIVE should appear once the kernel is probing):"
/usr/sbin/lsof -nP -i tcp:5223 -Tf 2>/dev/null | /usr/bin/tail -n +2
echo
echo "Restarting the push service once so it opens a fresh connection under the new settings."
/usr/bin/killall apsd
echo "Done. Tell Claude, who will rerun the inbound path test to confirm."
