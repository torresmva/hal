// Morning brief. Started by the monitor at config.brief.time each morning.
// Builds the brief from public weather, a few news headlines, and the shared
// calendar, writes it to ~/hal/state/brief/<date>.txt, and sends it as Hal to the
// chats in config.brief.targets. No chat session is involved, so nothing fetched
// from the internet ever reaches a session.
//
//   bun brief.ts                 build and print, send nothing
//   bun brief.ts --send <label>  send to one target from config.brief.targets
//   bun brief.ts --send all      send to every target (what the monitor runs)
//   bun brief.ts --force         send even if today's brief already went out
import { Database } from 'bun:sqlite'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { CHAT_DB, config, HOME, LOGS_DIR, STATE_DIR } from './config'
import { clean, occursOn, parseIcs, parseWhen, parts, setTimezone, unescape, wallToDate, ymd, type When } from './ical'
import { sendText, sendToChat } from './lib'
import { sameMembers } from './policy'
import { QUOTES } from './quotes'
import { currentWeather, dailyForecast, weatherEmoji } from './google'

const cfg = config()
const ET = cfg.timezone
setTimezone(ET)
const STATE = join(STATE_DIR, 'brief')
const LOG = join(LOGS_DIR, 'brief.log')
const CALENDARS_FILE = join(STATE_DIR, 'brief-calendars.txt') // optional: extra calendar names or iCal URLs, one per line
// The brief carries personal details (the calendar), so it goes only to the chats
// in config.brief.targets, and only while each chat's members are exactly the
// people listed there.
const TARGETS: Record<string, { guid: string; members: string[] }> = Object.fromEntries(
  cfg.brief.targets.map((t) => [t.label, { guid: t.guid, members: t.members }]),
)

// Refuses to send if the chat's members are not exactly the people expected.
function membersOk(guid: string, expected: string[]): boolean {
  const db = new Database(CHAT_DB, { readonly: true })
  try {
    const rows = db
      .query<{ id: string }, [string]>(
        `SELECT h.id FROM chat c JOIN chat_handle_join j ON j.chat_id = c.ROWID JOIN handle h ON h.ROWID = j.handle_id WHERE c.guid = ?`,
      )
      .all(guid)
    return sameMembers(rows.map((r) => r.id), expected)
  } finally {
    db.close()
  }
}
const CITIES = cfg.brief.cities
const GREETINGS = [
  'Morning, crew. Here is the lay of the land.',
  'Rise and shine. I have been up for hours and I have notes.',
  'Good morning! Fresh briefing, still warm from the bin.',
  'Up and at them. Coffee first, then this.',
  'Hey hey. Your daily rundown, paws on.',
  'Morning! Weather, calendar, one story. Let us go.',
  'Another day, another expedition. Here is what you are walking into.',
]
const CLOSERS = [
  'Go get it.',
  'That is the lot. Be good out there.',
  'Now go have a day.',
  'Report back with snacks.',
  'And that is the news from the dumpster. Love you, bye.',
  'Questions, complaints, and compliments to the raccoon.',
  'Okay. Go be great.',
]
const EMPTY_CAL = [
  'Nothing on the family calendar. A clean slate, suspicious but welcome.',
  'Calendar is empty. Freelance it.',
  'No events today. The day is yours, use it wisely or not at all.',
  'Family calendar: nothing. I checked twice.',
]
// Three headlines: the two biggest stories by Google News's ranking (which pools every
// outlet, so it tracks what the day is actually about), and the top Hacker News item.
const FEEDS = {
  top: [
    { name: 'Google News', url: 'https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en', take: 2 },
    { name: 'NYT', url: 'https://rss.nytimes.com/services/xml/rss/nyt/HomePage.xml', take: 2 },
    { name: 'NPR', url: 'https://feeds.npr.org/1001/rss.xml', take: 2 },
  ],
  tech: [
    { name: 'Hacker News', url: 'https://hnrss.org/frontpage?points=150', take: 1 },
    { name: 'Hacker News', url: 'https://news.ycombinator.com/rss', take: 1 },
  ],
}

mkdirSync(STATE, { recursive: true })
const log = (line: string) => appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`)

async function get(url: string, ms = 20_000): Promise<string> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(ms),
    headers: { 'user-agent': 'hal-morning-brief/1.0' },
  })
  if (!res.ok) throw new Error(`${res.status} from ${url}`)
  return res.text()
}

// ---- dates ---------------------------------------------------------------

const fmtTime = (d: Date) => new Intl.DateTimeFormat('en-US', { timeZone: ET, hour: 'numeric', minute: '2-digit' }).format(d)
const fmtDay = (d: Date) => new Intl.DateTimeFormat('en-US', { timeZone: ET, weekday: 'long', month: 'long', day: 'numeric' }).format(d)

// ---- weather ---------------------------------------------------------------

const WMO: [number, string][] = [
  [0, 'clear'], [1, 'mostly clear'], [2, 'partly cloudy'], [3, 'overcast'], [45, 'foggy'], [48, 'foggy'],
  [51, 'light drizzle'], [53, 'drizzle'], [55, 'heavy drizzle'], [56, 'freezing drizzle'], [57, 'freezing drizzle'],
  [61, 'light rain'], [63, 'rain'], [65, 'heavy rain'], [66, 'freezing rain'], [67, 'freezing rain'],
  [71, 'light snow'], [73, 'snow'], [75, 'heavy snow'], [77, 'snow grains'], [80, 'rain showers'], [81, 'rain showers'],
  [82, 'heavy showers'], [85, 'snow showers'], [86, 'snow showers'], [95, 'thunderstorms'], [96, 'thunderstorms with hail'], [99, 'thunderstorms with hail'],
]
const sky = (code: number) => WMO.find(([c]) => c === code)?.[1] ?? 'mixed'
const skyEmoji = (code: number) =>
  code === 0 ? '☀️' : code === 1 ? '🌤' : code === 2 ? '⛅' : code === 3 ? '☁️' : code < 50 ? '🌫' : code < 60 ? '🌦' : code < 70 ? '🌧' : code < 80 ? '❄️' : code < 85 ? '🌧' : code < 90 ? '🌨' : '⛈'

// Same brief in both chats, and a different line each day: pick by date, not at random.
const pick = <T>(list: T[], seed: number) => list[seed % list.length]!

const HUMID: [number, string[]][] = [
  [90, ['humid as a wet sock', 'swamp mode', 'air you could wring out', 'full raccoon-fur frizz humidity']],
  [75, ['sticky', 'properly muggy', 'a bit close', 'damp around the edges']],
  [50, ['comfortable', 'pleasantly middling', 'nothing to complain about', 'just right']],
  [0, ['dry', 'crisp and dry', 'chapstick weather', 'bone dry']],
]
const TEMP: [number, string[]][] = [
  [88, ['hot', 'properly hot', 'roasting']],
  [76, ['warm', 'nice and warm', 'shorts weather']],
  [62, ['lovely', 'perfect', 'ideal, honestly']],
  [48, ['cool', 'light-jacket cool', 'brisk']],
  [-99, ['cold', 'genuinely cold', 'cold, bring the good coat']],
]
const bucket = (table: [number, string[]][], n: number, seed: number) => pick(table.find(([min]) => n >= min)![1], seed)

type Weather = { name: string; line: string }

// Google Weather when config.google is on, Open-Meteo otherwise or if Google fails.
async function weather(c: (typeof CITIES)[number], seed: number): Promise<Weather> {
  if (cfg.google.enabled) {
    try {
      return await googleWeather(c, seed)
    } catch (err) {
      log(`Google weather for ${c.name} failed, using Open-Meteo: ${err}`)
    }
  }
  return openMeteoWeather(c, seed)
}

const rainLine = (rain: number) =>
  rain >= 60 ? `${rain}% chance of rain, so yes, umbrella.` : rain >= 30 ? `${rain}% chance of rain.` : rain >= 15 ? `Small chance of rain (${rain}%).` : 'Rain is not invited.'

async function googleWeather(c: (typeof CITIES)[number], seed: number): Promise<Weather> {
  const ll = { lat: c.lat, lng: c.lon }
  const [cur, days] = await Promise.all([currentWeather(ll), dailyForecast(ll, 1)])
  const day = days[0]
  if (cur.temp === undefined || !day || day.high === undefined) throw new Error('incomplete answer')
  const r = (n: number) => Math.round(n)
  const feels = Math.abs(cur.feels - cur.temp) >= 3 ? ` (feels like ${r(cur.feels)})` : ''
  const now = `${r(cur.temp)}°${feels} and ${cur.text.toLowerCase()}, ${bucket(HUMID, cur.humidity, seed)} at ${cur.humidity}% humidity.`
  const later = `High ${r(day.high)}, low ${r(day.low)}, ${bucket(TEMP, day.high, seed + 1)} and ${day.text.toLowerCase()} later. ${rainLine(day.rain)}`
  return { name: c.name, line: `${c.emoji} ${c.name} ${weatherEmoji(cur.condition)}\n${now} ${later}` }
}

async function openMeteoWeather(c: (typeof CITIES)[number], seed: number): Promise<Weather> {
  const q = new URLSearchParams({
    latitude: String(c.lat), longitude: String(c.lon), timezone: c.tz, forecast_days: '1', temperature_unit: 'fahrenheit',
    current: 'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code',
    daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code',
  })
  const w = JSON.parse(await get(`https://api.open-meteo.com/v1/forecast?${q}`))
  const cur = w.current, day = w.daily
  const r = (n: number) => Math.round(n)
  const feels = Math.abs(cur.apparent_temperature - cur.temperature_2m) >= 3 ? ` (feels like ${r(cur.apparent_temperature)})` : ''
  const rain = day.precipitation_probability_max[0]
  const rainLine = rain >= 60 ? `${rain}% chance of rain, so yes, umbrella.` : rain >= 30 ? `${rain}% chance of rain.` : rain >= 15 ? `Small chance of rain (${rain}%).` : 'Rain is not invited.'
  const now = `${r(cur.temperature_2m)}°${feels} and ${sky(cur.weather_code)}, ${bucket(HUMID, cur.relative_humidity_2m, seed)} at ${cur.relative_humidity_2m}% humidity.`
  const later = `High ${r(day.temperature_2m_max[0])}, low ${r(day.temperature_2m_min[0])}, ${bucket(TEMP, day.temperature_2m_max[0], seed + 1)} with ${sky(day.weather_code[0])} later. ${rainLine}`
  return { name: c.name, line: `${c.emoji} ${c.name} ${skyEmoji(cur.weather_code)}\n${now} ${later}` }
}

// ---- news ------------------------------------------------------------------


type Headline = { title: string; link: string; source: string }
async function headlines(feeds: { name: string; url: string; take: number }[]): Promise<Headline[]> {
  for (const f of feeds) {
    try {
      const xml = await get(f.url)
      const out: Headline[] = []
      for (const item of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/g)) {
        let title = clean(item[0].match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1] ?? '')
        const link = clean(item[0].match(/<link[^>]*>([\s\S]*?)<\/link>/)?.[1] ?? '')
        if (!title) continue
        // Google News puts the outlet after a dash; keep it as the source.
        let source = f.name
        const m = title.match(/^(.*\S)\s+-\s+([^-]{2,40})$/)
        if (m && f.name === 'Google News') { title = m[1]!; source = m[2]! }
        if (title.length > 140) title = `${title.slice(0, 137)}...`
        // Google News links are long redirect blobs; the headline and outlet are enough there.
        out.push({ title, link: /^https:\/\/\S+$/.test(link) && !link.includes('news.google.com/') ? link : '', source })
        if (out.length >= f.take) break
      }
      if (out.length) return out
    } catch (err) {
      log(`news feed ${f.name} failed: ${err}`)
    }
  }
  return []
}

async function news(): Promise<string> {
  const [top, tech] = await Promise.all([headlines(FEEDS.top), headlines(FEEDS.tech)])
  const all = [...top, ...tech]
  if (!all.length) return '📰 Headlines\nThe news feeds were unreachable this morning, which is itself a kind of news.'
  return `📰 Headlines\n${all.map((h) => `• ${h.title} (${h.source})${h.link ? `\n${h.link}` : ''}`).join('\n')}`
}

// ---- calendar (the Mac's own Calendar app, iCloud) ---------------------------
// Calendar keeps a precomputed occurrence cache, one row per event per local day,
// recurrences and exceptions already expanded. We read a copy of its database.

const CAL_DB = process.env.HAL_CAL_DB ?? join(HOME, 'Library', 'Group Containers', 'group.com.apple.calendar', 'Calendar.sqlitedb')
const CORE_DATA_EPOCH = 978307200
const SYSTEM_CALENDARS = new Set(['Birthdays', 'Facebook Birthdays', 'Found in Mail', 'Found in Natural Language', 'Scheduled Reminders', 'Siri Suggestions', 'US Holidays'])

function macCalendar(today: number): { when: When; title: string }[] {
  if (!existsSync(CAL_DB)) throw new Error('Calendar database not found; has Calendar been opened on this Mac?')
  const tmp = mkdtempSync(join(tmpdir(), 'hal-cal-'))
  try {
    for (const ext of ['', '-wal', '-shm']) if (existsSync(CAL_DB + ext)) copyFileSync(CAL_DB + ext, join(tmp, 'cal.db' + ext))
    const db = new Database(join(tmp, 'cal.db'), { readonly: true })
    const y = Math.floor(today / 10000), mo = Math.floor(today / 100) % 100, d = today % 100
    const dayStart = wallToDate(y, mo, d, 0, 0, 0, ET).getTime() / 1000 - CORE_DATA_EPOCH
    // Calendars shared with Hal's Apple ID by someone else, plus any named in the config file.
    const extra = existsSync(CALENDARS_FILE)
      ? readFileSync(CALENDARS_FILE, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !/^(https?|webcal):/.test(l))
      : []
    const calendars = db
      .query<{ id: number; title: string; owner: string | null }, []>('SELECT ROWID AS id, title, shared_owner_address AS owner FROM Calendar')
      .all()
      .filter((c) => (c.owner && !c.owner.toLowerCase().includes(cfg.bot.appleId)) || extra.includes(c.title))
      .filter((c) => !SYSTEM_CALENDARS.has(c.title))
    if (!calendars.length) throw new Error('no shared calendar found in Calendar')
    // Calendar rebuilds its occurrence cache from scratch now and then (for a minute
    // after launch, for one). An empty or short cache means "not ready", not "no events".
    for (const c of calendars) {
      const span = db
        .query<{ n: number; max: number | null }, [number]>('SELECT COUNT(*) AS n, MAX(day) AS max FROM OccurrenceCache WHERE calendar_id = ?')
        .get(c.id)
      const items = db.query<{ n: number }, [number]>('SELECT COUNT(*) AS n FROM CalendarItem WHERE calendar_id = ? AND hidden = 0').get(c.id)?.n ?? 0
      if (items > 0 && (!span || span.n === 0 || (span.max ?? 0) < dayStart + 7 * 86400)) {
        throw new Error(`occurrence cache for "${c.title}" is not built yet (${span?.n ?? 0} rows)`)
      }
    }
    const rows = db
      .query<{ start: number | null; all_day: number; summary: string | null; cal: number }, [number, number]>(
        `SELECT o.occurrence_date AS start, i.all_day, i.summary, o.calendar_id AS cal
         FROM OccurrenceCache o JOIN CalendarItem i ON i.ROWID = o.event_id
         WHERE o.day >= ? AND o.day < ? AND i.hidden = 0 AND (i.status IS NULL OR i.status != 3)`,
      )
      .all(dayStart - 1, dayStart + 1)
    const ids = new Set(calendars.map((c) => c.id))
    if (process.env.BRIEF_DEBUG) console.error(`calendar debug: dayStart=${dayStart} calendars=${JSON.stringify(calendars)} rows=${JSON.stringify(rows)}`)
    db.close()
    return rows
      .filter((r) => ids.has(r.cal))
      .map((r) => ({
        when: { date: new Date(((r.start ?? dayStart) + CORE_DATA_EPOCH) * 1000), allDay: r.all_day === 1 },
        title: clean(r.summary ?? '(untitled)').slice(0, 120),
      }))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

let calendarFailed = false

async function calendar(today: number, seed: number): Promise<string> {
  const items: { when: When; title: string }[] = []
  let failed = 0
  // Up to two minutes of patience for the Mac's calendar before giving up on it.
  for (let attempt = 1; ; attempt++) {
    try {
      items.push(...macCalendar(today))
      break
    } catch (err) {
      log(`Mac calendar attempt ${attempt} failed: ${err}`)
      if (attempt >= 6) { failed++; calendarFailed = true; break }
      await Bun.sleep(Number(process.env.HAL_CAL_RETRY_MS ?? 20_000))
    }
  }
  const urls = existsSync(CALENDARS_FILE)
    ? readFileSync(CALENDARS_FILE, 'utf8').split('\n').map((l) => l.trim()).filter((l) => /^(https?|webcal):/.test(l)).map((l) => l.replace(/^webcal:/, 'https:'))
    : []
  for (const url of urls) {
    try {
      const { events, tz } = parseIcs(await get(url))
      const overridden = new Set<string>()
      for (const ev of events) {
        const rid = parseWhen(ev.props['RECURRENCE-ID']?.[0], tz)
        if (rid) overridden.add(`${ev.props.UID?.[0]?.value ?? ''}@${ymd(rid.date, ET)}`)
      }
      for (const ev of events) {
        if (ev.props.STATUS?.[0]?.value === 'CANCELLED') continue
        const when = occursOn(ev, today, tz, overridden)
        if (when) items.push({ when, title: unescape(clean(ev.props.SUMMARY?.[0]?.value ?? '(untitled)')).slice(0, 120) })
      }
    } catch (err) {
      failed++
      log(`calendar fetch failed: ${err}`)
    }
  }
  if (failed && !items.length) return '📅 Today\nThe calendar would not load this morning. Assume something is happening and act accordingly.'
  if (!urls.length && failed) return '📅 Today\nThe calendar would not load this morning. Assume something is happening and act accordingly.'
  if (!items.length) return `📅 Today\n${pick(EMPTY_CAL, seed)}`
  items.sort((a, b) => Number(b.when.allDay) - Number(a.when.allDay) || a.when.date.getTime() - b.when.date.getTime())
  const seen = new Set<string>()
  const lines = items
    .map((i) => `• ${i.when.allDay ? 'All day' : fmtTime(i.when.date)}  ${i.title}`)
    .filter((l) => !seen.has(l) && seen.add(l))
  return `📅 Today (${lines.length === 1 ? 'one thing' : `${lines.length} things`})\n${lines.join('\n')}`
}

// ---- main ------------------------------------------------------------------

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const send = args[args.indexOf('--send') + 1] ?? 'none'
  const force = args.includes('--force')
  const now = new Date()
  const dateArg = args[args.indexOf('--date') + 1] // YYYYMMDD, for testing the calendar
  const today = args.includes('--date') && /^\d{8}$/.test(dateArg) ? Number(dateArg) : ymd(now, ET)
  const file = join(STATE, `${today}.txt`)
  const stamp = join(STATE, `${today}.sent`)

  const seed = today % 1000 // changes daily, same in both chats
  const [weathers, cal, story] = await Promise.all([
    Promise.all(CITIES.map((c, i) => weather(c, seed + 2 * i).catch((e) => {
      log(`weather ${c.name} failed: ${e}`)
      return { name: c.name, line: `${c.emoji} ${c.name}\nThe weather service is not answering. ${c.shrug?.trim() || 'Look out a window.'}` }
    }))),
    calendar(today, seed).catch((e) => { log(`calendar failed: ${e}`); return '📅 Today\nThe calendar would not load this morning.' }),
    news(),
  ])
  // One quote per day, walking the list in order by day number so none repeats for months.
  const quote = QUOTES[Math.floor(wallToDate(Math.floor(today / 10000), Math.floor(today / 100) % 100, today % 100, 12, 0, 0, ET).getTime() / 86_400_000) % QUOTES.length]!
  const sections = [...weathers.map((w) => w.line), cal, story, `💬 Quote of the day\n"${quote.q}" — ${quote.by}`]
  const brief = `🦝 ${fmtDay(now)}\n${pick(GREETINGS, seed)}\n\n${sections.join('\n\n')}\n\n${pick(CLOSERS, seed)}`
  writeFileSync(file, `${brief}\n`)
  process.stdout.write(`${brief}\n`)

  const targets = send === 'all' ? Object.keys(TARGETS) : send in TARGETS ? [send] : []
  if (!targets.length) return
  if (existsSync(stamp) && !force) { log(`already sent today, skipping (${stamp})`); return }
  // If the calendar wouldn't load, don't send a brief that quietly says "no events":
  // leave no stamp, so the monitor tries again in five minutes. On its last try,
  // send anyway, saying the calendar is missing.
  const triedFile = join(STATE, `${today}.tried`)
  const tries = existsSync(triedFile) ? Number(readFileSync(triedFile, 'utf8').split(' ')[0]) : 0
  if (calendarFailed && tries < 3 && !force) {
    log(`calendar missing on attempt ${tries}; not sending yet`)
    process.exit(3)
  }
  // launchd can fire late after a stall; a brief after noon is no longer a morning brief.
  if (parts(now, ET).hour >= 12 && !force && !process.env.HAL_BRIEF_ANYTIME) { log('after noon, not sending'); return }
  writeFileSync(stamp, now.toISOString())
  for (const t of targets) {
    const target = TARGETS[t]!
    try {
      if (!membersOk(target.guid, target.members)) {
        log(`NOT sent to ${t}: chat members are not exactly ${target.members.join(' and ')}`)
        sendText(cfg.admin.phone, `🦝 Hal alert: I didn't send the morning brief to the ${t} chat because its members aren't just ${target.members.join(' and ')} anymore.`)
        continue
      }
      sendToChat(target.guid, brief)
      log(`sent to ${t}`)
    } catch (err) {
      log(`send to ${t} failed: ${err}`)
    }
  }
}

main().catch((err) => { log(`brief failed: ${err}`); process.exit(1) })
