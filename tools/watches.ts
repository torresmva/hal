// Web watches: "tell me if this page changes". Each chat keeps its own list in
// watches.json in its private folder. checks/watches.ts wakes the chat's session at
// each watch's times; Hal reads the page and reports what he found, and this code,
// not Hal's memory, decides whether it changed and keeps the history. A watch with
// an end date stops by itself.
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { writeJsonAtomic } from './lib.ts'

type Seen = { value: string; at: string }
export type Watch = {
  id: string
  name: string
  url: string
  lookFor: string
  times: string[] // "HH:MM", this Mac's local time, every day
  until?: string // last day it runs, YYYY-MM-DD
  created: string
  last?: Seen // the value in effect and when it was first seen
  checked?: string // when a check last succeeded
  failures?: number // failed checks in a row
  history: Seen[] // earlier values, oldest first
}
type WatchFile = { next: number; watches: Watch[] }

const MAX_WATCHES = 20
const MAX_HISTORY = 30
const DAY = 86_400_000
const GRACE = 3 * 3_600_000 // still run a check this late, after an outage

const fileOf = (chatDir: string) => join(chatDir, 'watches.json')
const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const stamp = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const clean = (v: unknown, max: number) => String(v ?? '').replace(/[\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
const comparable = (v: string) => v.toLowerCase().replace(/[\s,]+/g, ' ').replace(/[.!]+$/, '').trim()

function load(chatDir: string): WatchFile {
  try {
    const parsed = JSON.parse(readFileSync(fileOf(chatDir), 'utf8')) as Partial<WatchFile>
    const watches = Array.isArray(parsed.watches) ? parsed.watches : []
    return { next: Number(parsed.next) || watches.length + 1, watches }
  } catch (err) {
    if (existsSync(fileOf(chatDir))) throw new Error(`watches.json could not be read (${err}); tell the admin`)
    return { next: 1, watches: [] }
  }
}

function need(chatDir: string | undefined): string {
  if (!chatDir) throw new Error('this session has no chat folder')
  return chatDir
}

const ended = (w: Watch, now: Date) => !!w.until && localDay(now) > w.until

function parseTimes(raw: unknown): string[] {
  const list = (Array.isArray(raw) ? raw : raw ? [raw] : ['09:00']).map(t => String(t).trim())
  if (!list.length || list.length > 4) throw new Error('give one to four times a day')
  for (const t of list) if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw new Error(`"${t}" is not a time; use 24-hour HH:MM`)
  return [...new Set(list)].sort()
}

function describe(w: Watch, now: Date): string {
  const lines = [
    `${w.id}: ${w.name}${ended(w, now) ? ' (ENDED)' : ''}`,
    `  page: ${w.url}`,
    `  look for: ${w.lookFor}`,
    `  checks daily at ${w.times.join(', ')}${w.until ? `, through ${w.until}` : ', until removed'}`,
    w.last ? `  last value: ${w.last.value} (since ${stamp(w.last.at)}${w.checked ? `, checked ${stamp(w.checked)}` : ''})` : '  last value: none yet',
  ]
  if (w.failures) lines.push(`  failed checks in a row: ${w.failures}`)
  if (w.history.length) lines.push(`  before that: ${w.history.slice(-3).map(h => `${h.value} (${stamp(h.at)})`).join('; ')}`)
  return lines.join('\n')
}

// ---- tools --------------------------------------------------------------------

export function addWatch(chatDir: string | undefined, args: Record<string, unknown>): string {
  const dir = need(chatDir)
  const data = load(dir)
  const now = new Date()
  data.watches = data.watches.filter(w => !ended(w, now) || now.getTime() - new Date(`${w.until}T23:59:59`).getTime() < 7 * DAY)
  if (data.watches.filter(w => !ended(w, now)).length >= MAX_WATCHES) throw new Error(`this chat already has ${MAX_WATCHES} watches; remove one first`)
  const name = clean(args.name, 80)
  const lookFor = clean(args.look_for, 300)
  if (!name) throw new Error('name is required')
  if (!lookFor) throw new Error('look_for is required: say exactly what to read off the page')
  let url: URL
  try { url = new URL(String(args.url ?? '')) } catch { throw new Error('url must be a full web address') }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('url must start with https://')
  const times = parseTimes(args.times)
  let until: string | undefined
  if (args.until) {
    until = String(args.until)
    if (!/^\d{4}-\d\d-\d\d$/.test(until) || isNaN(new Date(`${until}T12:00:00`).getTime())) throw new Error('until must be a date as YYYY-MM-DD')
    if (until < localDay(now)) throw new Error('until is already in the past')
  }
  const start = clean(args.current_value, 200)
  const watch: Watch = {
    id: `w${data.next}`, name, url: url.toString(), lookFor, times, until, created: now.toISOString(),
    ...(start ? { last: { value: start, at: now.toISOString() }, checked: now.toISOString() } : {}),
    history: [],
  }
  data.next++
  data.watches.push(watch)
  writeJsonAtomic(fileOf(dir), data)
  return `Watching.\n${describe(watch, now)}\n\nYou'll get a "Scheduled watch check" line at those times.${start ? '' : ' No starting value was given, so the first check sets the baseline.'}`
}

export function listWatches(chatDir: string | undefined): string {
  const data = load(need(chatDir))
  const now = new Date()
  if (!data.watches.length) return 'No watches in this chat.'
  return data.watches.map(w => describe(w, now)).join('\n\n')
}

export function recordWatch(chatDir: string | undefined, args: Record<string, unknown>): string {
  const dir = need(chatDir)
  const data = load(dir)
  const watch = data.watches.find(w => w.id === String(args.id ?? '').trim().toLowerCase())
  if (!watch) throw new Error(`there is no watch "${args.id}"; call list_watches`)
  const now = new Date().toISOString()

  if (args.failed === true) {
    watch.failures = (watch.failures ?? 0) + 1
    writeJsonAtomic(fileOf(dir), data)
    return watch.failures >= 3
      ? `${watch.name}: the page has now failed ${watch.failures} checks in a row. Tell them the watch isn't working and ask whether to keep it.`
      : `${watch.name}: noted that the page couldn't be read (${watch.failures} in a row). The last known value stands. Stay quiet about it.`
  }

  const value = clean(args.value, 200)
  if (!value) throw new Error('value is required: the short fact you read off the page, or set failed true')
  watch.failures = 0
  watch.checked = now
  if (!watch.last) {
    watch.last = { value, at: now }
    writeJsonAtomic(fileOf(dir), data)
    return `${watch.name}: baseline set to "${value}". Nothing to report yet.`
  }
  if (comparable(watch.last.value) === comparable(value)) {
    writeJsonAtomic(fileOf(dir), data)
    return `${watch.name}: UNCHANGED, still "${watch.last.value}" since ${stamp(watch.last.at)}. Stay quiet unless they asked you to report every time.`
  }
  const before = watch.last
  watch.history = [...watch.history, before].slice(-MAX_HISTORY)
  watch.last = { value, at: now }
  writeJsonAtomic(fileOf(dir), data)
  return `${watch.name}: CHANGED. It was "${before.value}" (since ${stamp(before.at)}) and is now "${value}". Tell them, with both values.`
}

export function removeWatch(chatDir: string | undefined, args: Record<string, unknown>): string {
  const dir = need(chatDir)
  const data = load(dir)
  const id = String(args.id ?? '').trim().toLowerCase()
  const watch = data.watches.find(w => w.id === id)
  if (!watch) throw new Error(`there is no watch "${args.id}"; call list_watches`)
  data.watches = data.watches.filter(w => w.id !== id)
  writeJsonAtomic(fileOf(dir), data)
  return `Removed the watch on ${watch.name}.`
}

// ---- for checks/watches.ts ----------------------------------------------------

// Ids of the watches in this chat folder that are due now and haven't been fired
// for this time yet. Marks them fired. Only ids go back, never text a person wrote.
export function dueWatches(dir: string, slug: string, now: number, fired: Record<string, number>): string[] {
  if (!existsSync(fileOf(dir))) return []
  const date = new Date(now)
  const due: string[] = []
  for (const w of load(dir).watches) {
    if (!/^w\d+$/.test(w.id) || ended(w, date)) continue
    for (const time of w.times ?? []) {
      const [h, m] = time.split(':').map(Number)
      const when = new Date(date.getFullYear(), date.getMonth(), date.getDate(), h, m)
      if (when.getTime() > now) when.setDate(when.getDate() - 1)
      const late = now - when.getTime()
      if (isNaN(late) || late > GRACE || when.getTime() < new Date(w.created).getTime()) continue
      if (w.until && localDay(when) > w.until) continue
      const key = `watch|${slug}|${w.id}|${when.getTime()}`
      if (fired[key]) continue
      fired[key] = now
      if (!due.includes(w.id)) due.push(w.id)
    }
  }
  return due
}
