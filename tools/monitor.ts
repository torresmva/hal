#!/usr/bin/env bun
// Watches the Mac and Hal, and texts the admin when something is wrong. It's plain
// code on purpose, so alerts still go out when Claude is the thing that's broken.
import { Database } from 'bun:sqlite'
import { spawn, spawnSync } from 'child_process'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { CHAT_DB, CHATS_DIR, config, HAL_DIR, HOME, LOGS_DIR, STATE_DIR, TRANSCRIPTS_DIR } from './config.ts'
import { readAccess, sendText, singleInstance, writeJsonAtomic } from './lib.ts'
import { dueTasks, pruneFired } from './tasks.ts'

singleInstance('monitor')

const cfg = config()
const ADMIN = cfg.admin.phone
const STATE_FILE = join(STATE_DIR, 'monitor.json')
const SCREEN_DIR = join(STATE_DIR, 'monitor-screens')
const PROOF_LOG = join(LOGS_DIR, 'power-proof.log')
const RESTART_LOG = join(LOGS_DIR, 'restarts.log')
const DELAY_LOG = join(LOGS_DIR, 'text-delay.log')
const NETWORK_LOG = join(LOGS_DIR, 'network-proof.log')
const gateway = /gateway: (\S+)/.exec(
  spawnSync('/sbin/route', ['-n', 'get', 'default'], { encoding: 'utf8' }).stdout ?? '',
)?.[1]
const TICK_MS = 30_000
const HOUR = 3_600_000
mkdirSync(SCREEN_DIR, { recursive: true })

type State = {
  lastTick: number
  source: string | null
  batteryBand: number | null
  bootTime: number | null
  offlineSince: number | null
  lastErrorRow: number
  answeredAlerts: number
  cooldowns: Record<string, number>
  missing: Record<string, number>
  disconnectedTicks?: number
  lastInboundRow?: number
  networkDrops?: number[]
  lastLoginCheck?: number
  loggedIn?: boolean
  planAlerts?: Record<string, string>
  creditsSeenAt?: string
  lastFableProbe?: number
  catchUp?: Record<string, number>
  firedTasks?: Record<string, number>
}

function load(): State {
  const blank: State = {
    lastTick: 0, source: null, batteryBand: null, bootTime: null, offlineSince: null,
    lastErrorRow: 0, answeredAlerts: 0, cooldowns: {}, missing: {},
  }
  try {
    return { ...blank, ...(JSON.parse(readFileSync(STATE_FILE, 'utf8')) as Partial<State>) }
  } catch {
    return blank
  }
}

const state = load()
const db = new Database(CHAT_DB, { readonly: true })
const log = (line: string) => process.stdout.write(`${new Date().toISOString()} ${line}\n`)
const run = (cmd: string, ...args: string[]) =>
  spawnSync(cmd, args, { encoding: 'utf8', timeout: 20_000 }).stdout ?? ''
const minutes = (ms: number) => `${Math.round(ms / 60_000)} min`

function text(body: string): void {
  try {
    sendText(ADMIN, `🦝 Hal alert: ${body}`)
    log(`alert: ${body}`)
  } catch (err) {
    log(`could not send alert (${body}): ${err}`)
  }
}

// Sends an alert unless the same one went out within the cooldown.
function alert(key: string, body: string, cooldownMs = 6 * HOUR): void {
  const now = Date.now()
  if (now - (state.cooldowns[key] ?? 0) < cooldownMs) return
  state.cooldowns[key] = now
  text(body)
}

type Power = { source: string; percent: number | null; remaining: string }

function readPower(): Power {
  const out = run('/usr/bin/pmset', '-g', 'batt')
  const source = out.includes('AC Power') ? 'AC' : out.includes('Battery Power') ? 'battery' : 'unknown'
  const percent = /(\d+)%/.exec(out)
  const remaining = /(\d+:\d+) remaining/.exec(out)
  return { source, percent: percent ? Number(percent[1]) : null, remaining: remaining?.[1] ?? '' }
}

function checkPower(p: Power): void {
  if (state.source && p.source !== state.source && p.source !== 'unknown') {
    if (p.source === 'battery') {
      text(`I just went on BATTERY at ${p.percent}%. Is the power out or did the charger come loose?`)
    } else {
      text(`Back on wall power at ${p.percent}%.`)
    }
    state.batteryBand = null
  }
  if (p.source !== 'unknown') state.source = p.source
  if (p.source === 'battery' && p.percent !== null) {
    const band = [50, 20, 10, 5].filter(b => p.percent! <= b).pop() ?? null
    if (band !== null && band !== state.batteryBand) {
      const left = p.remaining && p.remaining !== '0:00' ? `, about ${p.remaining} left` : ''
      text(`battery is down to ${p.percent}% and still not charging${left}.`)
      state.batteryBand = band
    }
  }
}

function checkSleep(now: number): void {
  if (state.lastTick && now - state.lastTick > 3 * 60_000) {
    text(`this Mac stopped for ${minutes(now - state.lastTick)} (asleep or frozen), and I just came back.`)
  }
  const disabled = /SleepDisabled\s+1/.test(run('/usr/bin/pmset', '-g'))
  if (!disabled) alert('sleep-enabled', `sleep isn't disabled, so closing the lid will put me to sleep.`, 12 * HOUR)
}

function checkBoot(): void {
  const m = /sec = (\d+)/.exec(run('/usr/sbin/sysctl', '-n', 'kern.boottime'))
  if (!m) return
  const boot = Number(m[1])
  // The reported boot time can shift slightly when the clock syncs, so only a real
  // jump counts as a reboot.
  if (state.bootTime && Math.abs(boot - state.bootTime) > 300) text(`this Mac restarted, and I'm back up.`)
  if (!state.bootTime || Math.abs(boot - state.bootTime) > 300) state.bootTime = boot
}

function checkResources(): void {
  const df = /(\d+)%/.exec(run('/bin/df', '-h', '/').split('\n')[1] ?? '')
  if (df && Number(df[1]) >= 90) alert('disk', `the disk is ${df[1]}% full.`)
  const mem = /free percentage: (\d+)%/.exec(run('/usr/bin/memory_pressure'))
  if (mem && Number(mem[1]) < 10) alert('memory', `memory is running out, only ${mem[1]}% free.`)
  const therm = /CPU_Speed_Limit\s*=\s*(\d+)/.exec(run('/usr/bin/pmset', '-g', 'therm'))
  if (therm && Number(therm[1]) < 70) {
    alert('heat', `I'm overheating and the CPU is throttled to ${therm[1]}%. If the lid is closed, give me some air.`)
  }
}

function checkNetwork(now: number): void {
  const up = spawnSync('/sbin/ping', ['-c', '1', '-t', '4', '1.1.1.1']).status === 0
  const gatewayUp = gateway ? spawnSync('/sbin/ping', ['-c', '1', '-t', '2', gateway]).status === 0 : false
  const signal = /Signal \/ Noise: (-?\d+) dBm \/ (-?\d+) dBm/.exec(run('/usr/sbin/system_profiler', 'SPAirPortDataType'))
  const push = spawnSync('/usr/bin/nc', ['-z', '-G', '3', 'courier.push.apple.com', '5223']).status === 0
  appendFileSync(
    NETWORK_LOG,
    `${Math.floor(now / 1000)}\t${lidState()}\t${up ? 1 : 0}\t${gatewayUp ? 1 : 0}\t${push ? 1 : 0}\t${signal?.[1] ?? ''}\t${signal?.[2] ?? ''}\n`,
  )
  // Short repeated drops never add up to one long outage, so count them too.
  state.networkDrops = (state.networkDrops ?? []).filter(t => now - t < 10 * 60_000)
  if (!up) {
    state.networkDrops.push(now)
    if (state.networkDrops.length >= 3) alert('network-flapping', `the internet keeps dropping (${state.networkDrops.length} times in 10 minutes), so texts may be delayed.`, HOUR)
    if (!state.offlineSince) state.offlineSince = now
    log('network down')
    return
  }
  if (state.offlineSince) {
    const gap = now - state.offlineSince
    state.offlineSince = null
    if (gap > 2 * 60_000) text(`the internet was down for ${minutes(gap)}, and it's back. Texts sent meanwhile may be delayed.`)
  }
}

function expectedSessions(): string[] {
  const access = readAccess()
  const guids = new Set(Object.keys(access.groups))
  const q = db.query<{ guid: string }, [string]>(
    `SELECT guid FROM chat WHERE style = 45 AND guid LIKE 'iMessage;%' AND LOWER(chat_identifier) = ?`,
  )
  for (const h of access.allowFrom) for (const { guid } of q.all(h.toLowerCase())) guids.add(guid)
  return [...guids].map(g => 'hal-chat-' + g.replace(/[^A-Za-z0-9]/g, '_'))
}

function checkSessions(now: number): void {
  const listing = run('/usr/bin/screen', '-ls')
  for (const name of expectedSessions()) {
    if (listing.includes(`.${name}\t`) || listing.includes(`.${name} `)) {
      delete state.missing[name]
      // Look for usage-limit and login problems on the session's screen.
      const file = join(SCREEN_DIR, name + '.txt')
      run('/usr/bin/screen', '-S', name, '-p', '0', '-X', 'hardcopy', file)
      try {
        if (existsSync(file) && now - statSync(file).mtimeMs < 60_000) {
          const tail = readFileSync(file, 'latin1').split('\n').filter(l => l.trim()).slice(-8).join(' ')
          if (/hit your .*limit|usage limit reached|limit reached|please run \/login|not logged in|invalid api key|API Error|authentication_error|OAuth token|Autocompact is thrashing|out of usage credits/i.test(tail)) {
            alert(`screen-${name}`, `${name} looks stuck on an error: "${tail.slice(-160).trim()}"`, 2 * HOUR)
          }
        }
      } catch {}
    } else {
      state.missing[name] ??= now
      if (now - state.missing[name]! > 2 * 60_000) alert(`missing-${name}`, `${name} has been down for over 2 minutes.`, HOUR)
    }
  }
  if (!listing.includes('.halbot')) alert('halbot', `my main session is gone.`, HOUR)
  if (spawnSync('/usr/bin/pgrep', ['-xq', 'Messages']).status !== 0) alert('messages', `Messages isn't running.`, HOUR)
  try {
    const recent = readFileSync(RESTART_LOG, 'utf8').split('\n').slice(-40).filter(l => {
      const t = Date.parse(l.slice(0, 19).replace(' ', 'T'))
      return t && now - t < 10 * 60_000
    })
    if (recent.length >= 6) alert('crash-loop', `sessions restarted ${recent.length} times in 10 minutes, so something's crash-looping.`, HOUR)
  } catch {}
}

function checkMessages(): void {
  // Sends that Messages marked as failed.
  const failed = db
    .query<{ rowid: number }, [number]>(
      `SELECT ROWID AS rowid FROM message WHERE is_from_me = 1 AND error != 0 AND ROWID > ? ORDER BY ROWID DESC LIMIT 1`,
    )
    .get(state.lastErrorRow)
  if (failed) {
    if (state.lastErrorRow) alert('send-failed', `a text I sent failed to deliver. Check Messages on this Mac.`, HOUR)
    state.lastErrorRow = failed.rowid
  }
  // A DM still waiting for an answer after 10 minutes.
  const waiting = db
    .query<{ rowid: number; who: string }, []>(
      `SELECT m.ROWID AS rowid, h.id AS who
       FROM message m
       JOIN handle h ON h.ROWID = m.handle_id
       JOIN chat_message_join j ON j.message_id = m.ROWID
       JOIN chat c ON c.ROWID = j.chat_id
       WHERE c.style = 45 AND m.is_from_me = 0 AND m.service = 'iMessage'
         AND m.date / 1000000000 + 978307200 BETWEEN unixepoch() - 3600 AND unixepoch() - 600
         AND COALESCE(m.text, '') NOT LIKE 'approve %' AND COALESCE(m.text, '') NOT LIKE 'deny %'
         AND COALESCE(m.text, '') NOT LIKE 'remove %'
         AND COALESCE(m.text, '') NOT LIKE 'hal-probe %'
         AND NOT EXISTS (
           SELECT 1 FROM message r JOIN chat_message_join rj ON rj.message_id = r.ROWID
           WHERE rj.chat_id = c.ROWID AND r.is_from_me = 1 AND r.ROWID > m.ROWID)
       ORDER BY m.ROWID DESC LIMIT 1`,
    )
    .get()
  if (waiting && waiting.rowid > state.answeredAlerts) {
    const allowed = readAccess().allowFrom.map(h => h.toLowerCase())
    state.answeredAlerts = waiting.rowid
    if (allowed.includes(waiting.who.toLowerCase())) {
      text(`a DM has been waiting over 10 minutes for an answer, so a session may be stuck.`)
    }
  }
}

// Asks Messages for its connection state, which also keeps it active, and measures
// how long new texts took to get here. Late arrivals are logged and flagged.
function checkInbound(now: number): void {
  const status = spawnSync(
    '/usr/bin/osascript',
    // Counting chats is the reported keep-alive from BlueBubbles issue 750: it keeps
    // Messages active without bringing it to the front.
    ['-e', 'tell application "Messages"', '-e', 'count of chats', '-e', 'get connection status of (1st account whose service type = iMessage)', '-e', 'end tell'],
    { encoding: 'utf8', timeout: 15_000 },
  ).stdout?.trim()
  if (status !== 'connected') {
    state.disconnectedTicks = (state.disconnectedTicks ?? 0) + 1
    log(`iMessage status: ${status || 'no answer'}`)
    if (state.disconnectedTicks >= 4) alert('imessage-down', `iMessage has been disconnected for 2 minutes (status: ${status || 'no answer'}).`, HOUR)
  } else {
    state.disconnectedTicks = 0
  }
  const first = !state.lastInboundRow
  const rows = db
    .query<{ rowid: number; sent: number }, [number]>(
      `SELECT ROWID AS rowid, date / 1000000000 + 978307200 AS sent FROM message
       WHERE is_from_me = 0 AND ROWID > ? AND COALESCE(text, '') NOT LIKE 'hal-probe %' ORDER BY ROWID`,
    )
    .all(state.lastInboundRow ?? 0)
  for (const r of rows) {
    state.lastInboundRow = r.rowid
    if (first) continue
    const delay = Math.round(now / 1000 - r.sent)
    appendFileSync(DELAY_LOG, `${Math.floor(now / 1000)}\t${r.rowid}\t${delay}\t${lidState()}\t${readPower().source}\n`)
    if (delay > 120) alert('late-text', `a text took about ${Math.round(delay / 60)} min to reach this Mac, so iMessage delivery is lagging.`, 30 * 60_000)
  }
}

// Texts the admin if Claude logs out, and again when it's back.
function checkLogin(now: number): void {
  if (now - (state.lastLoginCheck ?? 0) < 2 * 60_000) return
  state.lastLoginCheck = now
  const res = spawnSync('claude', ['auth', 'status'], { encoding: 'utf8', timeout: 30_000 })
  let loggedIn: boolean | null = null
  try {
    loggedIn = Boolean(JSON.parse(res.stdout).loggedIn)
  } catch {
    log(`login check gave no answer: ${res.stderr?.slice(0, 120)}`)
    return
  }
  if (!loggedIn && state.loggedIn !== false) {
    text(`Claude is LOGGED OUT, so none of my sessions can respond. Run claude at this Mac and use /login. My texts may stop until you do.`)
  } else if (loggedIn && state.loggedIn === false) {
    text(`Claude is logged back in.`)
  }
  state.loggedIn = loggedIn
}

// Warns as plan usage climbs. Each level fires once per usage window.
function checkPlan(): void {
  try {
    const plan = JSON.parse(readFileSync(join(STATE_DIR, 'usage', 'plan.json'), 'utf8'))
    state.planAlerts ??= {}
    const levels: [string, string, { used_percentage: number; resets_at: number } | undefined, number[]][] = [
      ['5h', '5-hour', plan.five_hour, [80, 95]],
      ['7d', '7-day', plan.seven_day, [75, 90]],
    ]
    for (const [key, name, window, marks] of levels) {
      if (!window) continue
      const hit = marks.filter(m => window.used_percentage >= m).pop()
      if (!hit) continue
      const id = `${key}-${window.resets_at}-${hit}`
      if (state.planAlerts[key] === id) continue
      state.planAlerts[key] = id
      const reset = new Date(window.resets_at * 1000).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })
      text(`your Claude plan is at ${Math.round(window.used_percentage)}% of its ${name} limit, counting all your use, and resets ${reset}. I'll stop responding if it runs out.`)
    }
  } catch {}
}

function lidState(): string {
  return /"AppleClamshellState" = Yes/.test(run('/usr/sbin/ioreg', '-r', '-k', 'AppleClamshellState', '-d', '1')) ? 'closed' : 'open'
}

function writeProof(now: number, p: Power): void {
  const lid = /"AppleClamshellState" = Yes/.test(run('/usr/sbin/ioreg', '-r', '-k', 'AppleClamshellState', '-d', '1'))
    ? 'closed'
    : 'open'
  const replied = db.query<{ max: number | null }, []>('SELECT MAX(ROWID) AS max FROM message').get()?.max ?? 0
  appendFileSync(PROOF_LOG, `${Math.floor(now / 1000)}\t${p.source}\t${p.percent}\t${lid}\t${replied}\n`)
}

// The morning brief runs from here rather than launchd because this process
// inherited Full Disk Access from Terminal, which reading Calendar's database needs.
const BRIEF_DIR = join(STATE_DIR, 'brief')
const [briefHour, briefMinute] = cfg.brief.time.split(':').map(Number) as [number, number]
const BRIEF_START = briefHour * 60 + briefMinute
function checkBrief(now: number): void {
  if (!cfg.brief.enabled || !cfg.brief.targets.length) return
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: cfg.timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: 'numeric',
  }).formatToParts(new Date(now))
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? '0'
  const minuteOfDay = Number(get('hour')) * 60 + Number(get('minute'))
  // Up to 90 minutes after the set time; later is no longer a morning brief.
  if (minuteOfDay < BRIEF_START || minuteOfDay > BRIEF_START + 90) return
  const date = `${get('year')}${get('month')}${get('day')}`
  const tried = join(BRIEF_DIR, `${date}.tried`)
  if (existsSync(join(BRIEF_DIR, `${date}.sent`))) return
  const [count, last] = existsSync(tried) ? readFileSync(tried, 'utf8').split(' ').map(Number) : [0, 0]
  if (count >= 3 || now - last < 5 * 60_000) return
  // The brief reads Calendar's database, so make sure Calendar is up and syncing.
  if (spawnSync('/usr/bin/pgrep', ['-xq', 'Calendar']).status !== 0) spawnSync('/usr/bin/open', ['-gj', '-a', 'Calendar'])
  mkdirSync(BRIEF_DIR, { recursive: true })
  writeFileSync(tried, `${count + 1} ${now}`)
  log(`starting the morning brief (attempt ${count + 1})`)
  const out = openSync(join(LOGS_DIR, 'brief-run.log'), 'a')
  const child = spawn(process.execPath, ['run', join(HAL_DIR, 'tools', 'brief.ts'), '--send', 'all'], {
    cwd: join(HAL_DIR, 'tools'), stdio: ['ignore', out, out], detached: true,
  })
  child.unref()
}

function tick(): void {
  const now = Date.now()
  try {
    const power = readPower()
    checkBrief(now)
    checkSleep(now)
    checkBoot()
    checkPower(power)
    checkResources()
    checkNetwork(now)
    checkSessions(now)
    checkMessages()
    checkInbound(now)
    if (cfg.network.pushNudge) nudgePush(now)
    checkLogin(now)
    checkPlan()
    checkModel(now)
    checkTasks(now)
    writeProof(now, power)
  } catch (err) {
    log(`error: ${err}`)
  }
  state.lastTick = now
  writeJsonAtomic(STATE_FILE, state)
}

// With sleep disabled, the screen can stay lit behind a closed lid. Turn it off
// shortly after the lid closes, and keep it off while the lid stays closed.
let lidWasClosed = false
let lastBlank = 0
function checkLid(): void {
  const closed = /"AppleClamshellState" = Yes/.test(run('/usr/sbin/ioreg', '-r', '-k', 'AppleClamshellState', '-d', '1'))
  const now = Date.now()
  if (closed && (!lidWasClosed || now - lastBlank > 60_000)) {
    spawnSync('/usr/bin/pmset', ['displaysleepnow'])
    lastBlank = now
  }
  lidWasClosed = closed
}

// Optional (config.network.pushNudge). Some home routers drop inbound packets on any
// TCP connection that has been quiet for a few minutes, and Apple's push connection
// only speaks every 10-30 minutes, so incoming texts can sit until its next
// keep-alive. Any packet this Mac sends on that connection keeps the path fresh.
// Launching or quitting the Home app makes apsd send a one-packet topic update on
// that exact connection every time. Real iMessage traffic in either direction keeps
// the path fresh by itself, so only nudge when the chats have been quiet. Turn this
// on only if texts to Hal regularly arrive minutes late.
const NUDGE_AFTER_S = 180
const NUDGE_LOG = join(LOGS_DIR, 'push-nudge.log')
let lastNudge = 0
function nudgePush(now: number): void {
  if (now - lastNudge < NUDGE_AFTER_S * 1000) return
  const recent = db
    .query<{ n: number }, [number]>(
      `SELECT COUNT(*) AS n FROM message WHERE date / 1000000000 + 978307200 > unixepoch() - ?`,
    )
    .get(NUDGE_AFTER_S)?.n
  if (recent) return
  lastNudge = now
  const opened = spawnSync('/usr/bin/open', ['-gj', '-a', 'Home'], { encoding: 'utf8', timeout: 15_000 })
  // Home answers the quit with "User canceled" and quits anyway, a moment later, so
  // judge by the process and give it a few seconds before forcing it.
  spawnSync('/usr/bin/osascript', ['-e', 'tell application "Home" to quit'], { encoding: 'utf8', timeout: 15_000 })
  let stillRunning = true
  for (let i = 0; i < 10 && stillRunning; i++) {
    stillRunning = spawnSync('/usr/bin/pgrep', ['-xq', 'Home']).status === 0
    if (stillRunning) spawnSync('/bin/sleep', ['0.5'])
  }
  if (stillRunning) spawnSync('/usr/bin/killall', ['Home'])
  const status = opened.status === 0 && !stillRunning ? 'ok' : `open=${opened.status} running=${stillRunning}`
  appendFileSync(NUDGE_LOG, `${Math.floor(now / 1000)}\thome\t${status}\n`)
  if (status !== 'ok') log(`push nudge odd: ${status} ${(opened.stderr ?? '').trim()}`)
}

// Chats run on the primary model (config.models.primary) while it has credits and
// fall back to config.models.fallback when it runs out. hal-chat.sh reads the model
// from MODEL_FILE each time it starts Claude, so switching means writing the file
// and restarting the chat sessions. Every chat session's command line names its
// settings file under state/chats, and nothing else does. A chat that hit the error
// gets a catch-up prompt once it's back, because a restart doesn't replay texts
// that already failed.
const MODEL_FILE = join(STATE_DIR, 'model')
const PRIMARY = cfg.models.primary
const FALLBACK = cfg.models.fallback
const TRANSCRIPTS = TRANSCRIPTS_DIR
const CHAT_STATE = join(STATE_DIR, 'chats')
const OUT_OF_CREDITS = /out of usage credits|usage limit reached|hit your .*limit/i
const PROBE_EVERY = 6 * HOUR
const CATCH_UP = 'You were offline for a while because the model ran out of credits, and you are back now. Check chat_messages and answer whatever in this chat is still unanswered, once.'

const currentModel = () => {
  try { return readFileSync(MODEL_FILE, 'utf8').trim() || PRIMARY } catch { return PRIMARY }
}

function restartChats(): void {
  spawnSync('/usr/bin/pkill', ['-f', `--settings ${CHAT_STATE}/`])
}

// Session id to screen name, from each chat's state folder.
function sessionScreens(): Map<string, string> {
  const out = new Map<string, string>()
  for (const slug of existsSync(CHAT_STATE) ? readdirSync(CHAT_STATE) : []) {
    try { out.set(readFileSync(join(CHAT_STATE, slug, 'session-id'), 'utf8').trim(), 'hal-chat-' + slug) } catch {}
  }
  return out
}

// Screens whose transcript shows the credits error since `since` (ISO time).
function chatsOutOfCredits(since: string, now: number): { screens: string[]; latest: string } {
  const screens = new Set<string>()
  let latest = since
  const names = sessionScreens()
  for (const file of existsSync(TRANSCRIPTS) ? readdirSync(TRANSCRIPTS) : []) {
    if (!file.endsWith('.jsonl')) continue
    const path = join(TRANSCRIPTS, file)
    if (now - statSync(path).mtimeMs > 10 * 60_000) continue
    const fd = openSync(path, 'r')
    const size = statSync(path).size
    const buf = Buffer.alloc(Math.min(size, 64 * 1024))
    readSync(fd, buf, 0, buf.length, size - buf.length)
    closeSync(fd)
    for (const line of buf.toString('utf8').split('\n')) {
      if (!line.includes('<synthetic>')) continue
      try {
        const e = JSON.parse(line)
        if (e.message?.model !== '<synthetic>' || !(e.timestamp > since)) continue
        if (!OUT_OF_CREDITS.test(JSON.stringify(e.message.content))) continue
        if (e.timestamp > latest) latest = e.timestamp
        const name = names.get(file.replace('.jsonl', ''))
        if (name) screens.add(name)
      } catch {}
    }
  }
  return { screens: [...screens], latest }
}

function checkModel(now: number): void {
  state.creditsSeenAt ??= new Date(now).toISOString()
  state.catchUp ??= {}
  // Catch-up prompts go out once the restarted session has had time to load.
  for (const [name, at] of Object.entries(state.catchUp)) {
    if (now - at < 45_000) continue
    delete state.catchUp[name]
    typeInto(name, CATCH_UP)
    log(`sent catch-up prompt to ${name}`)
  }

  const model = currentModel()
  const { screens, latest } = chatsOutOfCredits(state.creditsSeenAt, now)
  state.creditsSeenAt = latest
  if (screens.length) {
    if (model === PRIMARY && FALLBACK && FALLBACK !== PRIMARY) {
      writeFileSync(MODEL_FILE, FALLBACK + '\n')
      state.lastFableProbe = now
      restartChats()
      for (const s of screens) state.catchUp[s] = now
      log(`${PRIMARY} out of credits in ${screens.join(', ')}; switched chats to ${FALLBACK}`)
      text(`${PRIMARY} ran out of credits, so I switched every chat to ${FALLBACK} and restarted them. I'll try ${PRIMARY} again every 6 hours and switch back when it works.`)
    } else {
      alert('fallback-limit', `chats are hitting a usage limit even on ${model}, so I can't answer until it resets.`, 2 * HOUR)
    }
    return
  }

  // On the fallback, check now and then whether the primary works again, only while
  // the chats are quiet so the restart doesn't cut anyone off.
  if (model === PRIMARY || now - (state.lastFableProbe ?? 0) < PROBE_EVERY) return
  const quiet = !db
    .query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM message WHERE date / 1000000000 + 978307200 > unixepoch() - 300`)
    .get()?.n
  if (!quiet) return
  state.lastFableProbe = now
  const probe = spawnSync('claude', ['-p', '--model', PRIMARY, '--strict-mcp-config', 'Reply with just the word OK.'], {
    cwd: '/tmp', encoding: 'utf8', timeout: 120_000, env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
  })
  const answer = `${probe.stdout ?? ''} ${probe.stderr ?? ''}`
  if (probe.status === 0 && /\bOK\b/.test(probe.stdout ?? '') && !OUT_OF_CREDITS.test(answer)) {
    rmSync(MODEL_FILE, { force: true })
    restartChats()
    log(`${PRIMARY} answers again; switched chats back`)
    text(`${PRIMARY} works again, so every chat is back on it.`)
  } else {
    log(`${PRIMARY} probe: still unavailable (${answer.trim().slice(0, 120)})`)
  }
}

// Types a line into a chat session's terminal. Enter has to arrive separately, or
// the terminal treats it as part of a paste.
function typeInto(name: string, line: string): void {
  run('/usr/bin/screen', '-S', name, '-p', '0', '-X', 'stuff', line)
  spawnSync('/bin/sleep', ['2'])
  run('/usr/bin/screen', '-S', name, '-p', '0', '-X', 'stuff', '\r')
}

// Timed items in each chat's checkins.md (see tasks.ts for the tag format). This is
// plain code on the 30 s tick, so checking costs nothing; a session is only woken
// when something is due. The prompt names just the tags, never the item text,
// because the text came from chat members and terminal input carries more weight
// than a file Hal reads.
function checkTasks(now: number): void {
  state.firedTasks ??= {}
  pruneFired(state.firedTasks, now)
  const listing = run('/usr/bin/screen', '-ls')
  const date = new Date(now)
  if (!existsSync(CHATS_DIR)) return
  for (const slug of readdirSync(CHATS_DIR)) {
    const name = 'hal-chat-' + slug
    if (!listing.includes(`.${name}\t`) && !listing.includes(`.${name} `)) continue
    let lines: string[]
    try { lines = readFileSync(join(CHATS_DIR, slug, 'checkins.md'), 'utf8').split('\n') } catch { continue }
    const due = dueTasks(slug, lines, now, state.firedTasks)
    if (!due.length) continue
    const stamp = date.toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    typeInto(name, `Scheduled task check, ${stamp}. Due now in checkins.md: ${due.join(', ')}. Read checkins.md and handle each of those items that isn't already done for this time, marking it done in the file first.`)
    log(`tasks due in ${name}: ${due.join(', ')}`)
  }
}

log('monitor started')
tick()
setInterval(tick, TICK_MS)
setInterval(checkLid, 5_000)