import { Database } from 'bun:sqlite'
import { beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { config, validateConfig } from '../config.ts'
import { helperCommand, messageIn, react, replyTo } from '../helper.ts'
import { templateVars } from '../setup.ts'
import { activeSkills, loadSkills } from '../skills/index.ts'
import { TEST_CONFIG } from './preload.ts'

const CHAT = 'iMessage;+;chat111'
const OTHER = 'iMessage;-;+15555550199'
let dir: string
let db: string

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'hal-helper-'))
  dir = join(root, 'commands')
  mkdirSync(dir)
  db = join(root, 'chat.db')
  const d = new Database(db)
  d.run('CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT UNIQUE)')
  d.run('CREATE TABLE message (ROWID INTEGER PRIMARY KEY, guid TEXT UNIQUE, is_from_me INTEGER)')
  d.run('CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER)')
  d.run('INSERT INTO chat VALUES (1, ?), (2, ?)', [CHAT, OTHER])
  d.run("INSERT INTO message VALUES (1, 'AAAA1111-THEIRS', 0), (2, 'BBBB2222-MINE', 1), (3, 'CCCC3333-ELSEWHERE', 0)")
  d.run('INSERT INTO chat_message_join VALUES (1, 1), (1, 2), (2, 3)')
  d.close()
})

// Stands in for the helper inside Messages: answers the next command it sees.
function answerNext(reply: { ok: boolean; detail: string }): Promise<Record<string, unknown>> {
  return new Promise(resolve => {
    const timer = setInterval(() => {
      const file = readdirSync(dir).find(f => f.endsWith('.json'))
      if (!file) return
      clearInterval(timer)
      const cmd = JSON.parse(readFileSync(join(dir, file), 'utf8'))
      rmSync(join(dir, file)) // the real helper removes a command before running it
      writeFileSync(join(dir, file.replace(/\.json$/, '.out')), JSON.stringify(reply))
      resolve(cmd)
    }, 20)
  })
}

describe('talking to the helper', () => {
  test('a command goes in as one whole file and its answer comes back', async () => {
    const seen = answerNext({ ok: true, detail: 'marked read' })
    expect(await helperCommand({ action: 'read', chat: CHAT }, dir)).toBe('marked read')
    expect(await seen).toEqual({ action: 'read', chat: CHAT })
    expect(readdirSync(dir)).toEqual([])
  })

  test("a refusal becomes an error with the helper's reason", async () => {
    answerNext({ ok: false, detail: "Messages can't find that message" })
    await expect(helperCommand({ action: 'read', chat: CHAT }, dir)).rejects.toThrow(/can't find that message/)
  })

  test('no answer: says nothing was sent and takes the command back', async () => {
    process.env.HAL_HELPER_WAIT_MS = '300'
    const fresh = await import(`../helper.ts?wait=${Date.now()}`)
    await expect(fresh.helperCommand({ action: 'read', chat: CHAT }, dir)).rejects.toThrow(/didn't answer, so nothing was sent/)
    expect(readdirSync(dir)).toEqual([])
    delete process.env.HAL_HELPER_WAIT_MS
  })

  test('no helper folder: says so without writing anything', async () => {
    await expect(helperCommand({ action: 'read', chat: CHAT }, join(dir, 'missing'))).rejects.toThrow(/isn't running with Hal's helper/)
  })
})

describe('react and reply_to', () => {
  test('messageIn only finds messages in that chat', () => {
    expect(messageIn(CHAT, 'AAAA1111-THEIRS', db)).toEqual({ fromMe: false })
    expect(messageIn(CHAT, 'BBBB2222-MINE', db)).toEqual({ fromMe: true })
    expect(messageIn(CHAT, 'CCCC3333-ELSEWHERE', db)).toBeNull()
    expect(messageIn(OTHER, 'AAAA1111-THEIRS', db)).toBeNull()
  })

  test('react sends a tapback for a message in this chat', async () => {
    const seen = answerNext({ ok: true, detail: 'reacted' })
    expect(await react(CHAT, { message_id: 'AAAA1111-THEIRS', reaction: 'Love' }, { dir, db })).toMatch(/Reacted with love/)
    expect(await seen).toEqual({ action: 'tapback', chat: CHAT, message: 'AAAA1111-THEIRS', kind: 'love' })
    const gone = answerNext({ ok: true, detail: 'reacted' })
    expect(await react(CHAT, { message_id: 'AAAA1111-THEIRS', reaction: 'love', remove: true }, { dir, db })).toMatch(/Removed/)
    expect(await gone).toMatchObject({ kind: 'love', remove: true })
  })

  test('react refuses before anything reaches Messages', async () => {
    const no = (args: Record<string, unknown>) => react(CHAT, args, { dir, db })
    await expect(no({ message_id: 'AAAA1111-THEIRS', reaction: 'wave' })).rejects.toThrow(/reaction must be one of/)
    await expect(no({ message_id: 'CCCC3333-ELSEWHERE', reaction: 'love' })).rejects.toThrow(/isn't in this conversation/)
    await expect(no({ message_id: 'BBBB2222-MINE', reaction: 'love' })).rejects.toThrow(/your own messages/)
    await expect(no({ message_id: '"; DROP', reaction: 'love' })).rejects.toThrow(/message_id must be/)
    await expect(react(undefined, { message_id: 'AAAA1111-THEIRS', reaction: 'love' }, { dir, db })).rejects.toThrow(/no chat/)
    expect(readdirSync(dir)).toEqual([])
  })

  test('reply_to sends the text onto that message, and tells Hal not to send it twice', async () => {
    const seen = answerNext({ ok: true, detail: 'sent' })
    expect(await replyTo(CHAT, { message_id: 'AAAA1111-THEIRS', text: '  7pm works  ' }, { dir, db })).toMatch(/do not also send it with reply/)
    expect(await seen).toEqual({ action: 'reply', chat: CHAT, message: 'AAAA1111-THEIRS', text: '7pm works' })
    await expect(replyTo(CHAT, { message_id: 'AAAA1111-THEIRS', text: ' ' }, { dir, db })).rejects.toThrow(/text is required/)
    await expect(replyTo(CHAT, { message_id: 'AAAA1111-THEIRS', text: 'x'.repeat(4001) }, { dir, db })).rejects.toThrow(/too long/)
    await expect(replyTo(CHAT, { message_id: 'CCCC3333-ELSEWHERE', text: 'hi' }, { dir, db })).rejects.toThrow(/isn't in this conversation/)
  })
})

describe('switching the helper on', () => {
  test('off by default: no react or reply_to, and the prompt says he cannot react', async () => {
    const skills = await loadSkills()
    expect(config().messagesHelper).toEqual({ enabled: false })
    expect(activeSkills(skills, config()).map(s => s.name)).not.toContain('react')
    expect(templateVars(config(), '/b').REACT_LINE).toBe("You can't react, edit, or thread messages.")
  })

  test('on: both tools exist and the prompt says so', async () => {
    const on = validateConfig({ ...TEST_CONFIG, messagesHelper: { enabled: true } })
    const names = activeSkills(await loadSkills(), on).map(s => s.name)
    expect(names).toEqual(expect.arrayContaining(['react', 'reply_to']))
    expect(templateVars(on, '/b').REACT_LINE).toMatch(/`react`.*`reply_to`/)
    expect(() => validateConfig({ ...TEST_CONFIG, messagesHelper: { enabled: 'yes' } })).toThrow(/messagesHelper\.enabled/)
  })
})
