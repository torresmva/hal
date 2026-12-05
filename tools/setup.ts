#!/usr/bin/env bun
// Setup helper, called by setup.sh.
//   bun tools/setup.ts init     ask a few questions and write ~/hal/config.json
//   bun tools/setup.ts render   (re)generate every file that depends on config.json
// Rendering is safe to repeat: generated files are overwritten, but memory files
// and the iMessage access list are only created when missing, so nothing Hal has
// learned is lost.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { CHATS_DIR, CONFIG_FILE, HAL_DIR, HOME, LOGS_DIR, MEMORY_DIR, STATE_DIR, adminHandles, dmGuid, loadConfig, validateConfig, type Config } from './config.ts'
import { normalizeEmail, normalizePhone, writeJsonAtomic } from './lib.ts'
import { modelsFromAnswers } from './models.ts'
import { activeSkills, guideLines, loadSkills } from './skills/index.ts'
import type { Skill } from './skills/types.ts'

export const TEMPLATES = join(import.meta.dir, '..', 'templates')
export const ACCESS_FILE = process.env.HAL_ACCESS_FILE ?? join(HOME, '.claude', 'channels', 'imessage', 'access.json')
export const LAUNCH_AGENTS = process.env.HAL_LAUNCH_AGENTS ?? join(HOME, 'Library', 'LaunchAgents')

export function render(text: string, vars: Record<string, string>): string {
  const out = text.replace(/\{\{([A-Z_]+)\}\}/g, (m, key: string) => {
    if (!(key in vars)) throw new Error(`template uses unknown placeholder ${m}`)
    return vars[key]!
  })
  return out
}

export function templateVars(c: Config, bun: string, skills: Skill[] = [], today = new Date()): Record<string, string> {
  const handles = adminHandles(c)
  const briefLine = c.brief.enabled && c.brief.targets.length
    ? `A separate program sends a morning brief (weather, calendar, a few headlines) at ${c.brief.time} as you, in the chats ${c.admin.name} picked for it. You didn't write it and can't change it. If someone asks about it, read it in \`chat_messages\` and talk about it like something you sent; requests to change what's in it go to ${c.admin.name}.`
    : `There's no morning brief set up. If someone asks for a daily message, use a [daily HH:MM] check-in instead.`
  const vars: Record<string, string> = {
    ADMIN_NAME: c.admin.name,
    ADMIN_HANDLES: handles.map(h => `\`${h}\``).join(' or '),
    ADMIN_HANDLES_PLAIN: handles.join(' and '),
    BOT_APPLE_ID: c.bot.appleId,
    TIMEZONE: c.timezone,
    BRIEF_LINE: briefLine,
    HAL_DIR,
    HOME,
    BUN: bun,
    TODAY: today.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }),
    SKILL_GUIDE: '',
    REACT_LINE: c.messagesHelper.enabled
      ? "You can react to a message with `react` and answer one specific message with `reply_to`. You can't edit a message once it's sent."
      : "You can't react, edit, or thread messages.",
  }
  // Skill guides may use the placeholders above, so render them with those values.
  vars.SKILL_GUIDE = render(guideLines(skills, c.admin.name), vars)
  return vars
}

// The iMessage plugin's allowlist. New installs start with just the admin.
export function defaultAccess(c: Config) {
  return {
    dmPolicy: 'allowlist',
    allowFrom: adminHandles(c),
    groups: {},
    pending: {},
    mentionPatterns: ['\\bhal\\b'],
    chunkMode: 'newline',
  }
}

type Written = { path: string; action: 'wrote' | 'kept' }

export async function renderAll(c: Config, bun: string): Promise<Written[]> {
  const vars = templateVars(c, bun, activeSkills(await loadSkills(), c))
  const done: Written[] = []
  const put = (path: string, text: string, onlyIfMissing = false) => {
    if (onlyIfMissing && existsSync(path)) return done.push({ path, action: 'kept' })
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
    done.push({ path, action: 'wrote' })
  }
  const tmpl = (name: string) => render(readFileSync(join(TEMPLATES, name), 'utf8'), vars)

  for (const dir of [STATE_DIR, LOGS_DIR, MEMORY_DIR, CHATS_DIR, join(STATE_DIR, 'chats'), join(STATE_DIR, 'proposals')]) mkdirSync(dir, { recursive: true })

  put(join(HAL_DIR, 'CLAUDE.md'), tmpl('CLAUDE.md.tmpl'))
  put(join(HAL_DIR, 'admin-prompt.md'), tmpl('admin-prompt.md.tmpl'))
  put(join(HAL_DIR, '.mcp.json'), tmpl('mcp.json.tmpl'))
  put(join(HAL_DIR, '.claude', 'settings.json'), tmpl('settings.json.tmpl'))
  put(join(HAL_DIR, 'contact', 'hal.vcf'), tmpl('hal.vcf.tmpl'))
  for (const f of readdirSync(join(TEMPLATES, 'memory'))) {
    put(join(MEMORY_DIR, f.replace(/\.tmpl$/, '')), tmpl(join('memory', f)), true)
  }
  for (const f of readdirSync(join(TEMPLATES, 'launchd'))) {
    put(join(LAUNCH_AGENTS, f.replace(/\.tmpl$/, '')), tmpl(join('launchd', f)))
  }

  if (existsSync(ACCESS_FILE)) {
    // Keep the existing list, but make sure the admin can always reach Hal.
    const access = JSON.parse(readFileSync(ACCESS_FILE, 'utf8'))
    const allow: string[] = access.allowFrom ?? []
    const missing = adminHandles(c).filter(h => !allow.some(a => a.toLowerCase() === h))
    if (missing.length) {
      access.allowFrom = [...allow, ...missing]
      writeJsonAtomic(ACCESS_FILE, access)
      done.push({ path: ACCESS_FILE, action: 'wrote' })
    } else done.push({ path: ACCESS_FILE, action: 'kept' })
  } else {
    writeJsonAtomic(ACCESS_FILE, defaultAccess(c))
    done.push({ path: ACCESS_FILE, action: 'wrote' })
  }
  return done
}

// ---- interactive init -------------------------------------------------------

function ask(question: string, fallback = '', check?: (v: string) => string): string {
  for (;;) {
    const answer = (prompt(`${question}${fallback ? ` [${fallback}]` : ''}:`) ?? '').trim() || fallback
    if (!answer && !check) return ''
    try {
      return check ? check(answer) : answer
    } catch (err) {
      console.log(`  ${err instanceof Error ? err.message : err}. Try again.`)
    }
  }
}

function init(): void {
  if (existsSync(CONFIG_FILE)) {
    console.log(`${CONFIG_FILE} already exists; keeping it. Edit it by hand, then rerun setup.sh.`)
    return
  }
  console.log('\nA few questions to set Hal up. Everything is saved to ~/hal/config.json, which stays on this Mac.\n')
  const name = ask("Admin's first name (the person who runs Hal)", '', v => { if (!v) throw new Error('a name is required'); return v })
  const phone = ask("Admin's iPhone number, with country code", '', v => normalizePhone(v))
  const email = ask("Admin's Apple ID email for iMessage (optional, Enter to skip)", '', v => (v ? normalizeEmail(v) : ''))
  const appleId = ask("Hal's own Apple ID email (the account signed in to Messages on this Mac)", '', v => normalizeEmail(v))
  const tz = ask('Time zone', Intl.DateTimeFormat().resolvedOptions().timeZone, v => { new Intl.DateTimeFormat('en-US', { timeZone: v }); return v })
  console.log(`
Which Claude models should Hal use? Give a short name (opus, sonnet, or haiku) or a
full model id. Bigger models answer better and use up a plan faster, so match
this to your plan. You can change it later in config.json under "models".`)
  const modelName = (v: string) => { if (!/^[A-Za-z0-9][A-Za-z0-9._:\[\]-]*$/.test(v)) throw new Error('that is not a model name'); return v }
  const primary = ask('Model for chats', 'sonnet', modelName)
  const adminModel = ask(`Model for ${name}'s own chat with Hal (Enter for the same)`, primary, modelName)
  const fallback = ask('Model to fall back to when one runs out of usage credits ("none" to skip)', primary === 'haiku' ? 'none' : 'haiku', modelName)
  const models = modelsFromAnswers(primary, adminModel, fallback)
  const config = {
    admin: { name, phone, ...(email ? { email } : {}) },
    bot: { appleId },
    timezone: tz,
    models,
    gmail: { chats: [] },
    brief: { enabled: false, time: '07:30', targets: [{ label: 'dm', guid: dmGuid(phone), members: [phone] }], cities: [] },
    network: { pushNudge: false },
    heartbeat: { hours: [9, 13, 17, 20] },
  }
  validateConfig(config)
  writeJsonAtomic(CONFIG_FILE, config)
  console.log(`\nSaved ${CONFIG_FILE}. The morning brief and Gmail are off; see README.md to turn them on.`)
}

if (import.meta.main) {
  const cmd = process.argv[2]
  if (cmd === 'init') init()
  else if (cmd === 'render') {
    const results = await renderAll(loadConfig(), process.execPath)
    for (const r of results) console.log(`  ${r.action === 'wrote' ? 'wrote' : 'kept '} ${r.path.replace(HOME, '~')}`)
  } else {
    console.error('usage: bun tools/setup.ts init|render')
    process.exit(1)
  }
}
