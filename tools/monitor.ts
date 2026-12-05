#!/usr/bin/env bun
// Watches the Mac and Hal, and texts the admin when something is wrong. It's plain
// code on purpose, so alerts still go out when Claude is the thing that's broken.
// The checks themselves live in tools/checks/, one concern per file; this file
// only loads them and runs them on a timer. See checks/types.ts to add one.
import { Database } from 'bun:sqlite'
import { readFileSync } from 'fs'
import { join } from 'path'
import { CHAT_DB, config, STATE_DIR } from './config.ts'
import { sendText, singleInstance, writeJsonAtomic } from './lib.ts'
import { HOUR, readPower } from './checks/helpers.ts'
import { loadChecks, runChecks } from './checks/index.ts'
import type { MonitorContext, MonitorState, Power } from './checks/types.ts'

singleInstance('monitor')

const cfg = config()
const STATE_FILE = join(STATE_DIR, 'monitor.json')
const TICK_MS = 30_000

function load(): MonitorState {
  try {
    return { lastTick: 0, cooldowns: {}, ...(JSON.parse(readFileSync(STATE_FILE, 'utf8')) as Partial<MonitorState>) }
  } catch {
    return { lastTick: 0, cooldowns: {} }
  }
}

const state = load()
const db = new Database(CHAT_DB, { readonly: true })
const log = (line: string) => process.stdout.write(`${new Date().toISOString()} ${line}\n`)

function text(body: string): void {
  try {
    sendText(cfg.admin.phone, `🦝 Hal alert: ${body}`)
    log(`alert: ${body}`)
  } catch (err) {
    log(`could not send alert (${body}): ${err}`)
  }
}

// Sends an alert unless the same one went out within the cooldown.
function alert(key: string, body: string, cooldownMs = 6 * HOUR): void {
  const now = Date.now()
  if (now - (state.cooldowns[key] ?? 0) < cooldownMs) return
  state.cooldowns[key] = now
  text(body)
}

const context = (power: Power): MonitorContext => ({ now: Date.now(), state, db, cfg, power, log, text, alert })
const NO_POWER: Power = { source: 'unknown', percent: null, remaining: '' }

const all = (await loadChecks()).filter(c => !c.enabled || c.enabled(cfg))
const onTick = all.filter(c => !c.intervalMs)
log(`monitor started with checks: ${all.map(c => c.name).join(', ')}`)

function tick(): void {
  const ctx = context(readPower())
  runChecks(onTick, ctx)
  state.lastTick = ctx.now
  writeJsonAtomic(STATE_FILE, state)
}
tick()
setInterval(tick, TICK_MS)
for (const c of all.filter(c => c.intervalMs)) {
  setInterval(() => runChecks([c], context(NO_POWER)), c.intervalMs)
}
