// Starts the morning brief (tools/brief.ts) at config.brief.time. It runs from the
// monitor rather than launchd because this process inherited Full Disk Access from
// Terminal, which reading Calendar's database needs.
import { spawn, spawnSync } from 'child_process'
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { HAL_DIR, LOGS_DIR, STATE_DIR } from '../config.ts'
import type { Check } from './types.ts'

const BRIEF_DIR = join(STATE_DIR, 'brief')

export default {
  name: 'brief',
  order: 10,
  enabled: cfg => cfg.brief.enabled && cfg.brief.targets.length > 0,
  run({ now, cfg, log }) {
    const [h, m] = cfg.brief.time.split(':').map(Number) as [number, number]
    const start = h * 60 + m
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: cfg.timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: 'numeric',
    }).formatToParts(new Date(now))
    const get = (t: string) => parts.find(p => p.type === t)?.value ?? '0'
    const minuteOfDay = Number(get('hour')) * 60 + Number(get('minute'))
    // Up to 90 minutes after the set time; later is no longer a morning brief.
    if (minuteOfDay < start || minuteOfDay > start + 90) return
    const date = `${get('year')}${get('month')}${get('day')}`
    const tried = join(BRIEF_DIR, `${date}.tried`)
    if (existsSync(join(BRIEF_DIR, `${date}.sent`))) return
    const [count, last] = existsSync(tried) ? readFileSync(tried, 'utf8').split(' ').map(Number) : [0, 0]
    if (count! >= 3 || now - last! < 5 * 60_000) return
    // The brief reads Calendar's database, so make sure Calendar is up and syncing.
    if (spawnSync('/usr/bin/pgrep', ['-xq', 'Calendar']).status !== 0) spawnSync('/usr/bin/open', ['-gj', '-a', 'Calendar'])
    mkdirSync(BRIEF_DIR, { recursive: true })
    writeFileSync(tried, `${count! + 1} ${now}`)
    log(`starting the morning brief (attempt ${count! + 1})`)
    const out = openSync(join(LOGS_DIR, 'brief-run.log'), 'a')
    spawn(process.execPath, ['run', join(HAL_DIR, 'tools', 'brief.ts'), '--send', 'all'], {
      cwd: join(HAL_DIR, 'tools'), stdio: ['ignore', out, out], detached: true,
    }).unref()
  },
} satisfies Check
