// Wakes a chat session when a timed item in its checkins.md is due (tag format in
// tasks.ts). Checking costs nothing; a session is only woken when something is
// due. The prompt names just the tags, never the item text, because the text came
// from chat members and terminal input carries more weight than a file Hal reads.
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { CHATS_DIR } from '../config.ts'
import { dueTasks, pruneFired } from '../tasks.ts'
import { screenList, screenRunning, typeInto } from './helpers.ts'
import type { Check } from './types.ts'

export default {
  name: 'checkins',
  order: 140,
  run({ now, state, log }) {
    state.firedTasks ??= {}
    pruneFired(state.firedTasks, now)
    if (!existsSync(CHATS_DIR)) return
    const listing = screenList()
    for (const slug of readdirSync(CHATS_DIR)) {
      const name = 'hal-chat-' + slug
      if (!screenRunning(listing, name)) continue
      let lines: string[]
      try { lines = readFileSync(join(CHATS_DIR, slug, 'checkins.md'), 'utf8').split('\n') } catch { continue }
      const due = dueTasks(slug, lines, now, state.firedTasks)
      if (!due.length) continue
      const stamp = new Date(now).toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      typeInto(name, `Scheduled task check, ${stamp}. Due now in checkins.md: ${due.join(', ')}. Read checkins.md and handle each of those items that isn't already done for this time, marking it done in the file first.`)
      log(`tasks due in ${name}: ${due.join(', ')}`)
    }
  },
} satisfies Check
