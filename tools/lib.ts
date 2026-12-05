// Shared by Hal's contact tools and the approval watcher. All values reach
// AppleScript through argv, so message text can't inject script.
import { spawnSync } from 'child_process'
import { randomUUID } from 'crypto'
import { copyFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { basename, dirname, join } from 'path'
import { HAL_DIR, HOME, STATE_DIR } from './config.ts'

export { HOME }
export const DRY_RUN = process.env.HAL_DRY_RUN === 'true'
export const CARD = join(HAL_DIR, 'contact', 'hal.vcf')
export const ACCESS_FILE =
  process.env.HAL_ACCESS_FILE ?? join(HOME, '.claude', 'channels', 'imessage', 'access.json')

export type Access = {
  dmPolicy?: string
  allowFrom: string[]
  groups: Record<string, { requireMention: boolean; allowFrom: string[] }>
  pending?: Record<string, unknown>
  mentionPatterns?: string[]
  [key: string]: unknown
}

export function readAccess(): Access {
  const parsed = JSON.parse(readFileSync(ACCESS_FILE, 'utf8')) as Partial<Access>
  return { ...parsed, allowFrom: parsed.allowFrom ?? [], groups: parsed.groups ?? {} }
}

export function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, path)
}

function osa(script: string, ...args: string[]): string {
  const res = spawnSync('osascript', ['-', ...args], { input: script, encoding: 'utf8', timeout: 30000 })
  if (res.status !== 0) throw new Error(res.stderr.trim() || `osascript exit ${res.status}`)
  return res.stdout.trim()
}

export function normalizePhone(raw: string): string {
  const compact = raw.replace(/[\s().-]/g, '')
  const digits = compact.replace(/^\+/, '')
  if (!/^\d+$/.test(digits)) throw new Error(`not a phone number: ${raw}`)
  if (compact.startsWith('+') && digits.length >= 8 && digits.length <= 15) return compact
  if (digits.length === 10) return `+1${digits}`
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`
  throw new Error(`phone number needs a country code: ${raw}`)
}

export function normalizeEmail(raw: string): string {
  const email = raw.trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`not an email address: ${raw}`)
  return email
}

export const normalizeHandle = (raw: string) =>
  raw.includes('@') ? normalizeEmail(raw) : normalizePhone(raw)

const LIST_SCRIPT = `on run argv
  set out to {}
  tell application "Contacts"
    repeat with p in (get people)
      set n to name of p
      repeat with ph in (get phones of p)
        set end of out to n & tab & (get value of ph)
      end repeat
      repeat with em in (get emails of p)
        set end of out to n & tab & (get value of em)
      end repeat
    end repeat
  end tell
  set AppleScript's text item delimiters to linefeed
  return out as text
end run`

const ADD_SCRIPT = `on run argv
  tell application "Contacts"
    set p to make new person with properties {first name:(item 1 of argv), last name:(item 2 of argv)}
    if (item 3 of argv) is not "" then make new phone at end of phones of p with properties {label:"mobile", value:(item 3 of argv)}
    if (item 4 of argv) is not "" then make new email at end of emails of p with properties {label:"home", value:(item 4 of argv)}
    save
  end tell
end run`

const SEND_TEXT_SCRIPT = `on run argv
  tell application "Messages"
    set svc to 1st account whose service type = iMessage
    send (item 1 of argv) to participant (item 2 of argv) of svc
  end tell
end run`

const SEND_FILE_SCRIPT = `on run argv
  set f to (POSIX file (item 1 of argv)) as alias
  tell application "Messages"
    set svc to 1st account whose service type = iMessage
    send f to participant (item 2 of argv) of svc
  end tell
end run`

const SEND_CHAT_TEXT_SCRIPT = `on run argv
  tell application "Messages" to send (item 1 of argv) to chat id (item 2 of argv)
end run`

function findExisting(handles: string[]): string | null {
  const wanted = new Set(handles)
  for (const line of osa(LIST_SCRIPT).split('\n')) {
    const [name, value] = line.split('\t')
    if (!name || !value) continue
    try {
      if (wanted.has(normalizeHandle(value))) return name
    } catch {}
  }
  return null
}

export function addContact(firstName: string, lastName: string, phoneRaw?: string, emailRaw?: string): string {
  const first = firstName.trim()
  const last = lastName.trim()
  if (!first) throw new Error('first_name is required')
  const phone = phoneRaw ? normalizePhone(phoneRaw) : ''
  const email = emailRaw ? normalizeEmail(emailRaw) : ''
  if (!phone && !email) throw new Error('a phone or email is required')
  if (DRY_RUN) return `dry run: would add ${first} ${last}`
  const existing = findExisting([phone, email].filter(Boolean))
  if (existing) return `already in Contacts as ${existing}; nothing changed`
  osa(ADD_SCRIPT, first, last, phone, email)
  return `added ${`${first} ${last}`.trim()} to Contacts`
}

export function sendText(handle: string, text: string): void {
  if (DRY_RUN) {
    process.stdout.write(`SEND ${handle}: ${text}\n`)
    return
  }
  osa(SEND_TEXT_SCRIPT, text, handle)
}

export function sendToChat(chatGuid: string, text: string): void {
  if (DRY_RUN) {
    process.stdout.write(`SENDCHAT ${chatGuid}: ${text}\n`)
    return
  }
  try {
    osa(SEND_CHAT_TEXT_SCRIPT, text, chatGuid)
  } catch {
    osa(SEND_CHAT_TEXT_SCRIPT, text, chatGuid.replace(/^[^;]+;/, 'any;'))
  }
}

// Messages leaves files from other folders stuck on "waiting", so send a copy
// from inside its own Attachments folder.
export function sendFile(handle: string, path: string): void {
  if (DRY_RUN) {
    process.stdout.write(`SENDFILE ${handle}: ${path}\n`)
    return
  }
  const dir = join(HOME, 'Library', 'Messages', 'Attachments', 'hal-outgoing', randomUUID())
  mkdirSync(dir, { recursive: true })
  const copy = join(dir, basename(path))
  copyFileSync(path, copy)
  osa(SEND_FILE_SCRIPT, copy, handle)
}

// Stops a second copy of a background program. The wrapper loop retries, so a
// waiting copy takes over only once the first one has gone.
export function singleInstance(name: string): void {
  const file = join(STATE_DIR, `${name}.lock`)
  mkdirSync(dirname(file), { recursive: true })
  try {
    const pid = Number(readFileSync(file, 'utf8').trim())
    if (pid && pid !== process.pid) {
      const res = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' })
      if (res.status === 0 && res.stdout.includes(name)) process.exit(0)
    }
  } catch {}
  writeFileSync(file, String(process.pid))
}
