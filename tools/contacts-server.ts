#!/usr/bin/env bun
// Hal's extra tools. Contact tools exist only in the admin's own DM sessions; other
// sessions can only propose updates to shared files, which the admin approves by text.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { spawnSync } from 'child_process'
import { randomBytes } from 'crypto'
import { join } from 'path'
import { config, HAL_DIR, LOGS_DIR, STATE_DIR } from './config.ts'
import { addContact, CARD, normalizeHandle, readAccess, sendFile, sendText, writeJsonAtomic } from './lib.ts'
import { generateImage, PICTURE_TOOLS, renderSvg } from './pictures.ts'

const IS_ADMIN = process.env.HAL_IS_ADMIN === 'true'
const ADMIN_NAME = config().admin.name

function shareContact(args: Record<string, unknown>): string {
  const handle = normalizeHandle(String(args.handle ?? ''))
  const allowed = readAccess().allowFrom.map(h => h.toLowerCase())
  if (!allowed.includes(handle.toLowerCase())) {
    throw new Error(`${handle} isn't approved yet; they need to text Hal first so ${ADMIN_NAME} gets a request`)
  }
  const message = String(args.message ?? '').trim()
  if (message) sendText(handle, message)
  sendFile(handle, CARD)
  return `sent Hal's contact card to ${handle}`
}

function proposeUpdate(args: Record<string, unknown>): string {
  const file = String(args.file ?? '')
  if (file !== 'identity' && file !== 'shared') throw new Error('file must be identity or shared')
  const text = String(args.text ?? '').trim().slice(0, 500)
  if (!text) throw new Error('text is required')
  const code = randomBytes(3).toString('hex')
  writeJsonAtomic(join(STATE_DIR, 'proposals', `${code}.json`), { code, file, text })
  return `sent to ${ADMIN_NAME} for approval`
}

const CONTACT_TOOLS = [
  {
    name: 'add_contact',
    description: "Add a person to Hal's Contacts on this Mac. Skips anyone whose phone or email is already saved.",
    inputSchema: {
      type: 'object',
      properties: {
        first_name: { type: 'string' },
        last_name: { type: 'string' },
        phone: { type: 'string', description: 'Phone number; 10-digit numbers are treated as US' },
        email: { type: 'string', description: 'The email address they use for iMessage' },
      },
      required: ['first_name'],
    },
  },
  {
    name: 'share_contact',
    description:
      "Text Hal's contact card to an approved phone or email, with an optional message first. Works even if there is no existing chat with them.",
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string' },
        message: { type: 'string', description: 'Optional text sent before the card' },
      },
      required: ['handle'],
    },
  },
]

const PROPOSE_TOOL = {
  name: 'propose_update',
  description:
    `Ask ${ADMIN_NAME} to approve adding a line to Hal's identity file or the family's shared notes. ${ADMIN_NAME} sees the exact text, so never include anything private from this conversation.`,
  inputSchema: {
    type: 'object',
    properties: {
      file: { type: 'string', enum: ['identity', 'shared'] },
      text: { type: 'string', description: 'The line to add, 500 characters at most' },
    },
    required: ['file', 'text'],
  },
}

// Fixed, read-only reports for the admin's DM, which has no shell. Each runs the same
// commands every time; nothing in the request reaches a command line.
const STATUS_TOOLS = [
  { name: 'system_status', description: "This Mac's and Hal's health right now: power, lid, uptime, memory, disk, and which Hal programs and chat sessions are running.", inputSchema: { type: 'object', properties: {} } },
  { name: 'claude_usage', description: `Claude usage: plan percentages for ${ADMIN_NAME}'s whole subscription, and token counts for this Mac only.`, inputSchema: { type: 'object', properties: {} } },
  { name: 'lid_battery_proof', description: 'Summary of the lid-closed and battery test log: time in each state, gaps that would mean the Mac stopped, and messages handled.', inputSchema: { type: 'object', properties: { hours: { type: 'integer', description: 'Only count the last N hours (default: everything)' } } } },
]

const sh = (cmd: string, ...args: string[]) => {
  const res = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20_000 })
  return `${res.stdout ?? ''}${res.stderr ?? ''}`.trim()
}

function systemStatus(): string {
  const lid = sh('/usr/sbin/ioreg', '-r', '-k', 'AppleClamshellState', '-d', '4').match(/"AppleClamshellState" = (\w+)/)?.[1]
  const screens = sh('/usr/bin/screen', '-ls').match(/hal-chat-\S+/g) ?? []
  const programs = ['tools/router.ts', 'tools/monitor.ts', 'tools/approvals.ts'].map(p => `${p.replace('tools/', '').replace('.ts', '')}: ${spawnSync('/usr/bin/pgrep', ['-f', p]).status === 0 ? 'running' : 'NOT running'}`)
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

const mcp = new Server({ name: 'hal-contacts', version: '1.3.0' }, { capabilities: { tools: {} } })

mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [...PICTURE_TOOLS, ...(IS_ADMIN ? [...CONTACT_TOOLS, ...STATUS_TOOLS] : [PROPOSE_TOOL])],
}))

mcp.setRequestHandler(CallToolRequestSchema, async req => {
  const args = (req.params.arguments ?? {}) as Record<string, unknown>
  const name = req.params.name
  try {
    let text: string
    if (name === 'generate_image') {
      text = await generateImage(args.prompt)
    } else if (name === 'render_svg') {
      text = await renderSvg(args.svg)
    } else if (name === 'add_contact' && IS_ADMIN) {
      text = addContact(
        String(args.first_name ?? ''),
        String(args.last_name ?? ''),
        args.phone ? String(args.phone) : undefined,
        args.email ? String(args.email) : undefined,
      )
    } else if (name === 'share_contact' && IS_ADMIN) {
      text = shareContact(args)
    } else if (name === 'propose_update' && !IS_ADMIN) {
      text = proposeUpdate(args)
    } else if (name === 'system_status' && IS_ADMIN) {
      text = systemStatus()
    } else if (name === 'claude_usage' && IS_ADMIN) {
      text = sh(process.execPath, 'run', join(HAL_DIR, 'tools', 'usage.ts')) || 'no usage data'
    } else if (name === 'lid_battery_proof' && IS_ADMIN) {
      const hours = Number.isInteger(args.hours) && Number(args.hours) > 0 ? [String(args.hours)] : []
      text = sh('/bin/zsh', join(HAL_DIR, 'bin', 'hal-proof.sh'), ...hours) || 'no proof log yet'
    } else {
      throw new Error(`${name} isn't available in this conversation`)
    }
    return { content: [{ type: 'text', text }] }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { content: [{ type: 'text', text: `${name} failed: ${msg}` }], isError: true }
  }
})

await mcp.connect(new StdioServerTransport())
process.stdin.on('end', () => process.exit(0))
process.stdin.on('close', () => process.exit(0))
