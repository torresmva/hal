import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { config, slugOf, validateConfig, type Config } from '../config.ts'
import { adoptLegacy, configuredModel, effectiveModel, modelsFromAnswers, planFallback, readOut, slugsOn, standIn, writeOut } from '../models.ts'
import { TEST_CONFIG } from './preload.ts'

const ADMIN_DM = slugOf('iMessage;-;+15555550100')
const ADMIN_EMAIL_DM = slugOf('iMessage;-;alex@example.com')
const GROUP = slugOf('iMessage;+;chat111')
const KIDS = slugOf('iMessage;+;chat222')
const OTHER = slugOf('iMessage;-;+15555550199')
const withModels = (models: Partial<Config['models']>): Config => ({ ...config(), models: { primary: 'sonnet', chats: {}, fallback: 'haiku', ...models } })
const tiered = withModels({ admin: 'opus', chats: { 'iMessage;+;chat222': 'haiku' } })

describe('which model a chat is set to', () => {
  test('every chat gets primary when nothing else is set', () => {
    const c = withModels({})
    for (const slug of [ADMIN_DM, ADMIN_EMAIL_DM, GROUP, OTHER]) expect(configuredModel(slug, c)).toBe('sonnet')
  })

  test("the admin's own DMs get the admin model, and nobody else does", () => {
    expect(configuredModel(ADMIN_DM, tiered)).toBe('opus')
    expect(configuredModel(ADMIN_EMAIL_DM, tiered)).toBe('opus')
    expect(configuredModel(GROUP, tiered)).toBe('sonnet')
    expect(configuredModel(OTHER, tiered)).toBe('sonnet')
  })

  test('a per-chat model wins, even over the admin model', () => {
    expect(configuredModel(KIDS, tiered)).toBe('haiku')
    const c = withModels({ admin: 'opus', chats: { 'iMessage;-;+15555550100': 'sonnet-custom' } })
    expect(configuredModel(ADMIN_DM, c)).toBe('sonnet-custom')
    expect(configuredModel(ADMIN_EMAIL_DM, c)).toBe('opus')
  })

  test('an older config with only primary and fallback still works', () => {
    expect(config().models).toEqual({ primary: 'claude-fable-5-1', chats: {}, fallback: 'opus' })
    expect(configuredModel(ADMIN_DM)).toBe('claude-fable-5-1')
    expect(effectiveModel(OTHER, config(), {})).toBe('claude-fable-5-1')
  })
})

describe('falling back when a model is out of credits', () => {
  test('only chats set to that model move to the fallback', () => {
    const out = { opus: 1 }
    expect(effectiveModel(ADMIN_DM, tiered, out)).toBe('haiku')
    expect(effectiveModel(GROUP, tiered, out)).toBe('sonnet')
    expect(effectiveModel(KIDS, tiered, out)).toBe('haiku')
    expect(effectiveModel(GROUP, tiered, {})).toBe('sonnet')
  })

  test('no fallback configured, or the fallback itself, stays put', () => {
    expect(standIn('sonnet', { sonnet: 1 }, withModels({ fallback: '' }))).toBe('sonnet')
    expect(standIn('haiku', { haiku: 1 }, tiered)).toBe('haiku')
  })

  test('a credits error takes out the models those chats were on', () => {
    expect(planFallback([ADMIN_DM], {}, tiered)).toEqual({ newlyOut: ['opus'], stuck: [] })
    expect(planFallback([ADMIN_DM, ADMIN_EMAIL_DM, GROUP], {}, tiered)).toEqual({ newlyOut: ['opus', 'sonnet'], stuck: [] })
  })

  test('a chat already on the fallback, set to the fallback, or without one is stuck', () => {
    expect(planFallback([ADMIN_DM], { opus: 1 }, tiered)).toEqual({ newlyOut: [], stuck: ['haiku'] })
    expect(planFallback([KIDS], {}, tiered)).toEqual({ newlyOut: [], stuck: ['haiku'] })
    expect(planFallback([GROUP], {}, withModels({ fallback: '' }))).toEqual({ newlyOut: [], stuck: ['sonnet'] })
    expect(planFallback([GROUP, ADMIN_DM], { opus: 1 }, tiered)).toEqual({ newlyOut: ['sonnet'], stuck: ['haiku'] })
  })

  test('slugsOn picks the chats to restart', () => {
    const all = [ADMIN_DM, ADMIN_EMAIL_DM, GROUP, KIDS, OTHER]
    expect(slugsOn(['opus'], all, tiered)).toEqual([ADMIN_DM, ADMIN_EMAIL_DM])
    expect(slugsOn(['sonnet', 'haiku'], all, tiered)).toEqual([GROUP, KIDS, OTHER])
    expect(slugsOn([], all, tiered)).toEqual([])
  })

  test('the out list is saved, removed when empty, and survives a damaged file', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'hal-models-')), 'models-out.json')
    expect(readOut(file)).toEqual({})
    writeOut({ opus: 123 }, file)
    expect(readOut(file)).toEqual({ opus: 123 })
    writeOut({}, file)
    expect(existsSync(file)).toBe(false)
    writeFileSync(file, 'not json')
    expect(readOut(file)).toEqual({})
    writeFileSync(file, '["opus"]')
    expect(readOut(file)).toEqual({})
  })

  test('an install that was on the old single fallback file carries over', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hal-models-'))
    const legacy = join(dir, 'model'), file = join(dir, 'models-out.json')
    adoptLegacy(500, tiered, legacy, file)
    expect(existsSync(file)).toBe(false)
    writeFileSync(legacy, 'haiku\n')
    adoptLegacy(500, tiered, legacy, file)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ sonnet: 500 })
    expect(existsSync(legacy)).toBe(false)
  })
})

describe('models in config', () => {
  const base = { ...TEST_CONFIG }
  test('accepts a tiered setup and keeps it as written', () => {
    const c = validateConfig({ ...base, models: { primary: 'sonnet', admin: 'claude-opus-5-5', chats: { 'iMessage;+;chat222': 'haiku' }, fallback: '' } })
    expect(c.models).toEqual({ primary: 'sonnet', admin: 'claude-opus-5-5', chats: { 'iMessage;+;chat222': 'haiku' }, fallback: '' })
    expect(validateConfig({ ...base, models: { primary: 'opus[1m]' } }).models.fallback).toBe('opus')
  })

  test('rejects values that are not model names', () => {
    const bad = (models: unknown) => () => validateConfig({ ...base, models })
    expect(bad({ primary: '' })).toThrow(/models\.primary/)
    expect(bad({ primary: 'sonnet; rm -rf ~' })).toThrow(/models\.primary/)
    expect(bad({ primary: '--dangerously-skip-permissions' })).toThrow(/models\.primary/)
    expect(bad({ admin: 'two words' })).toThrow(/models\.admin/)
    expect(bad({ fallback: 7 })).toThrow(/models\.fallback/)
    expect(bad({ chats: ['haiku'] })).toThrow(/models\.chats/)
    expect(bad({ chats: { 'iMessage;+;chat222': '' } })).toThrow(/models\.chats\["iMessage;\+;chat222"\]/)
  })

  test("setup's answers become the models block", () => {
    expect(modelsFromAnswers('sonnet', 'opus', 'haiku')).toEqual({ primary: 'sonnet', admin: 'opus', fallback: 'haiku' })
    expect(modelsFromAnswers('sonnet', 'sonnet', 'haiku')).toEqual({ primary: 'sonnet', fallback: 'haiku' })
    expect(modelsFromAnswers(' sonnet ', '', 'None')).toEqual({ primary: 'sonnet', fallback: '' })
    expect(modelsFromAnswers('haiku', 'opus', 'haiku')).toEqual({ primary: 'haiku', admin: 'opus', fallback: '' })
    for (const m of [modelsFromAnswers('sonnet', 'opus', 'haiku'), modelsFromAnswers('haiku', '', 'none')]) {
      expect(() => validateConfig({ ...base, models: m })).not.toThrow()
    }
  })
})

describe('config-get model', () => {
  test('prints the model a chat should start on, for hal-chat.sh', () => {
    const run = (slug: string) => Bun.spawnSync([process.execPath, join(import.meta.dir, '..', 'config-get.ts'), 'model', slug], { env: process.env })
    const r = run(ADMIN_DM)
    expect(r.exitCode).toBe(0)
    expect(r.stdout.toString().trim()).toBe('claude-fable-5-1')
  })
})
