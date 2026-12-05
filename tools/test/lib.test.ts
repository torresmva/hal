import { describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ACCESS_FILE, addContact, normalizeEmail, normalizeHandle, normalizePhone, readAccess, sendText, sendToChat, writeJsonAtomic } from '../lib.ts'

describe('normalizePhone', () => {
  test.each([
    ['(555) 555-0100', '+15555550100'],
    ['555.555.0100', '+15555550100'],
    ['1 555 555 0100', '+15555550100'],
    ['+44 20 7946 0958', '+442079460958'],
  ])('%s -> %s', (raw, want) => expect(normalizePhone(raw)).toBe(want))

  test('rejects things that are not phone numbers', () => {
    expect(() => normalizePhone('call me')).toThrow(/not a phone number/)
    expect(() => normalizePhone('5550100')).toThrow(/country code/)
    expect(() => normalizePhone('+1234')).toThrow(/country code/)
  })
})

describe('normalizeEmail / normalizeHandle', () => {
  test('lowercases and validates', () => {
    expect(normalizeEmail('  Sam@Example.COM ')).toBe('sam@example.com')
    expect(() => normalizeEmail('sam@')).toThrow()
  })
  test('picks email or phone by shape', () => {
    expect(normalizeHandle('Sam@example.com')).toBe('sam@example.com')
    expect(normalizeHandle('555-555-0100')).toBe('+15555550100')
  })
})

describe('writeJsonAtomic', () => {
  test('writes private, pretty JSON and creates folders', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hal-lib-'))
    const file = join(dir, 'a', 'b', 'x.json')
    writeJsonAtomic(file, { a: 1 })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ a: 1 })
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })
})

describe('readAccess', () => {
  test('fills in missing lists', () => {
    writeFileSync(ACCESS_FILE, JSON.stringify({ dmPolicy: 'allowlist' }))
    expect(readAccess()).toEqual({ dmPolicy: 'allowlist', allowFrom: [], groups: {} })
  })
})

describe('dry run', () => {
  test('sending prints instead of driving Messages', () => {
    const out = spyOn(process.stdout, 'write').mockImplementation(() => true)
    sendText('+15555550100', 'hi')
    sendToChat('iMessage;+;chat1', 'hello all')
    expect(out.mock.calls.map(c => String(c[0]))).toEqual(['SEND +15555550100: hi\n', 'SENDCHAT iMessage;+;chat1: hello all\n'])
    out.mockRestore()
  })
  test('addContact validates before doing anything', () => {
    expect(() => addContact('', 'X', '5555550100')).toThrow(/first_name/)
    expect(() => addContact('Sam', '')).toThrow(/phone or email/)
    expect(addContact(' Sam ', 'Lee', '555-555-0100')).toBe('dry run: would add Sam Lee')
  })
})
