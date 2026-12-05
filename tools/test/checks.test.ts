import { Database } from 'bun:sqlite'
import { beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { config, STATE_DIR } from '../config.ts'
import { parsePower } from '../checks/helpers.ts'
import { loadChecks, runChecks } from '../checks/index.ts'
import { chatsOutOfCredits } from '../checks/model.ts'
import type { Check, MonitorContext, Power } from '../checks/types.ts'

let checks: Check[]
beforeAll(async () => { checks = await loadChecks() })
const byName = (n: string) => checks.find(c => c.name === n)!

// A context that records texts instead of sending them.
function fakeCtx(power: Power, state: Record<string, any> = {}) {
  const texts: string[] = []
  const ctx: MonitorContext = {
    now: Date.now(),
    state: { lastTick: 0, cooldowns: {}, ...state },
    db: new Database(':memory:'),
    cfg: config(),
    power,
    log: () => {},
    text: b => texts.push(b),
    alert: (k, b) => { if (!ctx.state.cooldowns[k]) { ctx.state.cooldowns[k] = 1; texts.push(b) } },
  }
  return { ctx, texts }
}
const AC: Power = { source: 'AC', percent: 100, remaining: '' }
const batt = (percent: number, remaining = '3:10'): Power => ({ source: 'battery', percent, remaining })

describe('check registry', () => {
  test('finds every check, sorted, with unique names', () => {
    expect(checks.map(c => c.name)).toEqual([
      'lid-screen', 'brief', 'sleep', 'boot', 'power', 'resources', 'network', 'sessions', 'messages',
      'inbound', 'push-nudge', 'login', 'plan', 'model-fallback', 'checkins', 'watches', 'leave-by', 'proof-log',
    ])
  })
  test('optional checks follow config', () => {
    const cfg = config()
    expect(byName('push-nudge').enabled!(cfg)).toBe(false)
    expect(byName('push-nudge').enabled!({ ...cfg, network: { pushNudge: true } })).toBe(true)
    expect(byName('brief').enabled!({ ...cfg, brief: { ...cfg.brief, enabled: false } })).toBe(false)
  })
  test('one failing check does not stop the others', () => {
    const ran: string[] = []
    const logs: string[] = []
    const { ctx } = fakeCtx(AC)
    ctx.log = l => logs.push(l)
    runChecks([
      { name: 'a', order: 1, run: () => { ran.push('a') } },
      { name: 'boom', order: 2, run: () => { throw new Error('kaboom') } },
      { name: 'c', order: 3, run: () => { ran.push('c') } },
    ], ctx)
    expect(ran).toEqual(['a', 'c'])
    expect(logs).toEqual(['check boom failed: Error: kaboom'])
  })
  test('a failing async check is logged too', async () => {
    const logs: string[] = []
    const { ctx } = fakeCtx(AC)
    ctx.log = l => logs.push(l)
    runChecks([{ name: 'slow', order: 1, run: async () => { throw new Error('offline') } }], ctx)
    await Bun.sleep(5)
    expect(logs).toEqual(['check slow failed: Error: offline'])
  })
})

describe('power check', () => {
  test('alerts on unplugging, falling battery bands, and plugging back in', () => {
    const power = byName('power')
    const { ctx, texts } = fakeCtx(AC)
    power.run(ctx) // first reading: nothing to compare
    expect(texts).toEqual([])
    for (const p of [batt(95), batt(60), batt(48, '2:00'), batt(45), batt(19), AC]) power.run({ ...ctx, power: p })
    expect(texts).toEqual([
      'I just went on BATTERY at 95%. Is the power out or did the charger come loose?',
      'battery is down to 48% and still not charging, about 2:00 left.',
      'battery is down to 19% and still not charging, about 3:10 left.',
      'Back on wall power at 100%.',
    ])
  })
  test('parsePower reads pmset output', () => {
    expect(parsePower("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t42%; discharging; 2:15 remaining present: true"))
      .toEqual({ source: 'battery', percent: 42, remaining: '2:15' })
    expect(parsePower("Now drawing from 'AC Power'\n -InternalBattery-0\t100%; charged;").source).toBe('AC')
  })
})

describe('plan check', () => {
  test('warns once per level per usage window', () => {
    mkdirSync(join(STATE_DIR, 'usage'), { recursive: true })
    const write = (pct: number, resets: number) =>
      writeFileSync(join(STATE_DIR, 'usage', 'plan.json'), JSON.stringify({ five_hour: { used_percentage: pct, resets_at: resets } }))
    const plan = byName('plan')
    const { ctx, texts } = fakeCtx(AC)
    write(50, 1000); plan.run(ctx)
    write(81, 1000); plan.run(ctx); plan.run(ctx)
    write(96, 1000); plan.run(ctx)
    write(82, 2000); plan.run(ctx) // new window
    expect(texts.length).toBe(3)
    expect(texts[0]).toMatch(/^your Claude plan is at 81% of its 5-hour limit/)
    expect(texts[1]).toMatch(/at 96%/)
    expect(texts[2]).toMatch(/at 82%/)
  })
})

describe('model fallback', () => {
  test('finds chats whose recent transcript hit the credits error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hal-tx-'))
    const line = (ts: string, msg: string) => JSON.stringify({ timestamp: ts, message: { model: '<synthetic>', content: [{ type: 'text', text: msg }] } })
    writeFileSync(join(dir, 'aaa.jsonl'), [line('2026-12-05T10:00:00Z', 'You are out of usage credits')].join('\n'))
    writeFileSync(join(dir, 'bbb.jsonl'), [line('2026-12-05T10:00:00Z', 'Some other error')].join('\n'))
    writeFileSync(join(dir, 'old.jsonl'), [line('2026-12-05T10:00:00Z', 'usage limit reached')].join('\n'))
    utimesSync(join(dir, 'old.jsonl'), new Date(0), new Date(0))
    const names = new Map([['aaa', 'hal-chat-a'], ['bbb', 'hal-chat-b'], ['old', 'hal-chat-old']])
    const r = chatsOutOfCredits('2026-12-05T09:00:00Z', Date.now(), dir, names)
    expect(r).toEqual({ screens: ['hal-chat-a'], latest: '2026-12-05T10:00:00Z' })
    expect(chatsOutOfCredits('2026-12-05T10:00:00Z', Date.now(), dir, names).screens).toEqual([])
  })
})
