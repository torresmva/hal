// Timed items in each chat's checkins.md. Hal writes them with a tag at the start:
//   - [due 2026-11-10 15:00] one time
//   - [daily 07:00]   - [weekly Mon 09:00]   - [yearly 05-09 09:00]
// Times are this Mac's local time. Pure functions; monitor.ts does the I/O.

export const TASK_TAG = /^\s*[-*]\s*\[(due (\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)|daily (\d\d):(\d\d)|weekly (Sun|Mon|Tue|Wed|Thu|Fri|Sat) (\d\d):(\d\d)|yearly (\d\d)-(\d\d) (\d\d):(\d\d))\]/i
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const HOUR = 3_600_000
export const ONE_TIME_GRACE = 24 * HOUR // still send a one-time item this late, after an outage
export const REPEAT_GRACE = 3 * HOUR

// The most recent time this tag was due, at or before now.
export function lastOccurrence(m: RegExpExecArray, now: Date): Date | null {
  const at = (y: number, mo: number, d: number, h: string, mi: string) => new Date(y, mo, d, Number(h), Number(mi))
  if (m[2]) return at(Number(m[2]), Number(m[3]) - 1, Number(m[4]), m[5]!, m[6]!)
  if (m[7]) {
    const t = at(now.getFullYear(), now.getMonth(), now.getDate(), m[7], m[8]!)
    if (t > now) t.setDate(t.getDate() - 1)
    return t
  }
  if (m[9]) {
    const t = at(now.getFullYear(), now.getMonth(), now.getDate(), m[10]!, m[11]!)
    t.setDate(t.getDate() - ((now.getDay() - DAYS.indexOf(m[9].toLowerCase()) + 7) % 7))
    if (t > now) t.setDate(t.getDate() - 7)
    return t
  }
  if (m[12]) {
    const t = at(now.getFullYear(), Number(m[12]) - 1, Number(m[13]), m[14]!, m[15]!)
    if (t > now) t.setFullYear(t.getFullYear() - 1)
    return t
  }
  return null
}

// The tags in one chat's checkins.md that are due now and haven't fired yet.
// Marks each returned one in `fired` so the next tick doesn't send it again.
export function dueTasks(slug: string, lines: string[], now: number, fired: Record<string, number>): string[] {
  const date = new Date(now)
  const due: string[] = []
  for (const line of lines) {
    const m = TASK_TAG.exec(line)
    if (!m) continue
    const when = lastOccurrence(m, date)
    if (!when || isNaN(when.getTime())) continue
    const late = now - when.getTime()
    if (late < 0 || late > (m[2] ? ONE_TIME_GRACE : REPEAT_GRACE)) continue
    const key = `${slug}|${m[1]!.toLowerCase()}|${when.getTime()}`
    if (fired[key]) continue
    fired[key] = now
    due.push(`[${m[1]}]`)
  }
  return due
}

// Forget fired keys older than about a year, so the state file doesn't grow forever.
export function pruneFired(fired: Record<string, number>, now: number): void {
  for (const [key, at] of Object.entries(fired)) if (now - at > 400 * 24 * HOUR) delete fired[key]
}
