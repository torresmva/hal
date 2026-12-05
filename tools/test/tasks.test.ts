import { describe, expect, test } from 'bun:test'
import { dueTasks, lastOccurrence, pruneFired, TASK_TAG } from '../tasks.ts'

const at = (s: string) => new Date(s) // local time, like the monitor
const occ = (line: string, now: string) => lastOccurrence(TASK_TAG.exec(line)!, at(now))

describe('TASK_TAG', () => {
  test('recognizes each tag form, with - or * bullets', () => {
    for (const l of ['- [due 2026-11-10 15:00] x', '* [daily 07:00] x', '- [weekly Mon 09:00] x', '  - [yearly 05-09 09:00] x', '- [WEEKLY fri 18:30] x']) {
      expect(TASK_TAG.test(l)).toBe(true)
    }
  })
  test('ignores untagged and malformed lines', () => {
    for (const l of ['- ask how the interview went', '[daily 07:00] no bullet', '- [daily 7:00] x', '- [weekly Funday 09:00] x', '- [due 2026-11-10] x']) {
      expect(TASK_TAG.test(l)).toBe(false)
    }
  })
})

describe('lastOccurrence', () => {
  test('one-time items are their own date', () => {
    expect(occ('- [due 2026-11-10 15:00] x', '2026-11-11T00:00:00')).toEqual(at('2026-11-10T15:00:00'))
  })
  test('daily: today if passed, otherwise yesterday', () => {
    expect(occ('- [daily 07:00] x', '2026-11-10T08:00:00')).toEqual(at('2026-11-10T07:00:00'))
    expect(occ('- [daily 07:00] x', '2026-11-10T06:59:00')).toEqual(at('2026-11-09T07:00:00'))
  })
  test('weekly: most recent matching weekday', () => {
    // 2026-11-11 is a Wednesday.
    expect(occ('- [weekly Mon 09:00] x', '2026-11-11T12:00:00')).toEqual(at('2026-11-09T09:00:00'))
    expect(occ('- [weekly Wed 13:00] x', '2026-11-11T12:00:00')).toEqual(at('2026-11-04T13:00:00'))
    expect(occ('- [weekly Wed 11:00] x', '2026-11-11T12:00:00')).toEqual(at('2026-11-11T11:00:00'))
  })
  test('yearly: this year if passed, otherwise last year', () => {
    expect(occ('- [yearly 05-09 09:00] x', '2026-11-11T12:00:00')).toEqual(at('2026-05-09T09:00:00'))
    expect(occ('- [yearly 12-25 09:00] x', '2026-11-11T12:00:00')).toEqual(at('2025-12-25T09:00:00'))
  })
})

describe('dueTasks', () => {
  const lines = ['# Check-ins', '- [daily 07:00] coffee', '- [due 2026-11-10 06:00] vet', '- [weekly Tue 07:00] trash night', '- follow up on the interview']
  test('returns tags due now, once', () => {
    const fired: Record<string, number> = {}
    const now = at('2026-11-10T07:00:30').getTime() // a Tuesday
    expect(dueTasks('chat', lines, now, fired)).toEqual(['[daily 07:00]', '[due 2026-11-10 06:00]', '[weekly Tue 07:00]'])
    expect(dueTasks('chat', lines, now + 30_000, fired)).toEqual([])
    // The next day's daily fires again; the one-time item doesn't.
    expect(dueTasks('chat', lines, at('2026-11-11T07:00:30').getTime(), fired)).toEqual(['[daily 07:00]'])
  })
  test('grace periods: repeats within 3 hours, one-time within 24', () => {
    const fired: Record<string, number> = {}
    expect(dueTasks('c', ['- [daily 07:00] x'], at('2026-11-10T10:30:00').getTime(), fired)).toEqual([])
    expect(dueTasks('c', ['- [daily 07:00] x'], at('2026-11-10T09:59:00').getTime(), fired)).toEqual(['[daily 07:00]'])
    expect(dueTasks('c', ['- [due 2026-11-10 07:00] x'], at('2026-11-11T06:00:00').getTime(), fired)).toEqual(['[due 2026-11-10 07:00]'])
    expect(dueTasks('c', ['- [due 2026-11-10 07:00] y'], at('2026-11-12T08:00:00').getTime(), {})).toEqual([])
  })
  test('future items are not due', () => {
    expect(dueTasks('c', ['- [due 2030-01-01 00:00] x'], at('2026-11-10T07:00:00').getTime(), {})).toEqual([])
  })
  test('keys are per chat', () => {
    const fired: Record<string, number> = {}
    const now = at('2026-11-10T07:00:30').getTime()
    expect(dueTasks('a', ['- [daily 07:00] x'], now, fired)).toHaveLength(1)
    expect(dueTasks('b', ['- [daily 07:00] x'], now, fired)).toHaveLength(1)
  })
  test('pruneFired drops keys older than about a year', () => {
    const now = Date.now()
    const fired = { old: now - 401 * 86_400_000, recent: now - 86_400_000 }
    pruneFired(fired, now)
    expect(Object.keys(fired)).toEqual(['recent'])
  })
})
