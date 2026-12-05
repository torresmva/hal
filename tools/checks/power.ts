// Power, sleep, reboots, disk/memory/heat, and the closed-lid screen.
import { appendFileSync } from 'fs'
import { spawnSync } from 'child_process'
import { join } from 'path'
import { LOGS_DIR } from '../config.ts'
import { HOUR, lidClosed, minutes, run } from './helpers.ts'
import type { Check } from './types.ts'

let lidWasClosed = false
let lastBlank = 0

export default [
  {
    name: 'sleep',
    order: 20,
    run({ now, state, text, alert }) {
      if (state.lastTick && now - state.lastTick > 3 * 60_000) {
        text(`this Mac stopped for ${minutes(now - state.lastTick)} (asleep or frozen), and I just came back.`)
      }
      const disabled = /SleepDisabled\s+1/.test(run('/usr/bin/pmset', '-g'))
      if (!disabled) alert('sleep-enabled', `sleep isn't disabled, so closing the lid will put me to sleep.`, 12 * HOUR)
    },
  },
  {
    name: 'boot',
    order: 30,
    run({ state, text }) {
      const m = /sec = (\d+)/.exec(run('/usr/sbin/sysctl', '-n', 'kern.boottime'))
      if (!m) return
      const boot = Number(m[1])
      // The reported boot time can shift slightly when the clock syncs, so only a
      // real jump counts as a reboot.
      if (state.bootTime && Math.abs(boot - state.bootTime) > 300) text(`this Mac restarted, and I'm back up.`)
      if (!state.bootTime || Math.abs(boot - state.bootTime) > 300) state.bootTime = boot
    },
  },
  {
    name: 'power',
    order: 40,
    run({ state, power: p, text }) {
      if (state.source && p.source !== state.source && p.source !== 'unknown') {
        text(p.source === 'battery'
          ? `I just went on BATTERY at ${p.percent}%. Is the power out or did the charger come loose?`
          : `Back on wall power at ${p.percent}%.`)
        state.batteryBand = null
      }
      if (p.source !== 'unknown') state.source = p.source
      if (p.source === 'battery' && p.percent !== null) {
        const band = [50, 20, 10, 5].filter(b => p.percent! <= b).pop() ?? null
        if (band !== null && band !== state.batteryBand) {
          const left = p.remaining && p.remaining !== '0:00' ? `, about ${p.remaining} left` : ''
          text(`battery is down to ${p.percent}% and still not charging${left}.`)
          state.batteryBand = band
        }
      }
    },
  },
  {
    name: 'resources',
    order: 50,
    run({ alert }) {
      const df = /(\d+)%/.exec(run('/bin/df', '-h', '/').split('\n')[1] ?? '')
      if (df && Number(df[1]) >= 90) alert('disk', `the disk is ${df[1]}% full.`)
      const mem = /free percentage: (\d+)%/.exec(run('/usr/bin/memory_pressure'))
      if (mem && Number(mem[1]) < 10) alert('memory', `memory is running out, only ${mem[1]}% free.`)
      const therm = /CPU_Speed_Limit\s*=\s*(\d+)/.exec(run('/usr/bin/pmset', '-g', 'therm'))
      if (therm && Number(therm[1]) < 70) {
        alert('heat', `I'm overheating and the CPU is throttled to ${therm[1]}%. If the lid is closed, give me some air.`)
      }
    },
  },
  {
    // With sleep disabled, the screen can stay lit behind a closed lid. Turn it off
    // shortly after the lid closes, and keep it off while the lid stays closed.
    name: 'lid-screen',
    order: 0,
    intervalMs: 5_000,
    run({ now }) {
      const closed = lidClosed()
      if (closed && (!lidWasClosed || now - lastBlank > 60_000)) {
        spawnSync('/usr/bin/pmset', ['displaysleepnow'])
        lastBlank = now
      }
      lidWasClosed = closed
    },
  },
  {
    // One line per tick for lid_battery_proof: time, power, battery, lid, newest message id.
    name: 'proof-log',
    order: 1000,
    run({ now, power: p, db }) {
      const replied = db.query<{ max: number | null }, []>('SELECT MAX(ROWID) AS max FROM message').get()?.max ?? 0
      appendFileSync(join(LOGS_DIR, 'power-proof.log'), `${Math.floor(now / 1000)}\t${p.source}\t${p.percent}\t${lidClosed() ? 'closed' : 'open'}\t${replied}\n`)
    },
  },
] satisfies Check[]
