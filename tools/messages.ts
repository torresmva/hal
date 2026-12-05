// Pure helpers for reading Messages' chat.db rows and the admin's text commands.
// No side effects, so they can be unit tested.

// Newer macOS versions leave message.text empty and keep the words in
// attributedBody, a serialized NSAttributedString. The string follows the
// "NSString" class name, a 0x2b ("+") marker, and a variable-length size.
export function bodyOf(r: { text: string | null; attributedBody: Uint8Array | null }): string {
  if (r.text) return r.text
  if (!r.attributedBody) return ''
  const buf = Buffer.from(r.attributedBody)
  let i = buf.indexOf('NSString')
  if (i < 0) return ''
  i += 'NSString'.length
  while (i < buf.length && buf[i] !== 0x2b) i++
  if (i >= buf.length) return ''
  i++
  let len: number
  const b = buf[i++]!
  if (b === 0x81) { len = buf[i]!; i += 1 }
  else if (b === 0x82) { len = buf.readUInt16LE(i); i += 2 }
  else if (b === 0x83) { len = buf.readUIntLE(i, 3); i += 3 }
  else len = b
  if (i + len > buf.length) return ''
  return buf.toString('utf8', i, i + len)
}

export type AdminCommand =
  | { kind: 'approve'; code: string; name: string }
  | { kind: 'deny'; code: string }
  | { kind: 'remove'; handle: string }

// "approve 1a2b3c Jane Doe", "deny 1a2b3c", "remove +15555550100". Anything else is
// an ordinary message.
export function parseAdminCommand(text: string): AdminCommand | null {
  const decision = /^\s*(approve|deny)\s+([a-f0-9]{6})(?:\s+(.+?))?\s*$/i.exec(text)
  if (decision) {
    const code = decision[2]!.toLowerCase()
    return decision[1]!.toLowerCase() === 'approve'
      ? { kind: 'approve', code, name: (decision[3] ?? '').trim() }
      : { kind: 'deny', code }
  }
  const removal = /^\s*remove\s+(\S.*?)\s*$/i.exec(text)
  if (removal) return { kind: 'remove', handle: removal[1]! }
  return null
}

export function mentionsBot(text: string, patterns: string[] | undefined): boolean {
  return (patterns ?? []).some(p => {
    try {
      return new RegExp(p, 'i').test(text)
    } catch {
      return false
    }
  })
}
