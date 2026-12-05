import { describe, expect, test } from 'bun:test'
import { checkWebCall, secretsFrom } from '../guard.ts'

const secrets = secretsFrom('- Sam, +1 (555) 555-0123, sam.lee@example.com, adult')
const fetch = (url: string) => checkWebCall({ tool_name: 'WebFetch', tool_input: { url, prompt: 'summarize' } }, secrets)
const search = (query: string) => checkWebCall({ tool_name: 'WebSearch', tool_input: { query } }, secrets)
const chrome = (tool: string, input: Record<string, unknown>) => checkWebCall({ tool_name: `mcp__claude-in-chrome__${tool}`, tool_input: input }, secrets)

describe('secretsFrom', () => {
  test('pulls phone numbers (last 10 digits) and emails', () => {
    expect(secrets).toEqual([
      { kind: 'a phone number', value: '5555550123' },
      { kind: 'an email address', value: 'sam.lee@example.com' },
    ])
  })
})

describe('allowed', () => {
  test('ordinary fetches and searches', () => {
    expect(fetch('https://en.wikipedia.org/wiki/Raccoon')).toBeNull()
    expect(fetch('example.org/page?q=raccoons')).toBeNull()
    expect(search('best cast iron skillet 2026')).toBeNull()
    expect(chrome('navigate', { url: 'https://www.weather.gov', tabId: 5551234 })).toBeNull()
    expect(chrome('navigate', { url: 'back' })).toBeNull()
  })
  test('tab ids and coordinates do not look like phone numbers', () => {
    expect(chrome('computer', { action: 'left_click', coordinate: [555, 555], tabId: 123 })).toBeNull()
  })
})

describe('blocked: reaching inside the house', () => {
  test.each([
    'http://localhost:3000',
    'http://127.0.0.1/admin',
    'http://192.168.1.1',
    'http://10.0.0.5/',
    'http://172.16.0.1',
    'http://[::1]/',
    'http://printer.local/',
    'http://8.8.8.8/',
    'http://router/',
  ])('%s', url => expect(fetch(url)).toMatch(/this network|raw IP/))

  test('odd schemes and embedded credentials', () => {
    expect(fetch('file:///etc/passwd')).toMatch(/file: addresses/)
    expect(fetch('https://user:pw@example.com')).toMatch(/credentials/)
  })
  test('URLs carrying a long block of data', () => {
    expect(fetch(`https://example.com/?d=${'a'.repeat(250)}`)).toMatch(/long block/)
  })
})

describe('blocked: carrying data out', () => {
  test('a family phone number in any format', () => {
    expect(search('who owns 555-555-0123')).toMatch(/phone number/)
    expect(fetch('https://example.com/lookup?n=%2B15555550123')).toMatch(/phone number/)
  })
  test('a family email, or any email', () => {
    expect(search('sam.lee@example.com')).toMatch(/email address from/)
    expect(fetch('https://example.com/?e=someone%40else.org')).toMatch(/email address would/)
  })
  test('Chrome checks everything typed, not just URLs', () => {
    expect(chrome('form_input', { ref: 'r1', value: 'call 555 555 0123' })).toMatch(/phone number/)
  })
  test('outside the admin chat, Chrome stays off sites this Mac is signed in to', () => {
    const guest = (url: string) => checkWebCall({ tool_name: 'mcp__claude-in-chrome__navigate', tool_input: { url } }, secrets, { admin: false })
    for (const url of ['https://mail.google.com/mail/u/0/', 'accounts.google.com', 'https://drive.google.com/drive', 'https://www.icloud.com/mail', 'https://claude.ai/recents', 'https://appleid.apple.com']) {
      expect(guest(url)).toMatch(/off limits/)
    }
    for (const url of ['https://www.google.com/search?q=tacos', 'https://maps.google.com', 'https://www.apple.com/iphone', 'https://www.zillow.com', 'https://notgmail.com.example.org']) {
      expect(guest(url)).toBeNull()
    }
    expect(chrome('navigate', { url: 'https://mail.google.com' })).toBeNull() // the admin's own chat
    // Plain page fetches carry no sign-in, so they aren't affected.
    expect(checkWebCall({ tool_name: 'WebFetch', tool_input: { url: 'https://claude.ai' } }, secrets, { admin: false })).toBeNull()
  })
  test('Chrome scripts, uploads, and recordings are always blocked', () => {
    expect(chrome('javascript_tool', { text: '1+1' })).toMatch(/page scripts/)
    expect(chrome('file_upload', { paths: ['/tmp/x'] })).toMatch(/page scripts/)
    expect(chrome('browser_batch', { actions: [{ tool: 'gif_creator' }] })).toMatch(/page scripts/)
    expect(chrome('browser_batch', { actions: [{ tool: 'navigate', url: 'http://192.168.0.1' }] })).toMatch(/this network/)
  })
})
