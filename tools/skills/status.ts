// Fixed, read-only reports for the admin's DM, which has no shell. Each runs the
// same commands every time; nothing in the request reaches a command line except a
// validated number of hours.
import { spawnSync } from 'child_process'
import { join } from 'path'
import { config, HAL_DIR, LOGS_DIR } from '../config.ts'
import type { Skill } from './types.ts'

const sh = (cmd: string, ...args: string[]) => {
  const res = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20_000 })
  return `${res.stdout ?? ''}${res.stderr ?? ''}`.trim()
}

function systemStatus(): string {
  const lid = sh('/usr/sbin/ioreg', '-r', '-k', 'AppleClamshellState', '-d', '4').match(/"AppleClamshellState" = (\w+)/)?.[1]
  const screens = sh('/usr/bin/screen', '-ls').match(/hal-chat-\S+/g) ?? []
  const programs = ['tools/router.ts', 'tools/monitor.ts', 'tools/approvals.ts'].map(
    p => `${p.replace('tools/', '').replace('.ts', '')}: ${spawnSync('/usr/bin/pgrep', ['-f', p]).status === 0 ? 'running' : 'NOT running'}`,
  )
  return [
    `Time: ${new Date().toLocaleString('en-US', { timeZone: config().timezone })}`,
    `Uptime: ${sh('/usr/bin/uptime')}`,
    `Power: ${sh('/usr/bin/pmset', '-g', 'batt').split('\n').map(l => l.trim()).filter(Boolean).join(' | ')}`,
    `Lid closed: ${lid === 'Yes' ? 'yes' : lid === 'No' ? 'no' : 'unknown'}`,
    `Memory: ${sh('/usr/bin/memory_pressure').split('\n').find(l => l.includes('free percentage'))?.trim() ?? 'unknown'}`,
    `Disk: ${sh('/bin/df', '-h', '/').split('\n')[1]?.replace(/\s+/g, ' ') ?? 'unknown'}`,
    `Hal programs: ${programs.join(', ')}`,
    `Chat sessions (${screens.length}): ${screens.map(s => s.replace('hal-chat-', '')).join(', ') || 'none'}`,
    `Messages app: ${spawnSync('/usr/bin/pgrep', ['-xq', 'Messages']).status === 0 ? 'running' : 'NOT running'}`,
    `Last monitor log lines:\n${sh('/usr/bin/tail', '-n', '3', join(LOGS_DIR, 'monitor.log'))}`,
  ].join('\n')
}

export default [
  {
    name: 'system_status',
    scope: 'admin',
    description: "This Mac's and Hal's health right now: power, lid, uptime, memory, disk, and which Hal programs and chat sessions are running.",
    inputSchema: { type: 'object', properties: {} },
    guide: "reports the Mac's and your health (power, lid, memory, disk, sessions) with real numbers. Use it instead of guessing, and keep technical answers short, numbers first, bit second.",
    run: () => systemStatus(),
  },
  {
    name: 'claude_usage',
    scope: 'admin',
    get description() {
      return `Claude usage: plan percentages for ${config().admin.name}'s whole subscription, and token counts for this Mac only.`
    },
    inputSchema: { type: 'object', properties: {} },
    guide: 'reports Claude usage. The plan percentages cover their whole subscription and the token counts cover only this Mac, so never call token counts a share of their plan, and say how old the plan reading is.',
    run: () => sh(process.execPath, 'run', join(HAL_DIR, 'tools', 'usage.ts')) || 'no usage data',
  },
  {
    name: 'lid_battery_proof',
    scope: 'admin',
    description: 'Summary of the lid-closed and battery test log: time in each state, gaps that would mean the Mac stopped, and messages handled.',
    inputSchema: { type: 'object', properties: { hours: { type: 'integer', description: 'Only count the last N hours (default: everything)' } } },
    guide: 'summarizes how the Mac has held up with the lid closed and on battery: time in each state, stops, and text delays.',
    run: args => {
      const hours = Number.isInteger(args.hours) && Number(args.hours) > 0 ? [String(args.hours)] : []
      return sh('/bin/zsh', join(HAL_DIR, 'bin', 'hal-proof.sh'), ...hours) || 'no proof log yet'
    },
  },
] satisfies Skill[]
