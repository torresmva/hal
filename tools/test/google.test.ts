import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import { setConfigForTests, validateConfig } from '../config.ts'
import { describePlace, REQUESTS_FILE, remindToLeave, weatherEmoji } from '../google.ts'
import { checkLeaveBy, fromCalendar, needsLookup, nudgeFor, type Candidate, type LeaveState } from '../leaveby.ts'
import { activeSkills, loadSkills, toolsFor } from '../skills/index.ts'
import { TEST_CONFIG } from './preload.ts'
import type { Occurrence } from '../calendar.ts'

const FAMILY = 'iMessage;+;chat111'
const CFG = validateConfig({
  ...TEST_CONFIG,
  calendar: { enabled: true, collection: 'abc123def456', chats: [{ guid: FAMILY, approvers: ['+15555550100'] }] },
  google: { enabled: true, homeAddress: '1 Example St, Springfield', chats: [FAMILY] },
  leaveBy: { enabled: true, minutesBefore: 15, chat: FAMILY, members: ['+15555550100', '+15555550101'] },
})
beforeAll(() => setConfigForTests(CFG))
afterAll(() => setConfigForTests(null))

const at = (hhmm: string) => new Date(`2026-12-10T${hhmm}:00-05:00`).getTime()
const ev = (uid: string, start: string, extra: Partial<Occurrence>): Occurrence =>
  ({ uid, title: `Event ${uid}`, start: new Date(at(start)), end: new Date(at(start) + 3600_000), allDay: false, location: '', notes: '', repeats: false, ...extra })

describe('config', () => {
  test('google and leaveBy are off by default and checked when on', () => {
    const base = validateConfig(TEST_CONFIG)
    expect(base.google.enabled).toBe(false)
    expect(base.leaveBy).toEqual({ enabled: false, minutesBefore: 15, chat: '', members: [] })
    expect(() => validateConfig({ ...TEST_CONFIG, google: { enabled: true, homeAddress: '', chats: [] } })).toThrow(/homeAddress/)
    expect(() => validateConfig({ ...TEST_CONFIG, leaveBy: { enabled: true, minutesBefore: 15, chat: FAMILY, members: ['+1'] } })).toThrow(/needs both calendar and google/)
  })
})

describe('which events get a text', () => {
  test('timed events with a real location only, using coordinates when known', () => {
    const c = fromCalendar([
      ev('a', '15:00', { location: 'Smile Dental', address: '123 Main St' }),
      ev('b', '15:00', { location: 'Gym', lat: 26.1, lng: -81.7 }),
      ev('c', '15:00', {}),
      ev('d', '00:00', { allDay: true, location: 'Beach' }),
    ], FAMILY)
    expect(c.map(x => x.key.split('|')[1])).toEqual(['a', 'b'])
    expect(c[0]!.destination).toBe('Smile Dental, 123 Main St')
    expect(c[1]!.destination).toEqual({ lat: 26.1, lng: -81.7 })
  })
})

describe('timing', () => {
  const c: Candidate = { key: 'k|1', title: 'Dentist', where: 'Smile Dental', destination: 'x', start: at('15:00'), chat: FAMILY }
  const est = { seconds: 25 * 60, usualSeconds: 25 * 60, checked: at('14:00') }
  const B = 15 * 60_000
  test('texts at leave time minus the lead, and late ones say leave now', () => {
    expect(nudgeFor(c, est, at('14:19'), B, 'America/New_York')).toBeNull()
    expect(nudgeFor(c, est, at('14:20'), B, 'America/New_York')).toBe('🚗 Leave by 2:35 PM for Dentist at 3:00 PM (Smile Dental). About 25 min from home.')
    expect(nudgeFor(c, est, at('14:40'), B, 'America/New_York')).toMatch(/^🚗 Time to leave now/)
    expect(nudgeFor(c, est, at('15:00'), B, 'America/New_York')).toBeNull()
  })
  test('notes heavy traffic and skips places that are basically home', () => {
    expect(nudgeFor(c, { ...est, usualSeconds: 15 * 60 }, at('14:25'), B, 'America/New_York')).toMatch(/traffic is heavier than usual/)
    expect(nudgeFor(c, { ...est, seconds: 4 * 60 }, at('14:55'), B, 'America/New_York')).toBeNull()
  })
  test('lookups every 20 minutes, every 5 near the leave time', () => {
    expect(needsLookup(c, undefined, at('12:00'), B)).toBe(true)
    expect(needsLookup(c, { ...est, checked: at('12:00') }, at('12:15'), B)).toBe(false)
    expect(needsLookup(c, { ...est, checked: at('12:00') }, at('12:21'), B)).toBe(true)
    expect(needsLookup(c, { ...est, checked: at('14:00') }, at('14:06'), B)).toBe(true)
  })
})

describe('checkLeaveBy', () => {
  const events = [ev('dentist', '15:00', { location: 'Smile Dental' }), ev('home', '15:00', { location: 'Home' })]
  const travel: Record<string, number> = { 'Smile Dental': 25 * 60, Home: 2 * 60 }
  const run = (state: LeaveState, hhmm: string, sent: string[], members = true, lookups = { n: 0 }) =>
    checkLeaveBy(state, () => {}, {
      now: at(hhmm), cfg: CFG, list: () => events,
      lookup: async d => { lookups.n++; const s = travel[String(d)] ?? 600; return { seconds: s, usualSeconds: s, miles: 5 } },
      send: (chat, text) => sent.push(`${chat}: ${text}`),
      members: () => members,
    })

  test('one text per event, at the right minute', async () => {
    const state: LeaveState = { estimates: {}, fired: {} }
    const sent: string[] = []
    for (const t of ['14:10', '14:19', '14:21', '14:30']) await run(state, t, sent)
    expect(sent).toEqual([`${FAMILY}: 🚗 Leave by 2:35 PM for Event dentist at 3:00 PM (Smile Dental). About 25 min from home.`])
  })

  test('refuses when the chat members have changed', async () => {
    const sent: string[] = []
    await run({ estimates: {}, fired: {} }, '14:21', sent, false)
    expect(sent).toEqual([])
  })

  test('a reminder someone asked for is held to the same rule in the leave-by chat, and only there', async () => {
    const DM = 'iMessage;-;+15555550100'
    const request = (chat: string) => ({ chat, title: 'the gym', destination: 'Gym', arriveAt: at('15:00'), created: at('12:00') })
    mkdirSync(dirname(REQUESTS_FILE), { recursive: true })
    writeFileSync(REQUESTS_FILE, JSON.stringify({ a: request(FAMILY), b: request(DM) }))
    try {
      const changed: string[] = []
      await run({ estimates: {}, fired: {} }, '14:36', changed, false)
      expect(changed.filter(s => s.includes('the gym')).map(s => s.split(': ')[0])).toEqual([DM])
      writeFileSync(REQUESTS_FILE, JSON.stringify({ a: request(FAMILY), b: request(DM) }))
      const same: string[] = []
      await run({ estimates: {}, fired: {} }, '14:36', same, true)
      expect(same.filter(s => s.includes('the gym')).map(s => s.split(': ')[0]).sort()).toEqual([DM, FAMILY].sort())
    } finally {
      rmSync(REQUESTS_FILE, { force: true })
    }
  })
})

describe('remind_to_leave input checks', () => {
  test('rejects bad times before looking anything up', async () => {
    rmSync(REQUESTS_FILE, { force: true })
    await expect(remindToLeave({ destination: 'Gym', arrive_by: '2020-01-01 10:00' }, FAMILY)).rejects.toThrow(/already passed/)
    await expect(remindToLeave({ destination: 'Gym', arrive_by: '2030-01-01' }, FAMILY)).rejects.toThrow(/needs a time/)
    await expect(remindToLeave({ destination: '', arrive_by: '2030-01-01 10:00' }, FAMILY)).rejects.toThrow(/destination/)
  })
})

describe('formatting', () => {
  test('place listing', () => {
    const text = describePlace({
      displayName: { text: 'Corner Pharmacy' }, formattedAddress: '5 Example Ave', nationalPhoneNumber: '(555) 555-0123',
      rating: 4.6, userRatingCount: 80, currentOpeningHours: { openNow: true, weekdayDescriptions: ['Monday: 8 AM – 9 PM', 'Tuesday: 8 AM – 6 PM'] },
    }, 'Tuesday')
    expect(text).toBe('• Corner Pharmacy\n  5 Example Ave\n  open now, today 8 AM – 6 PM\n  phone (555) 555-0123\n  rated 4.6 (80 reviews)')
    expect(describePlace({ displayName: { text: 'Old Diner' }, businessStatus: 'CLOSED_PERMANENTLY' }, 'Monday')).toBe('• Old Diner (closed permanently)')
  })
  test('weather emoji', () => {
    expect(['CLEAR', 'MOSTLY_CLEAR', 'PARTLY_CLOUDY', 'CLOUDY', 'LIGHT_RAIN', 'HEAVY_RAIN', 'THUNDERSTORM', 'FOG'].map(weatherEmoji))
      .toEqual(['☀️', '🌤', '⛅', '☁️', '🌦', '🌧', '⛈', '🌫'])
  })
})

describe('google skills', () => {
  test('only when enabled, only in listed chats', async () => {
    const skills = await loadSkills()
    const names = (chatGuid: string) => toolsFor(skills, { isAdmin: false, chatGuid }).map(t => t.name).filter(n => ['travel_time', 'remind_to_leave', 'find_place', 'weather'].includes(n))
    expect(names(FAMILY)).toEqual(['travel_time', 'remind_to_leave', 'find_place', 'weather'])
    expect(names('iMessage;-;+15555550199')).toEqual([])
    expect(activeSkills(skills, validateConfig(TEST_CONFIG)).some(s => s.name === 'weather')).toBe(false)
  })
})
