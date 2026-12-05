import { describe, expect, test } from 'bun:test'
import { adminDmGuids, adminHandles, adminNumberDm, config, dmGuid, isAdminHandle, projectDirName, slugOf, validateConfig } from '../config.ts'
import { TEST_CONFIG } from './preload.ts'

describe('config', () => {
  test('loads the file and applies defaults', () => {
    const c = config()
    expect(c.admin.name).toBe('Alex')
    expect(c.models).toEqual({ primary: 'claude-fable-5-1', chats: {}, fallback: 'opus' })
    expect(c.heartbeat.hours).toEqual([9, 13, 17, 20])
    expect(c.network.pushNudge).toBe(false)
  })

  test('rejects a config missing what Hal needs', () => {
    expect(() => validateConfig({})).toThrow(/admin.name.*admin.phone.*bot.appleId/)
    expect(() => validateConfig({ ...TEST_CONFIG, admin: { name: 'A', phone: '5555550100' } })).toThrow(/admin.phone/)
    expect(() => validateConfig({ ...TEST_CONFIG, timezone: 'Mars/Olympus' })).toThrow(/timezone/)
    expect(() => validateConfig({ ...TEST_CONFIG, brief: { time: '7am' } })).toThrow(/brief.time/)
    expect(() => validateConfig({ ...TEST_CONFIG, heartbeat: { hours: [25] } })).toThrow(/heartbeat/)
  })

  test('ignores _readme keys like the ones in config.example.json', () => {
    const example = JSON.parse(require('fs').readFileSync(`${import.meta.dir}/../../config.example.json`, 'utf8'))
    expect(validateConfig(example).admin.name).toBe('Alex')
  })

  test('lowercases emails so handle comparisons are case-insensitive', () => {
    const c = validateConfig({ ...TEST_CONFIG, admin: { ...TEST_CONFIG.admin, email: 'Alex@Example.COM' } })
    expect(c.admin.email).toBe('alex@example.com')
    expect(isAdminHandle('ALEX@example.com', c)).toBe(true)
  })

  test('admin handles and DM guids', () => {
    const c = config()
    expect(adminHandles(c)).toEqual(['+15555550100', 'alex@example.com'])
    expect(adminDmGuids(c)).toEqual(['iMessage;-;+15555550100', 'iMessage;-;alex@example.com'])
    expect(adminNumberDm(c)).toBe('iMessage;-;+15555550100')
    expect(isAdminHandle('+15555550199', c)).toBe(false)
    const noEmail = validateConfig({ ...TEST_CONFIG, admin: { name: 'A', phone: '+15555550100' } })
    expect(adminHandles(noEmail)).toEqual(['+15555550100'])
  })

  test('slug and project-dir naming match what Claude Code and the router use', () => {
    expect(slugOf('iMessage;+;chat123')).toBe('iMessage___chat123')
    expect(slugOf('iMessage;-;+15555550100')).toBe('iMessage____15555550100')
    expect(projectDirName('/Users/sam/hal')).toBe('-Users-sam-hal')
    expect(projectDirName('/Users/sam.lee/hal')).toBe('-Users-sam-lee-hal')
    expect(dmGuid('+1555')).toBe('iMessage;-;+1555')
  })
})
