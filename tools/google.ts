// Google Maps Platform for Hal: drive times with live traffic (Routes API), businesses
// and places (Places API (New)), and weather (Weather API). Optional: config.google.
//
// The key lives in ~/hal/state/google-api-key, which chat sessions can't read, and the
// home address in config.json; neither is ever returned to a chat. Each lookup sends
// only the places involved to Google.
import { readFileSync } from 'fs'
import { join } from 'path'
import { parseWhen } from './calendar.ts'
import { config, STATE_DIR } from './config.ts'
import { writeJsonAtomic } from './lib.ts'

export const KEY_FILE = join(STATE_DIR, 'google-api-key')
export const REQUESTS_FILE = join(STATE_DIR, 'leave-requests.json')
export type LatLng = { lat: number; lng: number }
export type Place = string | LatLng
export type Route = { seconds: number; usualSeconds: number; miles: number }

const tz = () => config().timezone
export const googleAllowed = (chat: string | undefined) => !!chat && config().google.enabled && config().google.chats.includes(chat)

function key(): string {
  try { return readFileSync(KEY_FILE, 'utf8').replace(/\s+/g, '') } catch { throw new Error(`the Google API key is not set up on this Mac (see README: Google)`) }
}

async function call(url: string, init: RequestInit = {}): Promise<any> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) })
  const json = (await res.json().catch(() => ({}))) as any
  if (!res.ok) throw new Error(`Google lookup failed (${res.status}${json?.error?.message ? `: ${String(json.error.message).slice(0, 120)}` : ''})`)
  return json
}

const fmtTime = (d: Date) => d.toLocaleTimeString('en-US', { timeZone: tz(), hour: 'numeric', minute: '2-digit' })
const fmtWhen = (d: Date) => d.toLocaleString('en-US', { timeZone: tz(), weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const mins = (s: number) => Math.max(1, Math.round(s / 60))

// ---- Places ------------------------------------------------------------------------------------

type PlaceResult = {
  displayName?: { text: string }
  formattedAddress?: string
  location?: { latitude: number; longitude: number }
  nationalPhoneNumber?: string
  rating?: number
  userRatingCount?: number
  currentOpeningHours?: { openNow?: boolean; weekdayDescriptions?: string[] }
  businessStatus?: string
  websiteUri?: string
}

// near: prefer results around a point. within: only results in a box of that many
// degrees around it (0.35 is about 25 miles).
async function searchText(query: string, opts: { max?: number; openNow?: boolean; near?: LatLng | null; within?: number; fields: string }): Promise<PlaceResult[]> {
  const body: Record<string, unknown> = { textQuery: query, maxResultCount: opts.max ?? 3 }
  if (opts.openNow) body.openNow = true
  if (opts.near && opts.within) {
    const d = opts.within
    body.locationRestriction = { rectangle: { low: { latitude: opts.near.lat - d, longitude: opts.near.lng - d }, high: { latitude: opts.near.lat + d, longitude: opts.near.lng + d } } }
  } else if (opts.near) {
    body.locationBias = { circle: { center: { latitude: opts.near.lat, longitude: opts.near.lng }, radius: 30000 } }
  }
  const json = await call('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key(), 'x-goog-fieldmask': opts.fields },
    body: JSON.stringify(body),
  })
  return json.places ?? []
}

let homeCache: LatLng | null = null
export async function homeLatLng(): Promise<LatLng> {
  if (homeCache) return homeCache
  const [p] = await searchText(config().google.homeAddress, { max: 1, fields: 'places.location' })
  if (!p?.location) throw new Error("couldn't locate home")
  return (homeCache = { lat: p.location.latitude, lng: p.location.longitude })
}

// A place name or address to coordinates, preferring matches near home.
const resolved = new Map<string, LatLng | null>()
export async function resolvePlace(text: string): Promise<LatLng | null> {
  const k = text.trim().toLowerCase()
  if (resolved.has(k)) return resolved.get(k)!
  const [p] = await searchText(text, { max: 1, near: await homeLatLng().catch(() => null), fields: 'places.location' })
  const ll = p?.location ? { lat: p.location.latitude, lng: p.location.longitude } : null
  resolved.set(k, ll)
  return ll
}

export function describePlace(p: PlaceResult, weekday: string): string {
  const status = p.businessStatus && p.businessStatus !== 'OPERATIONAL' ? ` (${p.businessStatus.toLowerCase().replace(/_/g, ' ')})` : ''
  const open = p.currentOpeningHours?.openNow === undefined ? '' : p.currentOpeningHours.openNow ? 'open now' : 'closed now'
  const hours = p.currentOpeningHours?.weekdayDescriptions?.find(d => d.startsWith(weekday))?.replace(`${weekday}: `, '')
  return [
    `• ${p.displayName?.text ?? '(no name)'}${status}`,
    p.formattedAddress && `  ${p.formattedAddress}`,
    (open || hours) && `  ${[open, hours && `today ${hours}`].filter(Boolean).join(', ')}`,
    p.nationalPhoneNumber && `  phone ${p.nationalPhoneNumber}`,
    p.rating && `  rated ${p.rating} (${p.userRatingCount ?? 0} reviews)`,
    p.websiteUri && `  ${p.websiteUri}`,
  ].filter(Boolean).join('\n')
}

export async function findPlace(args: Record<string, unknown>): Promise<string> {
  const query = String(args.query ?? '').trim()
  if (!query) throw new Error('query is required, like "pharmacy" or "Smile Dental"')
  const near = String(args.near ?? '').trim()
  const center = near ? await resolvePlace(near) : await homeLatLng().catch(() => null)
  const opts = {
    max: Math.min(Math.max(Number(args.max ?? 3) || 3, 1), 5),
    openNow: args.open_now === true,
    near: center,
    fields: 'places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.rating,places.userRatingCount,places.currentOpeningHours,places.businessStatus,places.websiteUri',
  }
  // Nearby first (about 25 miles); only if nothing is there, anywhere, leaning nearby.
  let places = center ? await searchText(query, { ...opts, within: 0.35 }) : []
  let wider = false
  if (!places.length) { places = await searchText(query, opts); wider = places.length > 0 && !!center }
  if (!places.length) return `Nothing found for "${query}"${args.open_now ? ' that is open now' : ''}.`
  const weekday = new Date().toLocaleDateString('en-US', { timeZone: tz(), weekday: 'long' })
  return (wider ? `Nothing within about 25 miles of ${near || 'home'}; these are farther away:\n` : '') + places.map(p => describePlace(p, weekday)).join('\n')
}

// ---- Routes ------------------------------------------------------------------------------------

const waypoint = (p: Place) => (typeof p === 'string' ? { address: p } : { location: { latLng: { latitude: p.lat, longitude: p.lng } } })

// One traffic-aware drive, from home unless origin is given. A bare name like
// "Smile Dental" routes poorly as an address, so it's pinned with Places first.
export async function route(destination: Place, origin: Place = config().google.homeAddress, departAt?: Date): Promise<Route> {
  if (typeof destination === 'string' && !/\d/.test(destination)) destination = (await resolvePlace(destination).catch(() => null)) ?? destination
  const body: Record<string, unknown> = { origin: waypoint(origin), destination: waypoint(destination), travelMode: 'DRIVE', routingPreference: 'TRAFFIC_AWARE', units: 'IMPERIAL' }
  if (departAt && departAt.getTime() > Date.now() + 60_000) body.departureTime = departAt.toISOString() // Google refuses past times
  const json = await call('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key(), 'x-goog-fieldmask': 'routes.duration,routes.staticDuration,routes.distanceMeters' },
    body: JSON.stringify(body),
  })
  const r = json.routes?.[0]
  if (!r) throw new Error("couldn't find a driving route there; try a fuller address")
  const secs = (s: string | undefined) => Number(String(s ?? '0').replace('s', '')) || 0
  return { seconds: secs(r.duration), usualSeconds: secs(r.staticDuration) || secs(r.duration), miles: Math.round((r.distanceMeters / 1609.344) * 10) / 10 }
}

// To arrive by a time: estimate, then re-ask for traffic at the implied departure.
export async function routeArriving(destination: Place, arriveBy: Date, origin?: Place): Promise<Route & { leaveAt: Date }> {
  let r = await route(destination, origin)
  for (let i = 0; i < 2; i++) {
    const leave = new Date(arriveBy.getTime() - r.seconds * 1000)
    if (leave.getTime() <= Date.now()) break
    r = await route(destination, origin, leave)
  }
  return { ...r, leaveAt: new Date(arriveBy.getTime() - r.seconds * 1000) }
}

export async function travelTime(args: Record<string, unknown>): Promise<string> {
  const to = String(args.destination ?? '').trim()
  if (!to) throw new Error('destination is required')
  const from = String(args.origin ?? '').trim() || undefined
  const fromText = from ? `from ${from}` : 'from home'
  const traffic = (r: Route) => (Math.abs(r.seconds - r.usualSeconds) >= 120 ? ` (usually ${mins(r.usualSeconds)} min)` : '')
  if (args.arrive_by) {
    const by = parseWhen(args.arrive_by, 'arrive_by')
    if (by.allDay) throw new Error('arrive_by needs a time, like 2026-12-10 15:00')
    const r = await routeArriving(to, by.date, from)
    const late = r.leaveAt.getTime() < Date.now()
    return `${to}, ${fromText}: about ${mins(r.seconds)} min with traffic${traffic(r)}, ${r.miles} mi. To arrive by ${fmtWhen(by.date)}, ${late ? `it's already past the time to leave (${fmtTime(r.leaveAt)})` : `leave by ${fmtTime(r.leaveAt)}`}.`
  }
  const depart = args.depart_at ? parseWhen(args.depart_at, 'depart_at') : null
  const r = await route(to, from, depart?.date)
  const at = depart ? `leaving ${fmtWhen(depart.date)}` : 'leaving now'
  return `${to}, ${fromText}, ${at}: about ${mins(r.seconds)} min with traffic${traffic(r)}, ${r.miles} mi. Arrive around ${fmtTime(new Date((depart?.date ?? new Date()).getTime() + r.seconds * 1000))}.`
}

// ---- "remind me when to leave" ------------------------------------------------------------

export type LeaveRequest = { chat: string; title: string; destination: Place; arriveAt: number; created: number }

export function readRequests(): Record<string, LeaveRequest> {
  try { return JSON.parse(readFileSync(REQUESTS_FILE, 'utf8')) } catch { return {} }
}

export async function remindToLeave(args: Record<string, unknown>, chat: string): Promise<string> {
  const to = String(args.destination ?? '').trim()
  const title = String(args.title ?? '').trim().slice(0, 120) || to
  if (!to) throw new Error('destination is required (an address or place name)')
  const at = parseWhen(args.arrive_by, 'arrive_by')
  if (at.allDay) throw new Error('arrive_by needs a time, like 2026-12-10 15:00')
  if (at.date.getTime() < Date.now()) throw new Error('that time has already passed')
  if (at.date.getTime() > Date.now() + 31 * 86400_000) throw new Error('reminders can be at most a month ahead; put it on the calendar instead')
  const r = await route(to) // fails now, rather than at nudge time, if the place can't be found
  const all = readRequests()
  for (const [k, v] of Object.entries(all)) if (v.arriveAt < Date.now() - 3600_000) delete all[k]
  all[`${chat}|${to.toLowerCase()}|${at.date.getTime()}`] = { chat, title, destination: to, arriveAt: at.date.getTime(), created: Date.now() }
  writeJsonAtomic(REQUESTS_FILE, all)
  const before = config().leaveBy.minutesBefore
  return `Set. I'll text this chat ${before} minutes before it's time to leave for ${title} (arriving ${fmtWhen(at.date)}). Right now it's about ${mins(r.seconds)} min away; I'll recheck traffic before then.`
}

// ---- Weather ------------------------------------------------------------------------------------

const wx = (path: string, ll: LatLng, extra = '') =>
  call(`https://weather.googleapis.com/v1/${path}?key=${encodeURIComponent(key())}&location.latitude=${ll.lat}&location.longitude=${ll.lng}&unitsSystem=IMPERIAL${extra}`)

export type DayForecast = { high: number; low: number; rain: number; nightRain: number; condition: string; text: string }
export type Now = { temp: number; feels: number; humidity: number; condition: string; text: string }

export async function currentWeather(ll: LatLng): Promise<Now> {
  const c = await wx('currentConditions:lookup', ll)
  return { temp: c.temperature?.degrees, feels: c.feelsLikeTemperature?.degrees, humidity: c.relativeHumidity, condition: c.weatherCondition?.type ?? '', text: c.weatherCondition?.description?.text ?? '' }
}

export async function dailyForecast(ll: LatLng, days = 1): Promise<DayForecast[]> {
  const j = await wx('forecast/days:lookup', ll, `&days=${days}`)
  return (j.forecastDays ?? []).map((d: any) => ({
    high: d.maxTemperature?.degrees, low: d.minTemperature?.degrees,
    rain: d.daytimeForecast?.precipitation?.probability?.percent ?? 0, nightRain: d.nighttimeForecast?.precipitation?.probability?.percent ?? 0,
    condition: d.daytimeForecast?.weatherCondition?.type ?? '', text: d.daytimeForecast?.weatherCondition?.description?.text ?? '',
  }))
}

// Google's condition types (CLEAR, PARTLY_CLOUDY, LIGHT_RAIN, THUNDERSTORM, ...) as an emoji.
export const weatherEmoji = (type: string) =>
  /THUNDER/.test(type) ? '⛈' : /SNOW|FLURR|HAIL|SLEET/.test(type) ? '🌨' : /HEAVY_RAIN|RAIN_SHOWERS|^RAIN$/.test(type) ? '🌧'
    : /RAIN|DRIZZLE|SHOWERS/.test(type) ? '🌦' : /FOG|HAZE|SMOKE|DUST/.test(type) ? '🌫' : /MOSTLY_CLEAR|MOSTLY_SUNNY/.test(type) ? '🌤'
    : /^CLEAR|SUNNY/.test(type) ? '☀️' : /PARTLY/.test(type) ? '⛅' : /CLOUD/.test(type) ? '☁️' : /WIND/.test(type) ? '💨' : '🌤'

export async function weather(args: Record<string, unknown>): Promise<string> {
  const where = String(args.place ?? '').trim()
  const ll = where ? await resolvePlace(where) : await homeLatLng()
  if (!ll) throw new Error(`couldn't find "${where}"`)
  const label = where || 'home'
  const r = (n: number) => Math.round(n)
  const when = String(args.when ?? 'now')
  if (when === 'hourly') {
    const j = await wx('forecast/hours:lookup', ll, '&hours=12')
    const lines = (j.forecastHours ?? []).map((h: any) => {
      const t = new Date(h.interval?.startTime).toLocaleTimeString('en-US', { timeZone: tz(), hour: 'numeric' })
      return `${t}: ${r(h.temperature?.degrees)}°, ${h.weatherCondition?.description?.text ?? ''}, ${h.precipitation?.probability?.percent ?? 0}% rain`
    })
    return `Next 12 hours, ${label}:\n${lines.join('\n')}`
  }
  if (when === 'week' || when === 'tomorrow') {
    const days = await dailyForecast(ll, when === 'week' ? 7 : 2)
    const start = when === 'tomorrow' ? 1 : 0
    return `Forecast, ${label}:\n${days.slice(start, when === 'tomorrow' ? 2 : 7).map((d, i) => {
      const day = new Date(Date.now() + (i + start) * 86400_000).toLocaleDateString('en-US', { timeZone: tz(), weekday: 'short', month: 'short', day: 'numeric' })
      return `${day}: ${d.text}, high ${r(d.high)}, low ${r(d.low)}, ${d.rain}% rain (night ${d.nightRain}%)`
    }).join('\n')}`
  }
  const [now, today] = await Promise.all([currentWeather(ll), dailyForecast(ll, 1)])
  const d = today[0]
  return `Now at ${label}: ${r(now.temp)}° (feels ${r(now.feels)}), ${now.text}, ${now.humidity}% humidity.${d ? ` Today: high ${r(d.high)}, low ${r(d.low)}, ${d.text.toLowerCase()}, ${d.rain}% chance of rain.` : ''}`
}
