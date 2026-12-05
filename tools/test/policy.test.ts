import { describe, expect, test } from 'bun:test'
import { browserIn, config, slugOf, validateConfig } from '../config.ts'
import { TEST_CONFIG } from './preload.ts'
import { gmailApprovers, gmailChatSlugs, permissionsFor, sameMembers } from '../policy.ts'

const ADMIN_DM = slugOf('iMessage;-;+15555550100')
const ADMIN_EMAIL_DM = slugOf('iMessage;-;alex@example.com')
const GROUP = slugOf('iMessage;+;chat111')
const OTHER = slugOf('iMessage;-;+15555550199')

describe('permissionsFor', () => {
  test('no chat ever gets a shell or reads Hal\'s internals', () => {
    for (const [slug, admin] of [[ADMIN_DM, true], [ADMIN_EMAIL_DM, true], [GROUP, false], [OTHER, false]] as const) {
      const p = permissionsFor(slug, admin)
      expect(p.deny).toContain('Bash')
      expect(p.deny).toContain('Read(~/.claude/**)')
      expect(p.deny).toContain('Read(~/hal/config.json)')
      expect(p.deny).toContain('Read(~/hal/patches/**)')
      expect(p.deny).toContain('Read(~/Library/**)')
      expect(p.deny).toContain('Edit(~/hal/tools/**)')
      expect(p.allow).not.toContain('Bash')
    }
  })
  test('each chat can only touch its own folder', () => {
    const p = permissionsFor(OTHER, false)
    expect(p.allow).toEqual([`Read(~/hal-chats/${OTHER}/**)`, `Edit(~/hal-chats/${OTHER}/**)`])
  })
  test('only admin DMs can edit memory', () => {
    expect(permissionsFor(ADMIN_EMAIL_DM, true).allow).toContain('Edit(~/hal/memory/**)')
    expect(permissionsFor(GROUP, false).allow).not.toContain('Edit(~/hal/memory/**)')
  })
  test('Chrome also in the chats listed in config.browser, and nowhere else', () => {
    const c = { ...config(), browser: { chats: ['iMessage;+;chat111'] } }
    expect(permissionsFor(GROUP, false, c).allow).toContain('mcp__claude-in-chrome__*')
    expect(permissionsFor(ADMIN_DM, true, c).allow).toContain('mcp__claude-in-chrome__*')
    expect(permissionsFor(OTHER, false, c).allow).not.toContain('mcp__claude-in-chrome__*')
    expect(browserIn('iMessage;+;chat111', c)).toBe(true)
    expect(browserIn('iMessage;-;+15555550199', c)).toBe(false)
    expect(browserIn('iMessage;-;+15555550100')).toBe(true)
    expect(() => validateConfig({ ...TEST_CONFIG, browser: { chats: 'everyone' } })).toThrow(/browser\.chats/)
  })
  test('Chrome only in the admin phone-number DM', () => {
    expect(permissionsFor(ADMIN_DM, true).allow).toContain('mcp__claude-in-chrome__*')
    expect(permissionsFor(ADMIN_EMAIL_DM, true).allow).not.toContain('mcp__claude-in-chrome__*')
    expect(permissionsFor(GROUP, false).allow).not.toContain('mcp__claude-in-chrome__*')
  })
  test('Gmail is allowed in configured chats and denied everywhere else', () => {
    expect(permissionsFor(GROUP, false).allow).toContain('mcp__claude_ai_Gmail')
    expect(permissionsFor(GROUP, false).deny).not.toContain('mcp__claude_ai_Gmail')
    expect(permissionsFor(OTHER, false).deny).toContain('mcp__claude_ai_Gmail')
    expect(permissionsFor(ADMIN_EMAIL_DM, true).deny).toContain('mcp__claude_ai_Gmail')
  })
})

describe('gmail approvers', () => {
  test('come from config, null for unlisted chats', () => {
    expect(gmailApprovers('iMessage;+;chat111')).toEqual(['+15555550100', '+15555550101'])
    expect(gmailApprovers('iMessage;-;+15555550100')).toEqual(['+15555550100'])
    expect(gmailApprovers('iMessage;-;+15555550199')).toBeNull()
    expect(gmailApprovers('')).toBeNull()
    expect(gmailChatSlugs().size).toBe(2)
  })
})

describe('sameMembers', () => {
  test('order, duplicates, and case do not matter', () => {
    expect(sameMembers(['+2', '+1', '+1'], ['+1', '+2'])).toBe(true)
    expect(sameMembers(['A@x.com'], ['a@x.com'])).toBe(true)
  })
  test('an extra or missing member fails', () => {
    expect(sameMembers(['+1', '+2', '+3'], ['+1', '+2'])).toBe(false)
    expect(sameMembers(['+1'], ['+1', '+2'])).toBe(false)
    expect(sameMembers([], ['+1'])).toBe(false)
  })
})
