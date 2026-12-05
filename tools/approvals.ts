#!/usr/bin/env bun
// Approval watcher. Texts the admin when an unapproved person or group reaches Hal,
// and applies their "approve", "deny", and "remove" texts. This is plain code on
// purpose: no AI reads these commands, so nothing in a message can talk its way
// onto the list.
import { Database } from 'bun:sqlite'
import { randomBytes } from 'crypto'
import { appendFileSync, readdirSync, readFileSync, rmSync } from 'fs'
import { join } from 'path'
import { CHAT_DB, config, isAdminHandle, MEMORY_DIR, STATE_DIR } from './config.ts'
import {
  ACCESS_FILE,
  addContact,
  CARD,
  normalizeHandle,
  readAccess,
  sendFile,
  sendText,
  sendToChat,
  singleInstance,
  writeJsonAtomic,
} from './lib.ts'
import { bodyOf, mentionsBot, parseAdminCommand } from './messages.ts'

const cfg = config()
const ADMIN_TARGET = cfg.admin.phone
const HAL_ADDRESSES = new Set([cfg.bot.appleId])
const MAX_PENDING = 20

const STATE_FILE = process.env.HAL_APPROVAL_STATE ?? join(STATE_DIR, 'approvals.json')
const FAMILY_FILE = process.env.HAL_FAMILY_FILE ?? join(MEMORY_DIR, 'family.md')
const ONCE = process.env.HAL_ONCE === 'true'
const PROPOSALS_DIR = join(STATE_DIR, 'proposals')

type Pending = {
  kind: 'dm' | 'group' | 'proposal'
  id: string
  chatGuid: string
  createdAt: string
  file?: string
  text?: string
}
type State = { watermark: number; pending: Record<string, Pending>; denied: string[] }

if (!ONCE) singleInstance('approvals')
const db = new Database(CHAT_DB, { readonly: true })

type Row = {
  rowid: number
  text: string | null
  attributedBody: Uint8Array | null
  has_attachments: number
  service: string | null
  is_from_me: number
  handle_id: string | null
  chat_guid: string | null
  chat_style: number | null
  chat_name: string | null
}

const qPoll = db.query<Row, [number]>(`
  SELECT m.ROWID AS rowid, m.text, m.attributedBody, m.cache_has_attachments AS has_attachments,
         m.service, m.is_from_me, h.id AS handle_id, c.guid AS chat_guid, c.style AS chat_style,
         c.display_name AS chat_name
  FROM message m
  JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
  JOIN chat c ON c.ROWID = cmj.chat_id
  LEFT JOIN handle h ON h.ROWID = m.handle_id
  WHERE m.ROWID > ?
  ORDER BY m.ROWID ASC
`)

function loadState(): State {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8')) as State
  } catch {
    const row = db.query<{ max: number | null }, []>('SELECT MAX(ROWID) AS max FROM message').get()
    return { watermark: row?.max ?? 0, pending: {}, denied: [] }
  }
}

const state = loadState()
const saveState = () => writeJsonAtomic(STATE_FILE, state)
const log = (line: string) => process.stdout.write(`${new Date().toISOString()} ${line}\n`)

function tellAdmin(text: string): void {
  try {
    sendText(ADMIN_TARGET, text)
  } catch (err) {
    log(`could not text admin: ${err}`)
  }
}

function saveAccess(mutate: (a: ReturnType<typeof readAccess>) => void): void {
  const access = readAccess()
  mutate(access)
  writeJsonAtomic(ACCESS_FILE, access)
}

function approve(code: string, name: string): void {
  const p = state.pending[code]
  if (!p) return tellAdmin(`I don't have a pending request with code ${code}.`)

  if (p.kind === 'proposal') {
    const target = join(MEMORY_DIR, p.file === 'identity' ? 'identity.md' : 'shared.md')
    appendFileSync(target, `- ${p.text}\n`)
    delete state.pending[code]
    saveState()
    return tellAdmin(`Added to ${p.file}.`)
  }

  if (p.kind === 'group') {
    saveAccess(a => { a.groups[p.id] = { requireMention: false, allowFrom: [] } })
    delete state.pending[code]
    saveState()
    try {
      sendToChat(p.chatGuid, "HI EVERYONE!! It's Hal, your new trash panda 🦝 So happy to be here. What'd I miss?")
    } catch (err) {
      log(`group hello failed: ${err}`)
    }
    return tellAdmin(`Group approved. I'm in the conversation there now and can see every message.`)
  }

  saveAccess(a => { if (!a.allowFrom.includes(p.id)) a.allowFrom.push(p.id) })
  delete state.pending[code]
  saveState()

  const notes: string[] = [`${name || p.id} is approved.`]
  if (name) {
    const [first, ...rest] = name.split(/\s+/)
    const isEmail = p.id.includes('@')
    try {
      notes.push(`${addContact(first!, rest.join(' '), isEmail ? undefined : p.id, isEmail ? p.id : undefined)}.`)
    } catch (err) {
      notes.push(`I couldn't save the contact: ${err instanceof Error ? err.message : err}`)
    }
    try {
      appendFileSync(FAMILY_FILE, `- ${name}, ${p.id}, adult\n`)
    } catch (err) {
      log(`family note failed: ${err}`)
    }
  } else {
    notes.push('No name given, so I did not add a contact.')
  }
  try {
    sendText(p.id, "Hey, it's Hal! You're all set. Here's my card, tap it to save me. Text me anytime.")
    sendFile(p.id, CARD)
    notes.push('I sent them a hello and my card.')
  } catch (err) {
    notes.push(`I couldn't text them: ${err instanceof Error ? err.message : err}`)
  }
  tellAdmin(notes.join(' '))
}

function deny(code: string): void {
  const p = state.pending[code]
  if (!p) return tellAdmin(`I don't have a pending request with code ${code}.`)
  delete state.pending[code]
  if (p.kind === 'proposal') {
    saveState()
    return tellAdmin(`Okay, I won't add that.`)
  }
  state.denied.push(p.id)
  saveState()
  tellAdmin(`Denied. I'll ignore them from now on.`)
}

function remove(raw: string): void {
  let handle: string
  try {
    handle = normalizeHandle(raw)
  } catch {
    return tellAdmin(`That doesn't look like a phone number or email: ${raw}`)
  }
  if (isAdminHandle(handle)) return tellAdmin(`I won't remove an admin by text.`)
  const before = readAccess().allowFrom.length
  saveAccess(a => { a.allowFrom = a.allowFrom.filter(h => h.toLowerCase() !== handle.toLowerCase()) })
  if (readAccess().allowFrom.length === before) return tellAdmin(`${handle} wasn't approved.`)
  state.denied.push(handle)
  saveState()
  tellAdmin(`Removed ${handle}. I'll ignore them from now on.`)
}

// Returns true if this was an admin command.
function handleAdminCommand(text: string): boolean {
  const cmd = parseAdminCommand(text)
  if (!cmd) return false
  if (cmd.kind === 'approve') approve(cmd.code, cmd.name)
  else if (cmd.kind === 'deny') deny(cmd.code)
  else remove(cmd.handle)
  return true
}

function requestApproval(kind: 'dm' | 'group', id: string, r: Row, text: string): void {
  if (state.denied.some(d => d.toLowerCase() === id.toLowerCase())) return
  if (Object.values(state.pending).some(p => p.id.toLowerCase() === id.toLowerCase())) return
  if (Object.keys(state.pending).length >= MAX_PENDING) {
    log(`pending list full, ignoring ${id}`)
    return
  }
  const code = randomBytes(3).toString('hex')
  state.pending[code] = { kind, id, chatGuid: r.chat_guid!, createdAt: new Date().toISOString() }
  saveState()
  const body = text.replace(/￼/g, '').trim().slice(0, 200) || '(attachment)'
  const who = kind === 'dm'
    ? `${id} texted me`
    : `${r.handle_id} mentioned me in the group${r.chat_name ? ` "${r.chat_name}"` : ''}`
  const name = kind === 'dm' ? ' Their Name' : ''
  tellAdmin(`New request: ${who}:\n"${body}"\n\nReply "approve ${code}${name}" or "deny ${code}".`)
}

function handleRow(r: Row): void {
  // Only iMessage senders are authenticated by Apple. SMS can be forged.
  if (r.service !== 'iMessage' || r.is_from_me || !r.handle_id || !r.chat_guid) return
  const sender = r.handle_id
  const senderKey = sender.toLowerCase()
  if (HAL_ADDRESSES.has(senderKey)) return
  const text = bodyOf(r)
  if (!text.trim() && !r.has_attachments) return
  const isDm = r.chat_style === 45
  const isGroup = r.chat_style === 43

  if (isDm && isAdminHandle(senderKey)) {
    handleAdminCommand(text)
    return
  }
  const access = readAccess()
  if (isDm) {
    if (!access.allowFrom.some(h => h.toLowerCase() === senderKey)) requestApproval('dm', sender, r, text)
    return
  }
  if (isGroup && !access.groups[r.chat_guid] && mentionsBot(text, access.mentionPatterns)) {
    requestApproval('group', r.chat_guid, r, text)
  }
}

// Proposals are files dropped by Hal's sessions. Only the admin's text can apply them.
function checkProposals(): void {
  let files: string[]
  try {
    files = readdirSync(PROPOSALS_DIR).filter(f => f.endsWith('.json'))
  } catch {
    return
  }
  for (const f of files) {
    const path = join(PROPOSALS_DIR, f)
    try {
      const { code, file, text } = JSON.parse(readFileSync(path, 'utf8')) as { code: string; file: string; text: string }
      state.pending[code] = { kind: 'proposal', id: code, chatGuid: '', createdAt: new Date().toISOString(), file, text }
      saveState()
      tellAdmin(`Can I add this to my ${file === 'identity' ? 'identity' : 'shared family notes'}?\n"${text}"\n\nReply "approve ${code}" or "deny ${code}".`)
    } catch (err) {
      log(`bad proposal ${f}: ${err}`)
    }
    rmSync(path, { force: true })
  }
}

function poll(): void {
  checkProposals()
  for (const r of qPoll.all(state.watermark)) {
    state.watermark = r.rowid
    saveState()
    try {
      handleRow(r)
    } catch (err) {
      log(`error on message ${r.rowid}: ${err}`)
    }
  }
}

saveState()
log(`watching from message ${state.watermark}`)
poll()
if (!ONCE) setInterval(poll, 2000)
