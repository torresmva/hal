// Small helpers shared by checks.
import { spawnSync } from 'child_process'
import type { Power } from './types.ts'

export const HOUR = 3_600_000
export const minutes = (ms: number) => `${Math.round(ms / 60_000)} min`

export const run = (cmd: string, ...args: string[]) =>
  spawnSync(cmd, args, { encoding: 'utf8', timeout: 20_000 }).stdout ?? ''

export function readPower(): Power {
  return parsePower(run('/usr/bin/pmset', '-g', 'batt'))
}

export function parsePower(out: string): Power {
  const source = out.includes('AC Power') ? 'AC' : out.includes('Battery Power') ? 'battery' : 'unknown'
  const percent = /(\d+)%/.exec(out)
  const remaining = /(\d+:\d+) remaining/.exec(out)
  return { source, percent: percent ? Number(percent[1]) : null, remaining: remaining?.[1] ?? '' }
}

export const lidClosed = () => /"AppleClamshellState" = Yes/.test(run('/usr/sbin/ioreg', '-r', '-k', 'AppleClamshellState', '-d', '1'))
export const lidState = () => (lidClosed() ? 'closed' : 'open')

export const screenList = () => run('/usr/bin/screen', '-ls')
export const screenRunning = (listing: string, name: string) => listing.includes(`.${name}\t`) || listing.includes(`.${name} `)

// Types a line into a chat session's terminal. Enter has to arrive separately, or
// the terminal treats it as part of a paste.
export function typeInto(name: string, line: string): void {
  run('/usr/bin/screen', '-S', name, '-p', '0', '-X', 'stuff', line)
  spawnSync('/bin/sleep', ['2'])
  run('/usr/bin/screen', '-S', name, '-p', '0', '-X', 'stuff', '\r')
}
