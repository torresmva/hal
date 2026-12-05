// A check is one thing the monitor watches. Drop a file in tools/checks/ that
// default-exports a Check (or an array of them) and monitor.ts runs it: every
// 30-second tick by default, or on its own timer with intervalMs. Checks run in
// `order`, each in its own try/catch, so one failing check can't stop the rest.
import type { Database } from 'bun:sqlite'
import type { Config } from '../config.ts'

export type Power = { source: string; percent: number | null; remaining: string }

// Persisted between runs in ~/hal/state/monitor.json. Checks may add their own keys.
export type MonitorState = {
  lastTick: number
  cooldowns: Record<string, number>
  [key: string]: any
}

export type MonitorContext = {
  now: number
  state: MonitorState
  db: Database // Messages' chat.db, read-only
  cfg: Config
  power: Power // read once per tick
  log(line: string): void
  text(body: string): void // texts the admin "🦝 Hal alert: <body>"
  alert(key: string, body: string, cooldownMs?: number): void // text(), at most once per cooldown (6 h default)
}

export type Check = {
  name: string
  order: number // lower runs first within a tick
  intervalMs?: number // run on its own timer instead of the 30 s tick
  enabled?(cfg: Config): boolean
  // May be async (network lookups); errors are logged either way. Async checks
  // must guard against overlapping themselves.
  run(ctx: MonitorContext): void | Promise<void>
}
