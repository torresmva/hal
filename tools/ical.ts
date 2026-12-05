// Date and iCal helpers for the morning brief: time zones, an RFC 5545 subset
// (DTSTART/DTEND, RRULE DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, COUNT, UNTIL,
// BYDAY, BYMONTHDAY, EXDATE, RECURRENCE-ID), and RSS text cleanup. Pure functions.

// The household's zone; brief.ts sets it from config.timezone.
let ET = 'America/New_York'
export function setTimezone(tz: string): void {
  ET = tz
}
export const timezone = () => ET

export function parts(d: Date, tz: string): Record<string, number> {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  })
  const out: Record<string, number> = {}
  for (const p of f.formatToParts(d)) if (p.type !== 'literal') out[p.type] = Number(p.value)
  return out
}
export const ymd = (d: Date, tz: string) => { const p = parts(d, tz); return p.year * 10000 + p.month * 100 + p.day }
export function tzOffsetMs(tz: string, at: number): number {
  const p = parts(new Date(at), tz)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at
}
// A wall-clock time in a zone, as an instant.
export function wallToDate(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s)
  const once = guess - tzOffsetMs(tz, guess)
  return new Date(guess - tzOffsetMs(tz, once))
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
export function clean(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&([a-z]+);/gi, (m, e) => ENTITIES[e.toLowerCase()] ?? m)
    .replace(/\p{Cc}|\p{Zl}|\p{Zp}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export type Prop = { value: string; params: Record<string, string> }
export type Event = { props: Record<string, Prop[]> }

export function parseIcs(text: string): { events: Event[]; tz: string } {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n')
  const events: Event[] = []
  let cur: Event | null = null
  let tz = ET
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = { props: {} }; continue }
    if (line === 'END:VEVENT') { if (cur) events.push(cur); cur = null; continue }
    const m = line.match(/^([A-Z-]+)((?:;[^:]*)?):(.*)$/)
    if (!m) continue
    const [, name, rawParams, value] = m
    if (!cur) { if (name === 'X-WR-TIMEZONE' && value) tz = value; continue }
    const params: Record<string, string> = {}
    for (const p of rawParams.split(';').filter(Boolean)) { const [k, v = ''] = p.split('='); params[k] = v.replace(/^"|"$/g, '') }
    ;(cur.props[name] ??= []).push({ value, params })
  }
  return { events, tz }
}

export type When = { date: Date; allDay: boolean }
export function parseWhen(p: Prop | undefined, calTz: string): When | null {
  if (!p) return null
  const v = p.value
  const d = v.match(/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?(Z)?)?$/)
  if (!d) return null
  const [, y, mo, da, h, mi, s, z] = d
  if (p.params.VALUE === 'DATE' || !h) return { date: wallToDate(+y, +mo, +da, 0, 0, 0, ET), allDay: true }
  if (z) return { date: new Date(Date.UTC(+y, +mo - 1, +da, +h, +mi, +(s ?? 0))), allDay: false }
  return { date: wallToDate(+y, +mo, +da, +h, +mi, +(s ?? 0), p.params.TZID || calTz), allDay: false }
}
export const unescape = (s: string) => s.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1')
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

// Does this event (or one of its repeats) land on `today` (an ET calendar day)?
export function occursOn(ev: Event, today: number, calTz: string, overridden: Set<string>): When | null {
  const start = parseWhen(ev.props.DTSTART?.[0], calTz)
  if (!start) return null
  const end = parseWhen(ev.props.DTEND?.[0], calTz)
  const spanMs = end ? Math.max(0, end.date.getTime() - start.date.getTime()) : 0
  const uid = ev.props.UID?.[0]?.value ?? ''
  const onDay = (w: When): boolean => {
    const first = ymd(w.date, ET)
    let last: number
    if (w.allDay) {
      // Count calendar days, not hours: a DST change makes a one-day span 23 or 25 hours.
      const p = parts(w.date, ET)
      const days = Math.max(1, Math.round(spanMs / 86_400_000))
      last = ymd(wallToDate(p.year, p.month, p.day + days - 1, 12, 0, 0, ET), ET)
    } else last = ymd(new Date(w.date.getTime() + Math.max(0, spanMs - 1)), ET)
    return first <= today && today <= last
  }
  const rrule = ev.props.RRULE?.[0]?.value
  if (ev.props['RECURRENCE-ID']) return onDay(start) ? start : null // an edited single instance
  if (!rrule) return onDay(start) ? start : null
  const rule: Record<string, string> = {}
  for (const kv of rrule.split(';')) { const [k, v] = kv.split('='); rule[k] = v }
  const interval = Number(rule.INTERVAL ?? 1) || 1
  const until = rule.UNTIL ? parseWhen({ value: rule.UNTIL, params: {} }, calTz)?.date : undefined
  const count = rule.COUNT ? Number(rule.COUNT) : Infinity
  const exdates = new Set<number>()
  for (const ex of ev.props.EXDATE ?? []) for (const v of ex.value.split(',')) { const w = parseWhen({ value: v, params: ex.params }, calTz); if (w) exdates.add(ymd(w.date, ET)) }
  const sp = parts(start.date, ET)
  const byday = rule.BYDAY?.split(',') ?? []
  const weekdays = byday.map((d) => DAYS.indexOf(d.slice(-2))).filter((i) => i >= 0)
  const candidates: Date[] = []
  let n = 0
  // Walk forward from DTSTART, at most a few thousand steps, collecting instances that fall today.
  for (let i = 0; i < 5000 && candidates.length === 0; i++) {
    let inst: Date[] = []
    if (rule.FREQ === 'DAILY') inst = [wallToDate(sp.year, sp.month, sp.day + i * interval, sp.hour, sp.minute, sp.second, ET)]
    else if (rule.FREQ === 'WEEKLY') {
      const base = wallToDate(sp.year, sp.month, sp.day + i * interval * 7, sp.hour, sp.minute, sp.second, ET)
      const dow = parts(base, ET)
      const baseDow = new Date(Date.UTC(dow.year, dow.month - 1, dow.day)).getUTCDay()
      const days = weekdays.length ? weekdays : [baseDow]
      inst = days.map((wd) => wallToDate(dow.year, dow.month, dow.day + (wd - baseDow), sp.hour, sp.minute, sp.second, ET))
      if (i === 0) inst = inst.filter((d) => d.getTime() >= start.date.getTime())
    } else if (rule.FREQ === 'MONTHLY') {
      const m = sp.month - 1 + i * interval
      const y = sp.year + Math.floor(m / 12), mo = (m % 12) + 1
      if (byday.length && !rule.BYMONTHDAY) {
        for (const spec of byday) {
          const ord = Number(spec.slice(0, -2)) || 0, wd = DAYS.indexOf(spec.slice(-2))
          const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate()
          const hits: number[] = []
          for (let d = 1; d <= dim; d++) if (new Date(Date.UTC(y, mo - 1, d)).getUTCDay() === wd) hits.push(d)
          const pick = ord > 0 ? hits[ord - 1] : ord < 0 ? hits[hits.length + ord] : undefined
          if (pick) inst.push(wallToDate(y, mo, pick, sp.hour, sp.minute, sp.second, ET))
        }
      } else {
        const dom = Number(rule.BYMONTHDAY ?? sp.day)
        if (dom <= new Date(Date.UTC(y, mo, 0)).getUTCDate()) inst = [wallToDate(y, mo, dom, sp.hour, sp.minute, sp.second, ET)]
      }
    } else if (rule.FREQ === 'YEARLY') inst = [wallToDate(sp.year + i * interval, sp.month, sp.day, sp.hour, sp.minute, sp.second, ET)]
    else return null
    for (const d of inst) {
      if (until && d.getTime() > until.getTime()) return null
      if (++n > count) return null
      const day = ymd(d, ET)
      if (day > today + 1) return null
      if (exdates.has(day) || overridden.has(`${uid}@${day}`)) continue
      if (onDay({ date: d, allDay: start.allDay })) candidates.push(d)
    }
  }
  return candidates[0] ? { date: candidates[0], allDay: start.allDay } : null
}
