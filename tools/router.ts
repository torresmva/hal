#!/usr/bin/env bun
// Keeps exactly one Claude screen session running per approved conversation.
import { Database } from 'bun:sqlite'
import { spawnSync } from 'child_process'
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { adminDmGuids, adminNumberDm, CHAT_DB, CHATS_DIR, HAL_DIR, slugOf, STATE_DIR } from './config.ts'
import { readAccess, singleInstance } from './lib.ts'
import { permissionsFor } from './policy.ts'

const ADMIN_DMS = new Set(adminDmGuids())
const ADMIN_NUMBER_DM = adminNumberDm()
const PREFIX = 'hal-chat-'
singleInstance('router')
const db = new Database(CHAT_DB, { readonly: true })

const log = (line: string) => process.stdout.write(`${new Date().toISOString()} ${line}\n`)

function desiredChats(): string[] {
  const access = readAccess()
  const out = new Set(Object.keys(access.groups))
  const q = db.query<{ guid: string }, [string]>(
    `SELECT guid FROM chat WHERE style = 45 AND guid LIKE 'iMessage;%' AND LOWER(chat_identifier) = ?`,
  )
  for (const handle of access.allowFrom) {
    for (const { guid } of q.all(handle.toLowerCase())) out.add(guid)
  }
  return [...out]
}

function runningSessions(): string[] {
  const res = spawnSync('/usr/bin/screen', ['-ls'], { encoding: 'utf8' })
  const names: string[] = []
  for (const m of (res.stdout ?? '').matchAll(/\d+\.(hal-chat-\S+)/g)) names.push(m[1]!)
  return names
}

function prepare(guid: string, slug: string, admin: boolean): void {
  const chatDir = join(CHATS_DIR, slug)
  const stateDir = join(STATE_DIR, 'chats', slug)
  mkdirSync(join(chatDir, 'images'), { recursive: true })
  mkdirSync(stateDir, { recursive: true })
  for (const name of ['notes.md', 'checkins.md']) {
    const file = join(chatDir, name)
    if (!existsSync(file)) writeFileSync(file, '')
  }
  writeFileSync(join(stateDir, 'settings.json'), JSON.stringify({ permissions: permissionsFor(slug, admin) }, null, 2) + '\n')

  // First start: pick up the message that got this chat approved, if it's recent.
  const watermark = join(stateDir, 'watermark')
  if (!existsSync(watermark)) {
    const last = db
      .query<{ rowid: number }, [string]>(
        `SELECT m.ROWID AS rowid FROM message m
         JOIN chat_message_join j ON j.message_id = m.ROWID
         JOIN chat c ON c.ROWID = j.chat_id
         WHERE c.guid = ? AND m.is_from_me = 0
           AND m.date / 1000000000 + 978307200 > unixepoch() - 600
         ORDER BY m.ROWID DESC LIMIT 1`,
      )
      .get(guid)
    const start = last
      ? last.rowid - 1
      : (db.query<{ max: number | null }, []>('SELECT MAX(ROWID) AS max FROM message').get()?.max ?? 0)
    writeFileSync(watermark, String(start))
  }
}

function reconcile(): void {
  const desired = desiredChats()
  const running = new Set(runningSessions())
  const wanted = new Set<string>()
  // One new session per pass (every 5 s). Sessions launched in the same second all
  // run the iMessage plugin's install step at once, and then none of them connects.
  let started = false
  for (const guid of desired) {
    const slug = slugOf(guid)
    const name = PREFIX + slug
    wanted.add(name)
    if (running.has(name) || started) continue
    const admin = ADMIN_DMS.has(guid.toLowerCase()) || ADMIN_DMS.has(guid)
    prepare(guid, slug, admin)
    log(`starting ${name}`)
    spawnSync('/usr/bin/screen', [
      '-U', '-dmS', name, join(HAL_DIR, 'bin', 'hal-chat.sh'), slug, guid, admin ? 'true' : 'false',
      guid === ADMIN_NUMBER_DM ? 'admin' : 'chat',
    ])
    started = true
  }
  for (const name of running) {
    if (!wanted.has(name)) {
      log(`stopping ${name}: no longer approved`)
      spawnSync('/usr/bin/screen', ['-S', name, '-X', 'quit'])
    }
  }
}

log('router started')
function tick(): void {
  try {
    reconcile()
  } catch (err) {
    log(`error: ${err}`)
  }
}
tick()
setInterval(tick, 5000)
