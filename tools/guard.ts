// The decision logic behind web-guard.ts, as a pure function: given one web or
// Chrome tool call and the private values that must never leave, return why it's
// blocked, or null to allow it.

export type Secret = { kind: string; value: string }
export type ToolCall = { tool_name?: string; tool_input?: Record<string, unknown> }

const decode = (s: string) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')) } catch { return s } }

// Private phone numbers (last 10 digits) and email addresses found in a text.
export function secretsFrom(body: string): Secret[] {
  const out: Secret[] = []
  for (const m of body.matchAll(/\+?\d[\d\s().-]{8,}\d/g)) {
    const digits = m[0].replace(/\D/g, '')
    if (digits.length >= 10) out.push({ kind: 'a phone number', value: digits.slice(-10) })
  }
  for (const m of body.matchAll(/[\w.+-]+@[\w-]+\.[\w.-]+/g)) out.push({ kind: 'an email address', value: m[0].toLowerCase() })
  return out
}

// Sites this Mac's Chrome is likely signed in to as Hal or as the admin: mail,
// accounts, cloud storage, the Claude account. A chat that isn't the admin's own
// has no business in them, whoever asks. This checks the addresses Hal is told to
// open; it can't see where a click on a page leads, so it's a fence, not a wall.
const SIGNED_IN = /(^|\.)((mail|accounts|myaccount|drive|docs|sheets|slides|calendar|contacts|photos|keep|voice|messages|pay|passwords|takeout|admin)\.google\.com|gmail\.com|icloud\.com|appleid\.apple\.com|account\.apple\.com|claude\.ai|console\.anthropic\.com|platform\.claude\.com)$/i

export function checkWebCall(input: ToolCall, secrets: Secret[], opts: { admin?: boolean } = { admin: true }): string | null {
  const tool = input.tool_name ?? ''
  const chrome = tool.startsWith('mcp__claude-in-chrome__')

  // Every URL in the call, including ones nested in a Chrome batch.
  const urls: string[] = []
  const collectUrls = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(collectUrls)
    else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (k === 'url' && typeof x === 'string') urls.push(x)
        else collectUrls(x)
      }
    }
  }
  collectUrls(input.tool_input)

  // For Chrome, everything in the call can reach a page: typed text, form values,
  // search boxes. So the whole input is checked, not just the URL.
  const raw = chrome ? JSON.stringify(input.tool_input ?? {}) : `${urls.join(' ')} ${String(input.tool_input?.query ?? '')}`
  const text = `${raw} ${decode(raw)}`
  // Chrome inputs carry tab ids and click coordinates, so join digits only within one
  // number-like run there; joining every digit could make a false match.
  const textDigits = chrome
    ? [...decode(raw).matchAll(/\+?\d[\d\s().-]*\d/g)].map(m => m[0].replace(/\D/g, '')).join(' ')
    : decode(raw).replace(/\D/g, '')

  if (chrome) {
    // Page scripts can send anything anywhere, uploads hand over files from this Mac,
    // and recordings save files. None of them can be checked, so none are allowed.
    const banned = /javascript_tool|file_upload|upload_image|gif_creator/
    if (banned.test(tool) || banned.test(raw)) return 'page scripts, file uploads, and recordings are not allowed for Hal'
  }

  for (const url of urls) {
    if (tool !== 'WebFetch' && !chrome) break
    if (chrome && (url === 'back' || url === 'forward')) continue
    let u: URL
    try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`) } catch { return 'that is not a valid web address' }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return `${u.protocol} addresses are not allowed`
    if (chrome && !opts.admin && SIGNED_IN.test(u.hostname)) return 'signed-in sites like mail, accounts, and cloud storage are off limits in this chat'
    if (u.username || u.password) return 'addresses with credentials are not allowed'
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    if (
      !host.includes('.') || host.endsWith('.local') || host.endsWith('.localhost') || host === 'localhost' ||
      /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || /^(::1|fe80:|fc|fd)/i.test(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host)
    ) return 'addresses on this network, this Mac, or raw IP addresses are not allowed'
    if (/[?&#][^=&#]*=[^&#]{200,}/.test(url)) return 'that address carries a long block of data'
  }

  const lower = text.toLowerCase()
  for (const s of secrets) {
    if (s.kind === 'a phone number' ? textDigits.includes(s.value) : lower.includes(s.value)) return `${s.kind} from Hal's notes would have been sent out`
  }
  if (/[\w.+-]+@[\w-]+\.[\w.-]+/.test(text)) return 'an email address would have been sent out'
  return null
}
