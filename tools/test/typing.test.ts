import { beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { config, typingIn, validateConfig, type Config } from '../config.ts'
import { TEST_CONFIG } from './preload.ts'

const DM = 'iMessage;-;+15555550100'
const GROUP = 'iMessage;+;chat111'
const withTyping = (messagesHelper: Config['messagesHelper']): Config => ({ ...config(), messagesHelper })

describe('where Hal shows typing', () => {
  test('nowhere unless it is switched on', () => {
    expect(config().messagesHelper).toEqual({ enabled: false })
    expect(typingIn(DM)).toBe(false)
    expect(typingIn(DM, withTyping({ enabled: false }))).toBe(false)
  })
  test('on: every one-to-one chat, never a group', () => {
    const c = withTyping({ enabled: true })
    expect(typingIn(DM, c)).toBe(true)
    expect(typingIn('iMessage;-;sam@example.com', c)).toBe(true)
    expect(typingIn(GROUP, c)).toBe(false)
  })
  test('config is checked', () => {
    expect(validateConfig({ ...TEST_CONFIG, messagesHelper: { enabled: true } }).messagesHelper).toEqual({ enabled: true })
  })
  test('config-get answers for hal-chat.sh', () => {
    const r = Bun.spawnSync([process.execPath, join(import.meta.dir, '..', 'config-get.ts'), 'typing', DM], { env: process.env })
    expect(r.stdout.toString().trim()).toBe('0')
  })
})

describe('the session hook', () => {
  const HOOK = join(import.meta.dir, '..', '..', 'bin', 'hal-typing.sh')
  const TEXT = JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '<channel source="plugin:imessage:imessage" chat_id="x">hi</channel>' })
  let dir: string
  let marker: string
  beforeEach(() => {
    dir = join(mkdtempSync(join(tmpdir(), 'hal-typing-')), 'typing')
    mkdirSync(dir)
    mkdirSync(join(dir, '..', 'commands'))
    marker = join(dir, 'iMessage____15555550100')
  })
  const run = (arg: string, stdin = '', env: Record<string, string> = {}) =>
    Bun.spawnSync(['/bin/zsh', HOOK, arg], { stdin: Buffer.from(stdin), env: { PATH: '/usr/bin:/bin', HAL_TYPING: '1', HAL_CHAT_GUID: DM, HAL_TYPING_DIR: dir, ...env } })

  test('a text starts the dots for this chat, and a reply or the end of the turn stops them', () => {
    expect(run('prompt', TEXT).exitCode).toBe(0)
    expect(readFileSync(marker, 'utf8')).toBe(DM)
    // …and asks for the text to be marked read, as one whole file.
    const commands = join(dir, '..', 'commands')
    expect(readdirSync(commands)).toEqual(['read-iMessage____15555550100.json'])
    expect(JSON.parse(readFileSync(join(commands, 'read-iMessage____15555550100.json'), 'utf8'))).toEqual({ action: 'read', chat: DM })
    run('stop')
    expect(existsSync(marker)).toBe(false)
    expect(run('stop').exitCode).toBe(0)
  })

  test('a tapback on one of his messages is marked read but starts no dots', () => {
    run('prompt', JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '<channel source="plugin:imessage:imessage" chat_id="x" reaction="love" reaction_to="G">(reaction)</channel>' }))
    expect(existsSync(marker)).toBe(false)
    expect(readdirSync(join(dir, '..', 'commands'))).toEqual(['read-iMessage____15555550100.json'])
  })

  test('heartbeats and scheduled checks typed into the session do not', () => {
    run('prompt', JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'Scheduled task check, Saturday. Due now in checkins.md: [daily 09:00].' }))
    expect(existsSync(marker)).toBe(false)
  })

  test('working keeps it fresh but can never bring it back', () => {
    run('touch')
    expect(existsSync(marker)).toBe(false)
    run('prompt', TEXT)
    utimesSync(marker, new Date(0), new Date(0))
    run('touch')
    expect(Date.now() - statSync(marker).mtimeMs).toBeLessThan(10_000)
    run('stop')
    run('touch')
    expect(existsSync(marker)).toBe(false)
  })

  test('does nothing where typing is off, without a chat, or before Messages has made the folder', () => {
    run('prompt', TEXT, { HAL_TYPING: '0' })
    run('prompt', TEXT, { HAL_TYPING: '' })
    run('prompt', TEXT, { HAL_CHAT_GUID: '' })
    expect(existsSync(marker)).toBe(false)
    expect(readdirSync(join(dir, '..', 'commands'))).toEqual([])
    const missing = join(dir, 'not-there')
    expect(run('prompt', TEXT, { HAL_TYPING_DIR: missing }).exitCode).toBe(0)
    expect(existsSync(missing)).toBe(false)
  })
})

describe('rendered hooks', () => {
  test('every chat session gets the typing hook on the right events', () => {
    const t = readFileSync(join(import.meta.dir, '..', '..', 'templates', 'settings.json.tmpl'), 'utf8')
    const s = JSON.parse(t.replaceAll('{{HAL_DIR}}', '/h').replaceAll('{{BUN}}', '/b'))
    const cmds = (list: any[]) => list.flatMap(e => e.hooks.map((h: any) => `${e.matcher ?? '*'} ${h.command}`))
    expect(cmds(s.hooks.UserPromptSubmit)).toEqual(['* /h/bin/hal-typing.sh prompt'])
    expect(cmds(s.hooks.Stop)).toEqual(['* /h/bin/hal-typing.sh stop'])
    expect(cmds(s.hooks.PreToolUse)).toContain('* /h/bin/hal-typing.sh touch')
    expect(cmds(s.hooks.PreToolUse)).toContain('mcp__plugin_imessage_imessage__reply|mcp__hal-tools__reply_to /h/bin/hal-typing.sh stop')
  })
})
