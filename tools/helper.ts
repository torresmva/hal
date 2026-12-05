// How Hal's tools ask the helper inside Messages (helper/hal-helper.m) to do
// something: a small JSON file goes into its commands folder, and its answer comes
// back as a file next to it. Nothing here runs a command or touches Messages
// directly.
import { Database } from 'bun:sqlite'
import { randomBytes } from 'crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { CHAT_DB, HELPER_DIR } from './config.ts'

export const TAPBACKS = ['love', 'like', 'dislike', 'laugh', 'emphasize', 'question'] as const
const WAIT_MS = Number(process.env.HAL_HELPER_WAIT_MS ?? 8000)
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

type Command =
  | { action: 'read'; chat: string }
  | { action: 'tapback'; chat: string; message: string; kind: (typeof TAPBACKS)[number]; remove?: boolean }
  | { action: 'reply'; chat: string; message: string; text: string }

// Hands one command to the helper and waits for its answer.
export async function helperCommand(cmd: Command, dir = join(HELPER_DIR, 'commands')): Promise<string> {
  if (!existsSync(dir)) throw new Error("Messages isn't running with Hal's helper, so this isn't available right now")
  const id = `${Date.now()}-${randomBytes(4).toString('hex')}`
  const out = join(dir, `${id}.out`)
  // Written under another name first: the helper must never read half a file.
  writeFileSync(join(dir, `.${id}`), JSON.stringify(cmd))
  renameSync(join(dir, `.${id}`), join(dir, `${id}.json`))
  for (let waited = 0; waited < WAIT_MS; waited += 100) {
    if (existsSync(out)) {
      const answer = JSON.parse(readFileSync(out, 'utf8')) as { ok: boolean; detail: string }
      rmSync(out, { force: true })
      if (!answer.ok) throw new Error(answer.detail || 'Messages refused')
      return answer.detail
    }
    await sleep(100)
  }
  // Take the command back so it can't run after we've said it failed.
  rmSync(join(dir, `${id}.json`), { force: true })
  throw new Error("Messages didn't answer, so nothing was sent. Its helper may not be loaded")
}

// A message's place in this chat, from Messages' own database: a chat session may
// only react or reply to messages in its own conversation.
export function messageIn(chatGuid: string, messageGuid: string, dbPath = CHAT_DB): { fromMe: boolean } | null {
  const db = new Database(dbPath, { readonly: true })
  try {
    const row = db
      .query<{ is_from_me: number }, [string, string]>(
        `SELECT m.is_from_me FROM message m
         JOIN chat_message_join j ON j.message_id = m.ROWID
         JOIN chat c ON c.ROWID = j.chat_id
         WHERE m.guid = ? AND c.guid = ? LIMIT 1`,
      )
      .get(messageGuid, chatGuid)
    return row ? { fromMe: row.is_from_me === 1 } : null
  } finally {
    db.close()
  }
}

function target(chatGuid: string | undefined, raw: unknown, dbPath?: string): { chat: string; message: string; fromMe: boolean } {
  if (!chatGuid) throw new Error('this session has no chat')
  const message = String(raw ?? '').trim()
  if (!/^[A-Za-z0-9-]{8,80}$/.test(message)) throw new Error('message_id must be the message_id from a message tag in this chat')
  const found = messageIn(chatGuid, message, dbPath)
  if (!found) throw new Error("that message isn't in this conversation")
  return { chat: chatGuid, message, fromMe: found.fromMe }
}

export async function react(chatGuid: string | undefined, args: Record<string, unknown>, deps: { dir?: string; db?: string } = {}): Promise<string> {
  const kind = String(args.reaction ?? '').toLowerCase() as (typeof TAPBACKS)[number]
  if (!TAPBACKS.includes(kind)) throw new Error(`reaction must be one of: ${TAPBACKS.join(', ')}`)
  const t = target(chatGuid, args.message_id, deps.db)
  if (t.fromMe) throw new Error("that's one of your own messages; react to theirs")
  const remove = args.remove === true
  await helperCommand({ action: 'tapback', chat: t.chat, message: t.message, kind, ...(remove ? { remove } : {}) }, deps.dir)
  return remove ? `Removed your ${kind} reaction.` : `Reacted with ${kind}. They can see it; no reply is needed unless you have something to add.`
}

export async function replyTo(chatGuid: string | undefined, args: Record<string, unknown>, deps: { dir?: string; db?: string } = {}): Promise<string> {
  const text = String(args.text ?? '').trim()
  if (!text) throw new Error('text is required')
  if (text.length > 4000) throw new Error('that reply is too long; 4000 characters at most')
  const t = target(chatGuid, args.message_id, deps.db)
  await helperCommand({ action: 'reply', chat: t.chat, message: t.message, text }, deps.dir)
  return 'Sent as a reply to that message. This was your answer; do not also send it with reply.'
}
