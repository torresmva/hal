// Everything that differs from one household to the next lives in ~/hal/config.json,
// written by setup.sh. Nothing personal is hardcoded in the code itself.
import { existsSync, readFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

export type BriefTarget = { label: string; guid: string; members: string[] }
// shrug: optional words for when the weather won't load (default "Look out a window.").
export type City = { name: string; emoji: string; lat: number; lon: number; tz: string; shrug?: string }

export type Config = {
  admin: { name: string; phone: string; email?: string }
  bot: { appleId: string }
  timezone: string
  // primary: every chat's model unless said otherwise. admin: the admin's own DMs.
  // chats: specific chats, by chat id. fallback: what a chat runs on while its model
  // is out of usage credits ("" for none). Resolved in models.ts.
  models: { primary: string; admin?: string; chats: Record<string, string>; fallback: string }
  gmail: { chats: { guid: string; approvers: string[] }[] }
  brief: { enabled: boolean; time: string; targets: BriefTarget[]; cities: City[] }
  network: { pushNudge: boolean }
  heartbeat: { hours: number[] }
  // A shared iCloud calendar Hal can manage. collection is its CalDAV id in Hal's
  // calendar home (bun tools/calendar-setup.ts lists them); each chat lists the
  // handles whose "yes" approves an edit or delete there.
  calendar: { enabled: boolean; collection: string; chats: { guid: string; approvers: string[] }[] }
  // Google Maps Platform (Routes, Places, Weather) with a key in ~/hal/state/google-api-key.
  // homeAddress is the default starting point; chats are where the lookup tools work.
  google: { enabled: boolean; homeAddress: string; chats: string[] }
  // Automatic "leave by" texts for timed calendar events that have a location, sent to
  // one chat whose members must be exactly `members`. Needs calendar and google.
  leaveBy: { enabled: boolean; minutesBefore: number; chat: string; members: string[] }
  // A file store and expense ledger, files/ in each chat's own folder, so stores never
  // cross between chats. chats lists where the tools work; empty means every chat.
  files: { enabled: boolean; chats: string[] }
  // A helper of Hal's own loaded into Messages: typing dots while he works, read
  // receipts, tapbacks, and threaded replies. Off unless you turn it on, because it
  // needs macOS protections switched off (README: Messages helper).
  messagesHelper: { enabled: boolean }
  // Chats besides the admin's own DM that may drive this Mac's Chrome. There the
  // web guard also keeps Hal off sites this Mac is signed in to (guard.ts).
  browser: { chats: string[] }
}

export const HOME = process.env.HAL_HOME ?? homedir()
export const HAL_DIR = process.env.HAL_DIR ?? join(HOME, 'hal')
export const CHATS_DIR = process.env.HAL_CHATS_DIR ?? join(HOME, 'hal-chats')
export const STATE_DIR = join(HAL_DIR, 'state')
export const LOGS_DIR = join(HAL_DIR, 'logs')
export const MEMORY_DIR = join(HAL_DIR, 'memory')
export const CONFIG_FILE = process.env.HAL_CONFIG ?? join(HAL_DIR, 'config.json')
export const CHAT_DB = process.env.HAL_CHAT_DB ?? join(HOME, 'Library', 'Messages', 'chat.db')

// Claude Code keeps each project's transcripts under ~/.claude/projects/<path with
// every non-alphanumeric character turned into "-">.
export const projectDirName = (path: string) => path.replace(/[^A-Za-z0-9]/g, '-')
export const TRANSCRIPTS_DIR = join(HOME, '.claude', 'projects', projectDirName(HAL_DIR))
export const SETUP_TRANSCRIPTS_DIR = join(HOME, '.claude', 'projects', projectDirName(HOME))

export const slugOf = (guid: string) => guid.replace(/[^A-Za-z0-9]/g, '_')
export const dmGuid = (handle: string) => `iMessage;-;${handle}`

const DEFAULTS = {
  timezone: 'America/New_York',
  models: { primary: 'claude-fable-5-1', chats: {} as Record<string, string>, fallback: 'opus' },
  gmail: { chats: [] },
  brief: { enabled: false, time: '07:30', targets: [], cities: [] },
  network: { pushNudge: false },
  heartbeat: { hours: [9, 13, 17, 20] },
  calendar: { enabled: false, collection: '', chats: [] },
  google: { enabled: false, homeAddress: '', chats: [] },
  leaveBy: { enabled: false, minutesBefore: 15, chat: '', members: [] },
  files: { enabled: false, chats: [] as string[] },
  messagesHelper: { enabled: false },
  browser: { chats: [] as string[] },
}

export function validateConfig(raw: unknown): Config {
  const c = (raw ?? {}) as Partial<Config>
  const problems: string[] = []
  if (!c.admin?.name) problems.push('admin.name is required')
  if (!/^\+\d{8,15}$/.test(c.admin?.phone ?? '')) problems.push('admin.phone must look like +15555550100')
  if (c.admin?.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.admin.email)) problems.push('admin.email is not an email address')
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.bot?.appleId ?? '')) problems.push("bot.appleId must be Hal's own Apple ID email")
  const timezone = c.timezone ?? DEFAULTS.timezone
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone })
  } catch {
    problems.push(`timezone "${timezone}" is not a valid IANA zone`)
  }
  const models = { ...DEFAULTS.models, ...(c.models ?? {}) }
  const modelName = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:\[\]-]*$/.test(v)
  if (!modelName(models.primary)) problems.push('models.primary must be a model name, like claude-sonnet-5-5 or sonnet')
  if (models.admin !== undefined && !modelName(models.admin)) problems.push('models.admin must be a model name (or leave it out to use models.primary)')
  if (models.fallback !== '' && !modelName(models.fallback)) problems.push('models.fallback must be a model name, or "" for no fallback')
  if (!models.chats || typeof models.chats !== 'object' || Array.isArray(models.chats)) problems.push('models.chats must map chat ids to model names')
  else for (const [guid, m] of Object.entries(models.chats)) if (!guid || !modelName(m)) problems.push(`models.chats["${guid}"] must be a model name`)
  const brief = { ...DEFAULTS.brief, ...(c.brief ?? {}) }
  if (!/^\d\d:\d\d$/.test(brief.time)) problems.push('brief.time must be HH:MM')
  const hours = c.heartbeat?.hours ?? DEFAULTS.heartbeat.hours
  if (!Array.isArray(hours) || hours.some(h => !Number.isInteger(h) || h < 0 || h > 23)) problems.push('heartbeat.hours must be whole hours 0-23')
  const calendar = { ...DEFAULTS.calendar, ...(c.calendar ?? {}) }
  if (calendar.enabled) {
    if (!/^[\w-]{8,}$/.test(calendar.collection)) problems.push('calendar.collection must be a calendar id from tools/calendar-setup.ts')
    if (!calendar.chats.length || calendar.chats.some(ch => !ch.guid || !ch.approvers?.length)) problems.push('calendar.chats needs at least one chat, each with approvers')
  }
  const google = { ...DEFAULTS.google, ...(c.google ?? {}) }
  if (google.enabled && !google.homeAddress.trim()) problems.push('google.homeAddress is required when google is enabled')
  const leaveBy = { ...DEFAULTS.leaveBy, ...(c.leaveBy ?? {}) }
  if (leaveBy.enabled) {
    if (!google.enabled || !calendar.enabled) problems.push('leaveBy needs both calendar and google enabled')
    if (!leaveBy.chat || !leaveBy.members.length) problems.push('leaveBy.chat and leaveBy.members are required')
    if (!(leaveBy.minutesBefore >= 0 && leaveBy.minutesBefore <= 120)) problems.push('leaveBy.minutesBefore must be 0-120')
  }
  const files = { ...DEFAULTS.files, ...(c.files ?? {}) }
  if (!Array.isArray(files.chats) || files.chats.some(g => typeof g !== 'string' || !g)) problems.push('files.chats must be a list of chat ids')
  const messagesHelper = { enabled: c.messagesHelper?.enabled === true }
  if (c.messagesHelper?.enabled !== undefined && typeof c.messagesHelper.enabled !== 'boolean') problems.push('messagesHelper.enabled must be true or false')
  const browser = { ...DEFAULTS.browser, ...(c.browser ?? {}) }
  if (!Array.isArray(browser.chats) || browser.chats.some(g => typeof g !== 'string' || !g)) problems.push('browser.chats must be a list of chat ids')
  if (problems.length) throw new Error(`${CONFIG_FILE}: ${problems.join('; ')}`)
  return {
    admin: { name: c.admin!.name, phone: c.admin!.phone, email: c.admin!.email?.toLowerCase() || undefined },
    bot: { appleId: c.bot!.appleId.toLowerCase() },
    timezone,
    models,
    gmail: { ...DEFAULTS.gmail, ...(c.gmail ?? {}) },
    brief,
    network: { ...DEFAULTS.network, ...(c.network ?? {}) },
    heartbeat: { ...DEFAULTS.heartbeat, ...(c.heartbeat ?? {}) },
    calendar,
    google,
    leaveBy,
    files,
    messagesHelper,
    browser,
  }
}

export function loadConfig(path = CONFIG_FILE): Config {
  if (!existsSync(path)) throw new Error(`${path} is missing. Run ~/hal/setup.sh first.`)
  return validateConfig(JSON.parse(readFileSync(path, 'utf8')))
}

let cached: Config | null = null
export function config(): Config {
  return (cached ??= loadConfig())
}

// Test hook: use a different config without touching the file system.
export function setConfigForTests(c: Config | null): void {
  cached = c
}

// Whether Hal shows the typing indicator and read receipts in this chat: one-to-one
// chats only. Messages (checked on macOS 15) refuses to send typing in a group
// chat, and groups don't show read receipts.
export const typingIn = (guid: string, c: Config = config()) => c.messagesHelper.enabled && guid.includes(';-;')

// Where the helper inside Messages looks for work. Messages is sandboxed, so this
// is inside its container: typing/ holds the markers, commands/ the one-off actions.
export const HELPER_DIR = process.env.HAL_HELPER_DIR ?? join(HOME, 'Library', 'Containers', 'com.apple.MobileSMS', 'Data', 'hal', 'state')

export const adminHandles = (c = config()) => [c.admin.phone, c.admin.email].filter((h): h is string => !!h).map(h => h.toLowerCase())
export const isAdminHandle = (handle: string, c = config()) => adminHandles(c).includes(handle.toLowerCase())
export const adminDmGuids = (c = config()) => adminHandles(c).map(dmGuid)
// The admin's phone-number DM is the one with Chrome and the status tools.
export const adminNumberDm = (c = config()) => dmGuid(c.admin.phone)
// Chats that may drive Chrome: the admin's phone-number DM, and any in config.browser.
export const browserIn = (guid: string, c = config()) => guid === adminNumberDm(c) || c.browser.chats.includes(guid)
