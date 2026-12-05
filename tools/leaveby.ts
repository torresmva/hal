// "Leave by" texts (config.leaveBy): every timed event on the shared calendar that has
// a location gets a text in leaveBy.chat a few minutes (leaveBy.minutesBefore) before
// it's time to leave, using live traffic from home. Requests made with the
// remind_to_leave skill go to the chat that asked. Runs from checks/leaveby.ts.
//
// Plain code, like the morning brief: Hal's sessions aren't involved, and the text is
// built here. Google is asked at most every 20 minutes per event, every 5 once the leave
// time is close, and only for events starting in the next 4 hours.
import { Database } from 'bun:sqlite'
import { occurrences, type Occurrence } from './calendar.ts'
import { CHAT_DB, config, type Config } from './config.ts'
import { readRequests, REQUESTS_FILE, route, type Place, type Route } from './google.ts'
import { sendToChat, writeJsonAtomic } from './lib.ts'
import { sameMembers } from './policy.ts'

const LOOKAHEAD_MS = 4 * 3600_000
const MIN_TRAVEL_S = 5 * 60 // closer than this (or at home): no text

export type Candidate = { key: string; title: string; where: string; destination: Place; start: number; chat: string; requestKey?: string }
export type Estimate = { seconds: number; usualSeconds: number; checked: number }
export type LeaveState = { estimates: Record<string, Estimate>; fired: Record<string, number> }

const fmtTime = (ms: number, tz: string) => new Date(ms).toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' })

// Calendar events worth a text: timed, with a real location.
export function fromCalendar(list: Occurrence[], chat: string): Candidate[] {
  return list
    .filter(o => !o.allDay && (o.location || o.address))
    .map(o => ({
      key: `cal|${o.uid}|${o.start.getTime()}`,
      title: o.title,
      where: o.location || o.address!,
      destination: o.lat && o.lng ? { lat: o.lat, lng: o.lng } : [o.location, o.address].filter(Boolean).join(', '),
      start: o.start.getTime(),
      chat,
    }))
}

// Does this candidate need a fresh traffic lookup now?
export function needsLookup(c: Candidate, est: Estimate | undefined, now: number, beforeMs: number): boolean {
  if (!est) return true
  const close = c.start - est.seconds * 1000 - beforeMs - now < 30 * 60_000
  return now - est.checked > (close ? 5 : 20) * 60_000
}

// The text to send now, if any. Late ones go out too ("leave now") while the event
// hasn't started, so something added at the last minute still gets one.
export function nudgeFor(c: Candidate, est: Estimate | undefined, now: number, beforeMs: number, tz: string): string | null {
  if (!est || est.seconds < MIN_TRAVEL_S || now >= c.start) return null
  const leaveAt = c.start - est.seconds * 1000
  if (now < leaveAt - beforeMs) return null
  const traffic = est.seconds - est.usualSeconds >= 5 * 60 ? ', traffic is heavier than usual' : ''
  const when = now >= leaveAt ? 'Time to leave now' : `Leave by ${fmtTime(leaveAt, tz)}`
  return `🚗 ${when} for ${c.title} at ${fmtTime(c.start, tz)} (${c.where}). About ${Math.round(est.seconds / 60)} min from home${traffic}.`
}

function membersOk(guid: string, expected: string[]): boolean {
  const db = new Database(CHAT_DB, { readonly: true })
  try {
    const ids = db
      .query<{ id: string }, [string]>('SELECT h.id FROM chat c JOIN chat_handle_join j ON j.chat_id = c.ROWID JOIN handle h ON h.ROWID = j.handle_id WHERE c.guid = ?')
      .all(guid)
      .map(r => r.id)
    return sameMembers(ids, expected)
  } finally {
    db.close()
  }
}

export type Deps = {
  now?: number
  cfg?: Config
  list?: (from: Date, to: Date) => Occurrence[]
  lookup?: (d: Place, departAt: Date) => Promise<Route>
  send?: (chat: string, text: string) => void
  members?: (guid: string, expected: string[]) => boolean
}

let running = false

// Called every monitor tick; never overlaps itself.
export async function checkLeaveBy(state: LeaveState, log: (s: string) => void, deps: Deps = {}): Promise<void> {
  if (running) return
  running = true
  try {
    const cfg = deps.cfg ?? config()
    const now = deps.now ?? Date.now()
    const beforeMs = cfg.leaveBy.minutesBefore * 60_000
    const lookup = deps.lookup ?? ((d: Place, at: Date) => route(d, undefined, at))
    const send = deps.send ?? sendToChat
    const members = deps.members ?? membersOk
    const cands: Candidate[] = []
    if (cfg.leaveBy.enabled) {
      try {
        cands.push(...fromCalendar((deps.list ?? occurrences)(new Date(now - 86400_000), new Date(now + LOOKAHEAD_MS + 86400_000)), cfg.leaveBy.chat))
      } catch (err) {
        log(`leave-by: calendar unreadable: ${err}`)
      }
    }
    const requests = readRequests()
    for (const [k, r] of Object.entries(requests)) {
      cands.push({ key: `req|${k}`, title: r.title, where: typeof r.destination === 'string' ? r.destination : 'there', destination: r.destination, start: r.arriveAt, chat: r.chat, requestKey: k })
    }
    for (const c of cands) {
      if (c.start <= now || c.start - now > LOOKAHEAD_MS || state.fired[c.key]) continue
      let est = state.estimates[c.key]
      if (needsLookup(c, est, now, beforeMs)) {
        try {
          const r = await lookup(c.destination, new Date(Math.max(now, c.start - (est ? est.seconds * 1000 : 30 * 60_000))))
          est = state.estimates[c.key] = { seconds: r.seconds, usualSeconds: r.usualSeconds, checked: now }
        } catch (err) {
          log(`leave-by: no route for ${c.key}: ${err}`)
          state.estimates[c.key] = { seconds: 0, usualSeconds: 0, checked: now } // don't retry every tick
          continue
        }
      }
      const text = nudgeFor(c, est, now, beforeMs, cfg.timezone)
      if (!text) continue
      state.fired[c.key] = now
      if ((!c.requestKey || c.chat === cfg.leaveBy.chat) && !members(c.chat, cfg.leaveBy.members)) {
        log(`leave-by: NOT sent, ${c.chat} members are not exactly leaveBy.members (${c.key})`)
        continue
      }
      try {
        send(c.chat, text)
        log(`leave-by: sent ${c.key}`)
      } catch (err) {
        log(`leave-by: send failed for ${c.key}: ${err}`)
      }
      if (c.requestKey) {
        delete requests[c.requestKey]
        writeJsonAtomic(REQUESTS_FILE, requests)
      }
    }
    // Forget anything more than a day old (keys end in the event's start time).
    for (const m of [state.fired, state.estimates] as Record<string, unknown>[]) {
      for (const k of Object.keys(m)) if (Number(k.split('|').pop()) < now - 86400_000) delete m[k]
    }
  } finally {
    running = false
  }
}
