// Pure helpers for gmail-guard.ts.

// Same value with object keys sorted, so equal arguments hash the same.
export function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical)
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as any)[k])]))
  return v
}

// One line describing an outgoing email, for the approval text.
export function summary(tool: string, a: Record<string, any>): string {
  const pick = (...ks: string[]) => ks.map((k) => a[k]).find((x) => x != null)
  const list = (x: unknown) => (Array.isArray(x) ? x.join(', ') : x ? String(x) : '')
  const to = list(pick('to', 'toRecipients', 'recipients'))
  const cc = list(pick('cc', 'ccRecipients'))
  const subject = pick('subject')
  const body = String(pick('body', 'text', 'plainTextBody', 'htmlBody', 'message') ?? '').replace(/\s+/g, ' ').trim()
  const kind = tool.endsWith('__reply') ? 'reply' : tool.endsWith('__forward') ? 'forward' : 'email'
  return [
    `a ${kind}`,
    to && `to ${to}`,
    cc && `cc ${cc}`,
    subject && `subject "${String(subject).slice(0, 80)}"`,
    body && `starting "${body.slice(0, 100)}${body.length > 100 ? '…' : ''}"`,
  ].filter(Boolean).join(', ')
}
