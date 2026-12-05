import { describe, expect, test } from 'bun:test'
import { bodyOf, mentionsBot, parseAdminCommand } from '../messages.ts'

// A minimal stand-in for Messages' typedstream: class name, junk, "+", size, text.
function attributed(text: string): Uint8Array {
  const body = Buffer.from(text, 'utf8')
  let size: Buffer
  if (body.length < 0x80) size = Buffer.from([body.length])
  else if (body.length < 0x100) size = Buffer.from([0x81, body.length])
  else { size = Buffer.alloc(3); size[0] = 0x82; size.writeUInt16LE(body.length, 1) }
  return Buffer.concat([Buffer.from('\x04\x0bstreamtyped\x81\xe8\x03\x84\x01@\x84\x84\x84\x12NSAttributedString\x00\x84\x84\x08NSObject\x00\x85\x92\x84\x84\x84\x08NSString\x01\x94\x84\x01', 'latin1'), Buffer.from('+'), size, body, Buffer.from([0x86])])
}

describe('bodyOf', () => {
  test('prefers the plain text column', () => {
    expect(bodyOf({ text: 'hi', attributedBody: attributed('other') })).toBe('hi')
  })
  test('reads short, medium, and long attributed bodies', () => {
    for (const s of ['hey hal', 'x'.repeat(200), 'émoji 🦝 '.repeat(60)]) {
      expect(bodyOf({ text: null, attributedBody: attributed(s) })).toBe(s)
    }
  })
  test('returns empty for missing or malformed bodies instead of throwing', () => {
    expect(bodyOf({ text: null, attributedBody: null })).toBe('')
    expect(bodyOf({ text: null, attributedBody: Buffer.from('no string here') })).toBe('')
    const truncated = attributed('hello there').slice(0, -6)
    expect(bodyOf({ text: null, attributedBody: truncated })).toBe('')
  })
})

describe('parseAdminCommand', () => {
  test('approve with and without a name', () => {
    expect(parseAdminCommand('approve 1a2b3c')).toEqual({ kind: 'approve', code: '1a2b3c', name: '' })
    expect(parseAdminCommand('  Approve 1A2B3C  Sam Lee ')).toEqual({ kind: 'approve', code: '1a2b3c', name: 'Sam Lee' })
  })
  test('deny and remove', () => {
    expect(parseAdminCommand('deny abcdef')).toEqual({ kind: 'deny', code: 'abcdef' })
    expect(parseAdminCommand('remove +1 555 555 0100')).toEqual({ kind: 'remove', handle: '+1 555 555 0100' })
  })
  test('ordinary messages are not commands', () => {
    for (const t of ['approve', 'approve 12345', 'approve zzzzzz', 'I approve abcdef of this', 'remove', 'deny it', 'hello']) {
      expect(parseAdminCommand(t)).toBeNull()
    }
  })
})

describe('mentionsBot', () => {
  test('matches the configured patterns, case-insensitively', () => {
    expect(mentionsBot('Hey HAL, you there?', ['\\bhal\\b'])).toBe(true)
    expect(mentionsBot('halloween plans', ['\\bhal\\b'])).toBe(false)
  })
  test('survives a broken pattern and no patterns', () => {
    expect(mentionsBot('hal', ['(', '\\bhal\\b'])).toBe(true)
    expect(mentionsBot('hal', undefined)).toBe(false)
  })
})
