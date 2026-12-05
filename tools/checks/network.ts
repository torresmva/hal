// Internet, iMessage connection, how late texts arrive, and the optional push nudge.
import { appendFileSync } from 'fs'
import { spawnSync } from 'child_process'
import { join } from 'path'
import { LOGS_DIR } from '../config.ts'
import { HOUR, lidState, minutes, run } from './helpers.ts'
import type { Check } from './types.ts'

const gateway = /gateway: (\S+)/.exec(spawnSync('/sbin/route', ['-n', 'get', 'default'], { encoding: 'utf8' }).stdout ?? '')?.[1]
const NUDGE_AFTER_S = 180
let lastNudge = 0

export default [
  {
    name: 'network',
    order: 60,
    run({ now, state, log, text, alert }) {
      const up = spawnSync('/sbin/ping', ['-c', '1', '-t', '4', '1.1.1.1']).status === 0
      const gatewayUp = gateway ? spawnSync('/sbin/ping', ['-c', '1', '-t', '2', gateway]).status === 0 : false
      const signal = /Signal \/ Noise: (-?\d+) dBm \/ (-?\d+) dBm/.exec(run('/usr/sbin/system_profiler', 'SPAirPortDataType'))
      const push = spawnSync('/usr/bin/nc', ['-z', '-G', '3', 'courier.push.apple.com', '5223']).status === 0
      appendFileSync(
        join(LOGS_DIR, 'network-proof.log'),
        `${Math.floor(now / 1000)}\t${lidState()}\t${up ? 1 : 0}\t${gatewayUp ? 1 : 0}\t${push ? 1 : 0}\t${signal?.[1] ?? ''}\t${signal?.[2] ?? ''}\n`,
      )
      // Short repeated drops never add up to one long outage, so count them too.
      state.networkDrops = ((state.networkDrops ?? []) as number[]).filter(t => now - t < 10 * 60_000)
      if (!up) {
        state.networkDrops.push(now)
        if (state.networkDrops.length >= 3) alert('network-flapping', `the internet keeps dropping (${state.networkDrops.length} times in 10 minutes), so texts may be delayed.`, HOUR)
        state.offlineSince ??= now
        log('network down')
        return
      }
      if (state.offlineSince) {
        const gap = now - state.offlineSince
        state.offlineSince = null
        if (gap > 2 * 60_000) text(`the internet was down for ${minutes(gap)}, and it's back. Texts sent meanwhile may be delayed.`)
      }
    },
  },
  {
    // Asks Messages for its connection state, which also keeps it active, and
    // measures how long new texts took to get here. Late arrivals are flagged.
    name: 'inbound',
    order: 90,
    run({ now, state, db, power, log, alert }) {
      const status = spawnSync(
        '/usr/bin/osascript',
        // Counting chats keeps Messages active without bringing it to the front.
        ['-e', 'tell application "Messages"', '-e', 'count of chats', '-e', 'get connection status of (1st account whose service type = iMessage)', '-e', 'end tell'],
        { encoding: 'utf8', timeout: 15_000 },
      ).stdout?.trim()
      if (status !== 'connected') {
        state.disconnectedTicks = (state.disconnectedTicks ?? 0) + 1
        log(`iMessage status: ${status || 'no answer'}`)
        if (state.disconnectedTicks >= 4) alert('imessage-down', `iMessage has been disconnected for 2 minutes (status: ${status || 'no answer'}).`, HOUR)
      } else {
        state.disconnectedTicks = 0
      }
      const first = !state.lastInboundRow
      const rows = db
        .query<{ rowid: number; sent: number }, [number]>(
          `SELECT ROWID AS rowid, date / 1000000000 + 978307200 AS sent FROM message
           WHERE is_from_me = 0 AND ROWID > ? AND COALESCE(text, '') NOT LIKE 'hal-probe %' ORDER BY ROWID`,
        )
        .all(state.lastInboundRow ?? 0)
      for (const r of rows) {
        state.lastInboundRow = r.rowid
        if (first) continue
        const delay = Math.round(now / 1000 - r.sent)
        appendFileSync(join(LOGS_DIR, 'text-delay.log'), `${Math.floor(now / 1000)}\t${r.rowid}\t${delay}\t${lidState()}\t${power.source}\n`)
        if (delay > 120) alert('late-text', `a text took about ${Math.round(delay / 60)} min to reach this Mac, so iMessage delivery is lagging.`, 30 * 60_000)
      }
    },
  },
  {
    // Optional (config.network.pushNudge). Some home routers drop inbound packets on
    // a TCP connection that has been quiet for a few minutes, and Apple's push
    // connection only speaks every 10-30 minutes, so incoming texts can sit until
    // its next keep-alive. Launching or quitting the Home app makes apsd send one
    // packet on that connection, which keeps the path fresh. Real iMessage traffic
    // does the same, so this only runs when the chats have been quiet.
    name: 'push-nudge',
    order: 100,
    enabled: cfg => cfg.network.pushNudge,
    run({ now, db, log }) {
      if (now - lastNudge < NUDGE_AFTER_S * 1000) return
      const recent = db
        .query<{ n: number }, [number]>(`SELECT COUNT(*) AS n FROM message WHERE date / 1000000000 + 978307200 > unixepoch() - ?`)
        .get(NUDGE_AFTER_S)?.n
      if (recent) return
      lastNudge = now
      const opened = spawnSync('/usr/bin/open', ['-gj', '-a', 'Home'], { encoding: 'utf8', timeout: 15_000 })
      // Home answers the quit with "User canceled" and quits anyway a moment later,
      // so judge by the process and give it a few seconds before forcing it.
      spawnSync('/usr/bin/osascript', ['-e', 'tell application "Home" to quit'], { encoding: 'utf8', timeout: 15_000 })
      let stillRunning = true
      for (let i = 0; i < 10 && stillRunning; i++) {
        stillRunning = spawnSync('/usr/bin/pgrep', ['-xq', 'Home']).status === 0
        if (stillRunning) spawnSync('/bin/sleep', ['0.5'])
      }
      if (stillRunning) spawnSync('/usr/bin/killall', ['Home'])
      const status = opened.status === 0 && !stillRunning ? 'ok' : `open=${opened.status} running=${stillRunning}`
      appendFileSync(join(LOGS_DIR, 'push-nudge.log'), `${Math.floor(now / 1000)}\thome\t${status}\n`)
      if (status !== 'ok') log(`push nudge odd: ${status} ${(opened.stderr ?? '').trim()}`)
    },
  },
] satisfies Check[]
