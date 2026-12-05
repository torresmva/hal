#!/bin/zsh
# Summarizes logs/power-proof.log: time observed in each power and lid state, the
# longest gap in each (a gap over about a minute means the Mac wasn't running), and
# how many messages moved through. Optional argument: only count the last N hours.
log="$HOME/hal/logs/power-proof.log"
[[ -f "$log" ]] || { echo "No proof log yet."; exit 0; }
since=0
[[ -n "$1" ]] && since=$(( $(/bin/date +%s) - $1 * 3600 ))
/usr/bin/awk -F'\t' -v since="$since" '
$1 < since { next }
{
  key = $2 " / lid " $4
  if (prev && $1 - prev > 0) {
    gap = $1 - prev
    if (prevkey == key) time[key] += gap
    if (gap > maxgap[key]) maxgap[key] = gap
    if (gap > 90) {
      stops++
      cmd = "/bin/date -r " $1 " \"+%b %d %H:%M:%S\""
      cmd | getline ended
      close(cmd)
      printf "GAP: %d sec, ended %s, while %s\n", gap, ended, key
    }
  }
  n[key]++
  if (!(key in firstp)) firstp[key] = $3
  lastp[key] = $3
  if (!(key in firstm)) firstm[key] = $5
  lastm[key] = $5
  prev = $1; prevkey = key
}
END {
  printf "%-26s %9s %8s %9s %s\n", "state", "minutes", "samples", "max gap", "battery / msgs"
  for (k in n) printf "%-26s %9.1f %8d %8ds %s%% to %s%%, %d msgs\n", k, time[k] / 60, n[k], maxgap[k], firstp[k], lastp[k], lastm[k] - firstm[k]
  printf "\nStops over 90 seconds: %d\n", stops + 0
}' "$log"
delays="$HOME/hal/logs/text-delay.log"
if [[ -f "$delays" ]]; then
  echo
  /usr/bin/awk -F'\t' -v since="$since" '$1 >= since {
    key = $5 " / lid " $4; n[key]++; if ($3 > max[key]) max[key] = $3
  }
  END { print "Incoming text delay, longest (seconds; includes up to 30 of checking time):"; for (k in n) printf "  %-26s %d texts, longest %ds\n", k, n[k], max[k] }' "$delays"
fi
probes="$HOME/hal/logs/probe.log"
if [[ -f "$probes" ]]; then
  echo
  /usr/bin/awk -F'\t' -v since="$since" '$1 >= since { n++; if ($2 > max) max = $2; if ($2 > 60) late++; last = $2 }
  END { printf "Self-test texts with the lid closed: %d returned, longest %ds, over 60s: %d, latest %ds\n", n, max, late, last }' "$probes"
fi
network="$HOME/hal/logs/network-proof.log"
if [[ -f "$network" ]]; then
  echo
  /usr/bin/awk -F'\t' -v since="$since" '$1 >= since {
    k = "lid " $2; n[k]++; net[k] += $3; gw[k] += $4; push[k] += $5
    if ($6 != "") { sig[k] += $6; sn[k]++; if (!(k in low) || $6 < low[k]) low[k] = $6 }
  }
  END { print "Network health:"; for (k in n) printf "  %-10s %d checks: internet %d%%, router %d%%, Apple push %d%%, signal avg %d dBm, worst %d dBm\n", k, n[k], 100*net[k]/n[k], 100*gw[k]/n[k], 100*push[k]/n[k], sn[k] ? sig[k]/sn[k] : 0, low[k] }' "$network"
fi
echo
/usr/bin/pmset -g | /usr/bin/grep -E 'SleepDisabled|^ sleep'
