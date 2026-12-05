#!/usr/bin/env bun
// PreToolUse hook for the Gmail tools that send mail (send_message, reply, forward).
// Gmail here means Hal's own account, connected through claude.ai; the risk is a
// prompt injection (a web page, an email) getting Hal to send spam. So every send
// needs a one-time code, texted into the requesting chat, that a human replies with.
//
// First call: block, text the chat "reply 123456 to approve <summary>".
// Retry with identical arguments: allowed only if chat.db holds an INCOMING text
// (is_from_me = 0) from an approver, newer than the code, containing the code.
// Hal can see the code in chat history but can't make a text arrive from someone
// else's number. Codes expire in 5 minutes, work once, and bind to the exact email.
// Chats and their approvers come from config.gmail.chats.
// Fails closed: any error blocks the send.
import { Database } from 'bun:sqlite'
import { createHash, randomInt } from 'crypto'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { CHAT_DB, LOGS_DIR, STATE_DIR } from './config'
import { canonical, summary } from './gmail'
import { sendToChat, writeJsonAtomic } from './lib'
import { gmailApprovers } from './policy'

const TTL = 5 * 60
const STATE = join(STATE_DIR, 'gmail-approvals.json')
const LOG = join(LOGS_DIR, 'gmail-guard.log')

type Pending = { code: string; issued: number; chat: string; afterRowid: number }

function log(line: string) {
  try { Bun.write(Bun.file(LOG), (existsSync(LOG) ? readFileSync(LOG, 'utf8') : '') + `${new Date().toISOString()} ${line}\n`) } catch {}
}
function block(reason: string): never {
  process.stderr.write(`Blocked: ${reason}\n`)
  process.exit(2)
}

try {
  const input = JSON.parse(await Bun.stdin.text()) as { tool_name?: string; tool_input?: Record<string, any> }
  const tool = input.tool_name ?? ''
  const args = input.tool_input ?? {}
  const chat = process.env.HAL_CHAT_GUID ?? ''
  const approvers = gmailApprovers(chat)
  if (!approvers) block('sending email is not allowed from this chat.')

  const fp = createHash('sha256').update(JSON.stringify([tool, chat, canonical(args)])).digest('hex')
  const now = Math.floor(Date.now() / 1000)
  const all: Record<string, Pending> = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {}
  for (const [k, p] of Object.entries(all)) if (now - p.issued > TTL) delete all[k]

  const db = new Database(CHAT_DB, { readonly: true })
  const pending = all[fp]
  if (pending) {
    const ph = approvers.map(() => '?').join(',')
    const row = db
      .query<{ rowid: number }, any[]>(
        `SELECT m.ROWID AS rowid FROM message m
         JOIN chat_message_join j ON j.message_id = m.ROWID
         JOIN chat c ON c.ROWID = j.chat_id
         JOIN handle h ON h.ROWID = m.handle_id
         WHERE c.guid = ? AND m.is_from_me = 0 AND m.ROWID > ?
           AND h.id IN (${ph}) AND m.text LIKE ?
         LIMIT 1`,
      )
      .get(chat, pending.afterRowid, ...approvers, `%${pending.code}%`)
    if (row) {
      delete all[fp]
      writeJsonAtomic(STATE, all)
      log(`approved ${tool} in ${chat}`)
      process.exit(0)
    }
    writeJsonAtomic(STATE, all)
    block(`still waiting for a human to reply with the approval code texted to this chat (expires ${Math.max(0, TTL - (now - pending.issued))}s from now). Do not guess or repeat the code yourself. Once they reply, call this tool again with exactly the same arguments.`)
  }

  const maxRow = db.query<{ r: number }, []>('SELECT MAX(ROWID) AS r FROM message').get()?.r ?? 0
  const code = String(randomInt(100000, 1000000))
  all[fp] = { code, issued: now, chat, afterRowid: maxRow }
  writeJsonAtomic(STATE, all)
  sendToChat(chat, `🔐 Hal wants to send ${summary(tool, args)}.\nReply ${code} within 5 minutes to approve. Ignore this to cancel.`)
  log(`code issued for ${tool} in ${chat}`)
  block('an approval code was just texted to this chat. Tell them what you want to send and wait for a human to reply with the code; do not repeat or guess it. Then call this tool again with exactly the same arguments. If any argument changes, a new code is needed.')
} catch (err) {
  block(`gmail guard error (${err}); the email was not sent.`)
}
