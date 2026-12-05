// Which model each chat runs on, in one place. config.models sets a default for
// every chat (primary), an optional one for the admin's own DMs (admin), and
// optional ones for specific chats (chats). When a model runs out of usage credits
// the monitor notes it in ~/hal/state/models-out.json, and every chat set to that
// model runs on config.models.fallback until the model answers again.
import { existsSync, readFileSync, rmSync } from 'fs'
import { join } from 'path'
import { adminDmGuids, config, slugOf, STATE_DIR, type Config } from './config.ts'
import { writeJsonAtomic } from './lib.ts'

export const OUT_FILE = join(STATE_DIR, 'models-out.json')
// Before per-chat models, one file named the model every chat should use instead.
export const LEGACY_FILE = join(STATE_DIR, 'model')

// The model config asks for in this chat. Chats are matched by slug, the name of
// their folder, because that's all the monitor knows about a running session.
export function configuredModel(slug: string, c: Config = config()): string {
  for (const [guid, model] of Object.entries(c.models.chats)) if (slugOf(guid) === slug) return model
  if (c.models.admin && adminDmGuids(c).some(g => slugOf(g) === slug)) return c.models.admin
  return c.models.primary
}

// Models currently out of credits, with when each was noticed.
export function readOut(file = OUT_FILE): Record<string, number> {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export function writeOut(out: Record<string, number>, file = OUT_FILE): void {
  if (Object.keys(out).length) writeJsonAtomic(file, out)
  else rmSync(file, { force: true })
}

// An install that was on the fallback when it was updated: carry that over.
export function adoptLegacy(now: number, c: Config = config(), legacy = LEGACY_FILE, file = OUT_FILE): void {
  if (!existsSync(legacy)) return
  const out = readOut(file)
  out[c.models.primary] ??= now
  writeOut(out, file)
  rmSync(legacy, { force: true })
}

const usable = (c: Config) => !!c.models.fallback

// What a model that may be out of credits should be swapped for.
export function standIn(model: string, out: Record<string, number>, c: Config = config()): string {
  return out[model] && usable(c) && model !== c.models.fallback ? c.models.fallback : model
}

// The model this chat should start on right now.
export const effectiveModel = (slug: string, c: Config = config(), out = readOut()) => standIn(configuredModel(slug, c), out, c)

// Chats just hit the credits error. Which models does that newly take out, and did
// any chat hit it with nowhere left to fall back to?
export function planFallback(hitSlugs: string[], out: Record<string, number>, c: Config = config()): { newlyOut: string[]; stuck: string[] } {
  const newlyOut = new Set<string>()
  const stuck = new Set<string>()
  for (const slug of hitSlugs) {
    const model = configuredModel(slug, c)
    // Already swapped, or it is the fallback itself, or there is no fallback: nothing more to try.
    if (out[model] || model === c.models.fallback || !usable(c)) stuck.add(standIn(model, out, c))
    else newlyOut.add(model)
  }
  return { newlyOut: [...newlyOut], stuck: [...stuck] }
}

// The chat folders whose configured model is one of these.
export const slugsOn = (models: string[], slugs: string[], c: Config = config()) => slugs.filter(s => models.includes(configuredModel(s, c)))

// What setup's three questions turn into. A blank or repeated answer means "same
// as the chats' model", and "none" turns the fallback off.
export function modelsFromAnswers(primary: string, admin: string, fallback: string): { primary: string; admin?: string; fallback: string } {
  const p = primary.trim()
  const a = admin.trim()
  const f = fallback.trim()
  return { primary: p, ...(a && a !== p ? { admin: a } : {}), fallback: !f || /^none$/i.test(f) || f === p ? '' : f }
}
