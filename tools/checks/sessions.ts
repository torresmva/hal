// Hal's own health: chat sessions, failed or unanswered texts, Claude login, plan usage.
import { spawnSync } from 'child_process'
import { existsSync, mkdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { LOGS_DIR, slugOf, STATE_DIR } from '../config.ts'
import { readAccess } from '../lib.ts'
import { HOUR, run, screenList, screenRunning } from './helpers.ts'
import type { Check } from './types.ts'

const SCREEN_DIR = join(STATE_DIR, 'monitor-screens')
const STUCK = /hit your .*limit|usage limit reached|limit reached|please run \/login|not logged in|invalid api key|API Error|authentication_error|OAuth token|Autocompact is thrashing|out of usage credits/i

export default [
  {
    name: 'sessions',
    order: 70,
    run({ now, state, db, alert }) {
      mkdirSync(SCREEN_DIR, { recursive: true })
      state.missing ??= {}
      const access = readAccess()
      const guids = new Set(Object.keys(access.groups))
      const q = db.query<{ guid: string }, [string]>(`SELECT guid FROM chat WHERE style = 45 AND guid LIKE 'iMessage;%' AND LOWER(chat_identifier) = ?`)
      for (const h of access.allowFrom) for (const { guid } of q.all(h.toLowerCase())) guids.add(guid)
      const listing = screenList()
      for (const name of [...guids].map(g => 'hal-chat-' + slugOf(g))) {
        if (screenRunning(listing, name)) {
          delete state.missing[name]
          // Look for usage-limit and login problems on the session's screen.
          const file = join(SCREEN_DIR, name + '.txt')
          run('/usr/bin/screen', '-S', name, '-p', '0', '-X', 'hardcopy', file)
          try {
            if (existsSync(file) && now - statSync(file).mtimeMs < 60_000) {
              const tail = readFileSync(file, 'latin1').split('\n').filter(l => l.trim()).slice(-8).join(' ')
              if (STUCK.test(tail)) alert(`screen-${name}`, `${name} looks stuck on an error: "${tail.slice(-160).trim()}"`, 2 * HOUR)
            }
          } catch {}
        } else {
          state.missing[name] ??= now
          if (now - state.missing[name] > 2 * 60_000) alert(`missing-${name}`, `${name} has been down for over 2 minutes.`, HOUR)
        }
      }
      if (!listing.includes('.halbot')) alert('halbot', `my main session is gone.`, HOUR)
      if (spawnSync('/usr/bin/pgrep', ['-xq', 'Messages']).status !== 0) alert('messages', `Messages isn't running.`, HOUR)
      try {
        const recent = readFileSync(join(LOGS_DIR, 'restarts.log'), 'utf8').split('\n').slice(-40).filter(l => {
          const t = Date.parse(l.slice(0, 19).replace(' ', 'T'))
          return t && now - t < 10 * 60_000
        })
        if (recent.length >= 6) alert('crash-loop', `sessions restarted ${recent.length} times in 10 minutes, so something's crash-looping.`, HOUR)
      } catch {}
    },
  },
  {
    name: 'messages',
    order: 80,
    run({ state, db, text, alert }) {
      // Sends that Messages marked as failed.
      const failed = db
        .query<{ rowid: number }, [number]>(`SELECT ROWID AS rowid FROM message WHERE is_from_me = 1 AND error != 0 AND ROWID > ? ORDER BY ROWID DESC LIMIT 1`)
        .get(state.lastErrorRow ?? 0)
      if (failed) {
        if (state.lastErrorRow) alert('send-failed', `a text I sent failed to deliver. Check Messages on this Mac.`, HOUR)
        state.lastErrorRow = failed.rowid
      }
      // A DM still waiting for an answer after 10 minutes.
      const waiting = db
        .query<{ rowid: number; who: string }, []>(
          `SELECT m.ROWID AS rowid, h.id AS who
           FROM message m
           JOIN handle h ON h.ROWID = m.handle_id
           JOIN chat_message_join j ON j.message_id = m.ROWID
           JOIN chat c ON c.ROWID = j.chat_id
           WHERE c.style = 45 AND m.is_from_me = 0 AND m.service = 'iMessage'
             AND m.date / 1000000000 + 978307200 BETWEEN unixepoch() - 3600 AND unixepoch() - 600
             AND COALESCE(m.text, '') NOT LIKE 'approve %' AND COALESCE(m.text, '') NOT LIKE 'deny %'
             AND COALESCE(m.text, '') NOT LIKE 'remove %'
             AND COALESCE(m.text, '') NOT LIKE 'hal-probe %'
             -- a tapback is not a text waiting for an answer
             AND COALESCE(m.associated_message_type, 0) = 0
             AND NOT EXISTS (
               SELECT 1 FROM message r JOIN chat_message_join rj ON rj.message_id = r.ROWID
               WHERE rj.chat_id = c.ROWID AND r.is_from_me = 1 AND r.ROWID > m.ROWID)
           ORDER BY m.ROWID DESC LIMIT 1`,
        )
        .get()
      if (waiting && waiting.rowid > (state.answeredAlerts ?? 0)) {
        state.answeredAlerts = waiting.rowid
        if (readAccess().allowFrom.some(h => h.toLowerCase() === waiting.who.toLowerCase())) {
          text(`a DM has been waiting over 10 minutes for an answer, so a session may be stuck.`)
        }
      }
    },
  },
  {
    // Texts the admin if Claude logs out, and again when it's back.
    name: 'login',
    order: 110,
    run({ now, state, log, text }) {
      if (now - (state.lastLoginCheck ?? 0) < 2 * 60_000) return
      state.lastLoginCheck = now
      const res = spawnSync('claude', ['auth', 'status'], { encoding: 'utf8', timeout: 30_000 })
      let loggedIn: boolean
      try {
        loggedIn = Boolean(JSON.parse(res.stdout).loggedIn)
      } catch {
        log(`login check gave no answer: ${res.stderr?.slice(0, 120)}`)
        return
      }
      if (!loggedIn && state.loggedIn !== false) {
        text(`Claude is LOGGED OUT, so none of my sessions can respond. Run claude at this Mac and use /login. My texts may stop until you do.`)
      } else if (loggedIn && state.loggedIn === false) {
        text(`Claude is logged back in.`)
      }
      state.loggedIn = loggedIn
    },
  },
  {
    // Warns as plan usage climbs. Each level fires once per usage window.
    name: 'plan',
    order: 120,
    run({ state, text }) {
      let plan: any
      try { plan = JSON.parse(readFileSync(join(STATE_DIR, 'usage', 'plan.json'), 'utf8')) } catch { return }
      state.planAlerts ??= {}
      const levels: [string, string, { used_percentage: number; resets_at: number } | undefined, number[]][] = [
        ['5h', '5-hour', plan.five_hour, [80, 95]],
        ['7d', '7-day', plan.seven_day, [75, 90]],
      ]
      for (const [key, name, window, marks] of levels) {
        if (!window) continue
        const hit = marks.filter(m => window.used_percentage >= m).pop()
        if (!hit) continue
        const id = `${key}-${window.resets_at}-${hit}`
        if (state.planAlerts[key] === id) continue
        state.planAlerts[key] = id
        const reset = new Date(window.resets_at * 1000).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })
        text(`your Claude plan is at ${Math.round(window.used_percentage)}% of its ${name} limit, counting all your use, and resets ${reset}. I'll stop responding if it runs out.`)
      }
    },
  },
] satisfies Check[]
