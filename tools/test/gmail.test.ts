import { describe, expect, test } from 'bun:test'
import { canonical, summary } from '../gmail.ts'

describe('canonical', () => {
  test('sorts keys deeply so equal emails hash the same', () => {
    expect(JSON.stringify(canonical({ b: 1, a: { d: [{ z: 1, y: 2 }], c: 3 } }))).toBe('{"a":{"c":3,"d":[{"y":2,"z":1}]},"b":1}')
    expect(canonical(null)).toBeNull()
    expect(canonical('x')).toBe('x')
  })
})

describe('summary', () => {
  test('describes a send', () => {
    expect(summary('mcp__claude_ai_Gmail__send_message', { to: ['a@example.com', 'b@example.com'], subject: 'Dinner', body: 'See you\n at  7' }))
      .toBe('a email, to a@example.com, b@example.com, subject "Dinner", starting "See you at 7"')
  })
  test('names replies and forwards, and truncates long bodies', () => {
    const s = summary('mcp__claude_ai_Gmail__reply', { body: 'x'.repeat(150) })
    expect(s.startsWith('a reply, starting "')).toBe(true)
    expect(s.endsWith('…"')).toBe(true)
    expect(summary('mcp__claude_ai_Gmail__forward', { toRecipients: 'c@example.com' })).toBe('a forward, to c@example.com')
  })
})
