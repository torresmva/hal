// Wakes a chat session when one of its web watches is due (watches.ts). Like
// check-ins, checking costs nothing and a session is only woken when something is
// due. The prompt names just the watch ids, which this code made up, never the
// watch's name or page, because those came from chat members.
import { existsSync, readdirSync } from 'fs'
import { join } from 'path'
import { CHATS_DIR } from '../config.ts'
import { dueWatches } from '../watches.ts'
import { screenList, screenRunning, typeInto } from './helpers.ts'
import type { Check } from './types.ts'

export default {
  name: 'watches',
  order: 141, // right after check-ins, sharing their fired list
  run({ now, state, log }) {
    state.firedTasks ??= {}
    if (!existsSync(CHATS_DIR)) return
    const listing = screenList()
    for (const slug of readdirSync(CHATS_DIR)) {
      const name = 'hal-chat-' + slug
      if (!screenRunning(listing, name)) continue
      let due: string[]
      try { due = dueWatches(join(CHATS_DIR, slug), slug, now, state.firedTasks) } catch (err) { log(`watch error in ${name}: ${err}`); continue }
      if (!due.length) continue
      const stamp = new Date(now).toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      typeInto(name, `Scheduled watch check, ${stamp}. Due now: ${due.join(', ')}. Call list_watches, read each of those pages, and report what you find with record_watch. Text only when it says something changed.`)
      log(`watches due in ${name}: ${due.join(', ')}`)
    }
  },
} satisfies Check
