import { beforeAll, describe, expect, test } from 'bun:test'
import { clean, occursOn, parseIcs, parseWhen, setTimezone, wallToDate, ymd, type Event } from '../ical.ts'

const TZ = 'America/New_York'
beforeAll(() => setTimezone(TZ))

const cal = (...events: string[]) =>
  ['BEGIN:VCALENDAR', 'X-WR-TIMEZONE:America/New_York', ...events.flatMap(e => ['BEGIN:VEVENT', ...e.trim().split('\n').map(l => l.trim()), 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n')

// Titles of the events in a calendar that land on day (YYYYMMDD).
function on(ics: string, day: number): string[] {
  const { events, tz } = parseIcs(ics)
  const overridden = new Set<string>()
  for (const ev of events) {
    const rid = parseWhen(ev.props['RECURRENCE-ID']?.[0], tz)
    if (rid) overridden.add(`${ev.props.UID?.[0]?.value ?? ''}@${ymd(rid.date, TZ)}`)
  }
  return events.filter((ev: Event) => occursOn(ev, day, tz, overridden)).map(ev => ev.props.SUMMARY![0]!.value)
}

describe('time zones', () => {
  test('wallToDate turns a local wall time into the right instant, across DST', () => {
    expect(wallToDate(2026, 7, 1, 9, 0, 0, TZ).toISOString()).toBe('2026-07-01T13:00:00.000Z') // EDT
    expect(wallToDate(2026, 12, 1, 9, 0, 0, TZ).toISOString()).toBe('2026-12-01T14:00:00.000Z') // EST
    expect(wallToDate(2026, 12, 1, 9, 0, 0, 'Asia/Tokyo').toISOString()).toBe('2026-12-01T00:00:00.000Z')
  })
  test('ymd is the calendar day in that zone', () => {
    expect(ymd(new Date('2026-12-02T03:00:00Z'), TZ)).toBe(20261201)
    expect(ymd(new Date('2026-12-02T03:00:00Z'), 'UTC')).toBe(20261202)
  })
})

describe('parseIcs', () => {
  test('unfolds lines and reads params', () => {
    const { events, tz } = parseIcs('BEGIN:VCALENDAR\r\nX-WR-TIMEZONE:America/New_York\r\nBEGIN:VEVENT\r\nSUMMARY:Long\r\n  title\r\nDTSTART;TZID=America/Chicago:20261201T090000\r\nEND:VEVENT\r\nEND:VCALENDAR')
    expect(tz).toBe('America/New_York')
    expect(events[0]!.props.SUMMARY![0]!.value).toBe('Long title')
    expect(events[0]!.props.DTSTART![0]!.params.TZID).toBe('America/Chicago')
  })
  test('parseWhen handles UTC, floating, zoned, and all-day values', () => {
    expect(parseWhen({ value: '20261201T150000Z', params: {} }, TZ)!.date.toISOString()).toBe('2026-12-01T15:00:00.000Z')
    expect(parseWhen({ value: '20261201T100000', params: {} }, TZ)!.date.toISOString()).toBe('2026-12-01T15:00:00.000Z')
    expect(parseWhen({ value: '20261201T100000', params: { TZID: 'America/Chicago' } }, TZ)!.date.toISOString()).toBe('2026-12-01T16:00:00.000Z')
    expect(parseWhen({ value: '20261201', params: { VALUE: 'DATE' } }, TZ)!.allDay).toBe(true)
    expect(parseWhen({ value: 'garbage', params: {} }, TZ)).toBeNull()
  })
})

describe('occursOn', () => {
  test('single and multi-day events', () => {
    const ics = cal(
      'UID:1\nSUMMARY:Dentist\nDTSTART:20261201T150000Z\nDTEND:20261201T160000Z',
      'UID:2\nSUMMARY:Trip\nDTSTART;VALUE=DATE:20261130\nDTEND;VALUE=DATE:20261203',
      'UID:3\nSUMMARY:Late\nDTSTART:20261202T030000Z\nDTEND:20261202T040000Z', // 10pm Dec 1 in New York
    )
    expect(on(ics, 20261201)).toEqual(['Dentist', 'Trip', 'Late'])
    expect(on(ics, 20261202)).toEqual(['Trip'])
    expect(on(ics, 20261203)).toEqual([])
  })
  test('daily, weekly with BYDAY, and intervals', () => {
    const ics = cal(
      'UID:d\nSUMMARY:Pills\nDTSTART:20261101T080000\nRRULE:FREQ=DAILY',
      'UID:w\nSUMMARY:Gym\nDTSTART:20261102T180000\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE', // starts Mon Nov 2
      'UID:b\nSUMMARY:Recycling\nDTSTART:20261103T070000\nRRULE:FREQ=WEEKLY;INTERVAL=2', // every other Tue
    )
    expect(on(ics, 20261202)).toEqual(['Pills', 'Gym']) // Wed
    expect(on(ics, 20261201)).toEqual(['Pills', 'Recycling']) // Tue, 4 weeks after Nov 3
    expect(on(ics, 20261208)).toEqual(['Pills']) // the off Tuesday
  })
  test('monthly by day of month and by nth weekday, yearly', () => {
    const ics = cal(
      'UID:r\nSUMMARY:Rent\nDTSTART;VALUE=DATE:20260101\nRRULE:FREQ=MONTHLY',
      'UID:b\nSUMMARY:Book club\nDTSTART:20260106T190000\nRRULE:FREQ=MONTHLY;BYDAY=1TU',
      'UID:l\nSUMMARY:Last Friday\nDTSTART:20260130T170000\nRRULE:FREQ=MONTHLY;BYDAY=-1FR',
      'UID:y\nSUMMARY:Anniversary\nDTSTART;VALUE=DATE:20200601\nRRULE:FREQ=YEARLY',
    )
    expect(on(ics, 20261201)).toEqual(['Rent', 'Book club'])
    expect(on(ics, 20261225)).toEqual(['Last Friday'])
    expect(on(ics, 20260601)).toEqual(['Rent', 'Anniversary'])
  })
  test('UNTIL, COUNT, EXDATE, and moved instances', () => {
    const ics = cal(
      'UID:u\nSUMMARY:Until\nDTSTART:20261101T090000\nRRULE:FREQ=DAILY;UNTIL=20261130T235959Z',
      'UID:c\nSUMMARY:Count\nDTSTART:20261128T090000\nRRULE:FREQ=DAILY;COUNT=3',
      'UID:x\nSUMMARY:Standup\nDTSTART:20261101T090000\nRRULE:FREQ=DAILY\nEXDATE:20261202T090000',
      'UID:m\nSUMMARY:Lesson\nDTSTART:20261101T160000\nRRULE:FREQ=DAILY',
      'UID:m\nSUMMARY:Lesson (moved)\nRECURRENCE-ID:20261201T160000\nDTSTART:20261203T170000',
    )
    expect(on(ics, 20261130)).toEqual(['Until', 'Count', 'Standup', 'Lesson'])
    expect(on(ics, 20261201)).toEqual(['Standup'])
    expect(on(ics, 20261202)).toEqual(['Lesson'])
    expect(on(ics, 20261203)).toEqual(['Standup', 'Lesson', 'Lesson (moved)'])
  })
})

describe('clean', () => {
  test('strips tags, CDATA, entities, and control characters', () => {
    expect(clean('<![CDATA[Fish &amp; <b>Chips</b>]]>')).toBe('Fish & Chips')
    expect(clean('caf&#233; &#x1F99D; &nbsp;ok&unknown;')).toBe('café 🦝 ok&unknown;')
    expect(clean('line two\u0007three')).toBe('line two three')
  })
})
