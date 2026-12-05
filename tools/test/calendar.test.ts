import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { rmSync } from 'fs'
import { buildIcs, calendarApprovers, confirmed, editIcs, esc, fold, parseWhen, planUpdate, unfold, YES, type Occurrence } from '../calendar.ts'
import { CHAT_DB, config, setConfigForTests, validateConfig } from '../config.ts'
import { activeSkills, loadSkills, toolsFor } from '../skills/index.ts'
import { TEST_CONFIG } from './preload.ts'

const SHARED = 'iMessage;+;chat111'
const ALEX = '+15555550100'
const SAM = '+15555550101'
const CAL_CONFIG = validateConfig({
  ...TEST_CONFIG,
  calendar: { enabled: true, collection: 'abc123def456', chats: [{ guid: `iMessage;-;${ALEX}`, approvers: [ALEX] }, { guid: SHARED, approvers: [ALEX, SAM] }] },
})
beforeAll(() => setConfigForTests(CAL_CONFIG))
afterAll(() => setConfigForTests(null))

describe('config', () => {
  test('calendar is off by default and validated when on', () => {
    expect(validateConfig(TEST_CONFIG).calendar.enabled).toBe(false)
    expect(() => validateConfig({ ...TEST_CONFIG, calendar: { enabled: true, collection: '', chats: [] } })).toThrow(/calendar.collection.*calendar.chats/)
  })
  test('approvers come from the chat the request is in', () => {
    expect(calendarApprovers(SHARED)).toEqual([ALEX, SAM])
    expect(calendarApprovers(`iMessage;-;${ALEX}`)).toEqual([ALEX])
    expect(calendarApprovers('iMessage;-;+15555550199')).toBeNull()
    expect(calendarApprovers(SHARED, validateConfig(TEST_CONFIG))).toBeNull()
  })
})

describe('parseWhen (household time zone: New York)', () => {
  test('times and all-day dates', () => {
    expect(parseWhen('2026-12-10 15:00', 'start').date.toISOString()).toBe('2026-12-10T20:00:00.000Z')
    expect(parseWhen('2026-07-10T09:30', 'start').date.toISOString()).toBe('2026-07-10T13:30:00.000Z')
    const d = parseWhen('2026-12-10', 'start')
    expect(d.allDay).toBe(true)
    expect(d.date.toISOString()).toBe('2026-12-10T05:00:00.000Z')
  })
  test('rejects bad input', () => {
    expect(() => parseWhen('tomorrow at 3', 'start')).toThrow(/must look like/)
    expect(() => parseWhen('2026-02-30', 'start')).toThrow(/not a real date/)
    expect(() => parseWhen('2026-12-10 25:00', 'start')).toThrow(/not a real/)
  })
})

describe('iCalendar text', () => {
  test('escapes and folds per RFC 5545', () => {
    expect(esc('a,b;c\\d\ne')).toBe('a\\,b\\;c\\\\d\\ne')
    const long = fold('DESCRIPTION:' + 'é'.repeat(80))
    for (const line of long.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75)
    expect(unfold(long)).toBe('DESCRIPTION:' + 'é'.repeat(80))
  })
  test('buildIcs for a timed and an all-day event', () => {
    const now = new Date('2026-12-01T00:00:00Z')
    const s = parseWhen('2026-12-10 15:00', 'start')
    const timed = unfold(buildIcs('UID-1', 'Dinner, at 7', s, { date: new Date(s.date.getTime() + 3600_000), allDay: false, parts: [] }, 'Home', 'bring wine', now))
    expect(timed).toContain('UID:UID-1')
    expect(timed).toContain('DTSTART:20261210T200000Z')
    expect(timed).toContain('DTEND:20261210T210000Z')
    expect(timed).toContain('SUMMARY:Dinner\\, at 7')
    expect(timed).toContain('LOCATION:Home')
    const day = parseWhen('2026-12-10', 'start')
    const allDay = unfold(buildIcs('UID-2', 'Trip', day, parseWhen('2026-12-13', 'end'), '', '', now))
    expect(allDay).toContain('DTSTART;VALUE=DATE:20261210')
    expect(allDay).not.toContain('LOCATION')
  })

  const EXISTING = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTIMEZONE', 'TZID:America/New_York', 'END:VTIMEZONE',
    'BEGIN:VEVENT', 'UID:R1', 'DTSTART;TZID=America/New_York:20260105T090000', 'DURATION:PT1H', 'RRULE:FREQ=WEEKLY',
    'SUMMARY:Standup', 'LOCATION:Kitchen', 'SEQUENCE:3', 'BEGIN:VALARM', 'TRIGGER:-PT10M', 'END:VALARM', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:R1', 'RECURRENCE-ID;TZID=America/New_York:20260112T090000', 'DTSTART;TZID=America/New_York:20260112T100000', 'SUMMARY:Standup (late)', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n')

  test('editIcs changes only the series master and keeps the rest', () => {
    const out = unfold(editIcs(EXISTING, { SUMMARY: ['SUMMARY:Sync'], LOCATION: null, DTSTART: ['DTSTART:20260105T150000Z'], DTEND: ['DTEND:20260105T160000Z'] })).split('\n')
    const master = out.slice(out.indexOf('BEGIN:VEVENT'), out.indexOf('END:VEVENT') + 1)
    expect(master).toContain('SUMMARY:Sync')
    expect(master).toContain('RRULE:FREQ=WEEKLY')
    expect(master).toContain('TRIGGER:-PT10M')
    expect(master).toContain('SEQUENCE:4')
    expect(master.some(l => l.startsWith('LOCATION'))).toBe(false)
    expect(master.some(l => l.startsWith('DURATION'))).toBe(false) // replaced by DTEND
    expect(master.filter(l => l.startsWith('DTSTART'))).toEqual(['DTSTART:20260105T150000Z'])
    expect(out).toContain('SUMMARY:Standup (late)') // the moved instance is untouched
    expect(out).toContain('BEGIN:VTIMEZONE')
  })
})

describe('planUpdate', () => {
  const ev: Occurrence = { uid: 'R1', title: 'Standup', start: new Date('2026-12-07T14:00:00Z'), end: new Date('2026-12-07T14:30:00Z'), allDay: false, location: '', notes: '', repeats: true }
  test('moving keeps the length and warns about repeats', () => {
    const p = planUpdate({ id: 'R1', start: '2026-12-08 10:00' }, ev)
    expect(p.set.DTSTART).toEqual(['DTSTART:20261208T150000Z'])
    expect(p.set.DTEND).toEqual(['DTEND:20261208T153000Z'])
    expect(p.summary).toMatch(/move to Tue, Dec 8, 2026, 10:00 AM–10:30 AM/)
    expect(p.summary).toMatch(/EVERY occurrence/)
  })
  test('rejects empty or partial changes', () => {
    expect(() => planUpdate({ id: 'R1' }, ev)).toThrow(/nothing to change/)
    expect(() => planUpdate({ id: 'R1', end: '2026-12-08 11:00' }, ev)).toThrow(/give start too/)
    expect(() => planUpdate({ id: 'R1', title: '  ' }, ev)).toThrow(/cannot be empty/)
  })
})

describe('yes-before-changes gate', () => {
  let db: Database
  let row = 0
  const say = (chat: string, from: string, text: string, fromMe = 0) => {
    row++
    db.run('INSERT OR IGNORE INTO chat (guid) VALUES (?)', [chat])
    db.run('INSERT OR IGNORE INTO handle (id) VALUES (?)', [from])
    db.run('INSERT INTO message (ROWID, text, attributedBody, is_from_me, handle_id) VALUES (?, ?, NULL, ?, (SELECT ROWID FROM handle WHERE id = ?))', [row, text, fromMe, from])
    db.run('INSERT INTO chat_message_join (chat_id, message_id) VALUES ((SELECT ROWID FROM chat WHERE guid = ?), ?)', [chat, row])
  }
  beforeAll(() => {
    rmSync(CHAT_DB, { force: true })
    db = new Database(CHAT_DB)
    db.run('CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT UNIQUE)')
    db.run('CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT UNIQUE)')
    db.run('CREATE TABLE message (ROWID INTEGER PRIMARY KEY, text TEXT, attributedBody BLOB, is_from_me INTEGER, handle_id INTEGER)')
    db.run('CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER)')
    say(SHARED, ALEX, 'yes') // an old yes must not count
  })

  test('only a later yes from an approver in the same chat passes', () => {
    const args = { id: 'E1', title: 'New' }
    expect(confirmed('update', SHARED, args)).toBe(false) // records the request
    say(SHARED, '+15555550199', 'yes') // not an approver
    say('iMessage;-;' + ALEX, ALEX, 'yes') // right person, wrong chat
    say(SHARED, ALEX, 'yes', 1) // sent by Hal's side
    say(SHARED, SAM, 'hmm let me think')
    expect(confirmed('update', SHARED, args)).toBe(false)
    say(SHARED, SAM, 'Yep go for it')
    expect(confirmed('update', SHARED, args)).toBe(true)
    expect(confirmed('update', SHARED, args)).toBe(false) // used up: a new request starts
  })

  test('different arguments need their own yes', () => {
    expect(confirmed('delete', SHARED, { id: 'E2' })).toBe(false)
    say(SHARED, ALEX, 'ok')
    expect(confirmed('delete', SHARED, { id: 'E3' })).toBe(false)
    expect(confirmed('delete', SHARED, { id: 'E2' })).toBe(true)
  })

  test('expired requests start over', () => {
    const args = { id: 'E4' }
    const t = Math.floor(Date.now() / 1000)
    expect(confirmed('delete', SHARED, args, t)).toBe(false)
    say(SHARED, ALEX, 'yes')
    expect(confirmed('delete', SHARED, args, t + 16 * 60)).toBe(false)
  })

  test('chats without the calendar are refused', () => {
    expect(() => confirmed('delete', 'iMessage;-;+15555550199', { id: 'E1' })).toThrow(/not available/)
  })

  test('YES accepts common confirmations only', () => {
    for (const t of ['yes', 'Yes!', 'yep', 'ok do it', 'sure', 'go ahead', '👍']) expect(YES.test(t)).toBe(true)
    for (const t of ['no', 'not yet', 'yesterday was fun', 'maybe', 'why?']) expect(YES.test(t)).toBe(false)
  })
})

describe('calendar skills', () => {
  test('appear only when enabled and only in configured chats', async () => {
    const skills = await loadSkills()
    const names = (chatGuid: string, isAdmin = false) => toolsFor(skills, { isAdmin, chatGuid }).map(t => t.name).filter(n => n.endsWith('_event') || n === 'list_events')
    expect(names(SHARED)).toEqual(['list_events', 'add_event', 'update_event', 'delete_event'])
    expect(names(`iMessage;-;${ALEX}`, true)).toHaveLength(4)
    expect(names('iMessage;-;+15555550199')).toEqual([])
    const off = validateConfig(TEST_CONFIG)
    expect(toolsFor(skills, { isAdmin: false, chatGuid: SHARED }, off).some(t => t.name === 'list_events')).toBe(false)
    expect(activeSkills(skills, off).some(s => s.name === 'list_events')).toBe(false)
    expect(activeSkills(skills, config()).some(s => s.name === 'list_events')).toBe(true)
  })
})
