// A chat's file store and expense ledger: files/ in its private folder, so no chat
// can see another's. Hal has no shell, so these fixed functions do what Read and
// Edit can't: list folders, copy a download or photo in, move, and delete (to a
// trash folder the chat is denied, never for good). Every path is checked to stay
// inside the store, and the only way in is from the chat's own folder.
import { createHash } from 'crypto'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from 'fs'
import { basename, dirname, extname, join, sep } from 'path'

export type Store = { root: string; chatDir: string; tz: string }
export const storeFor = (chatDir: string | undefined, tz: string): Store => {
  if (!chatDir) throw new Error('this session has no chat folder')
  return { root: join(chatDir, 'files'), chatDir, tz }
}
const TRASH = '.trash'
const LEDGER = join('expenses', 'ledger.csv')
const LEDGER_HEADER = 'date,amount,merchant,category,paid_by,note,receipt'
const MAX_FILE_BYTES = 50 * 1024 * 1024
const MAX_LISTED = 300

// ---- paths --------------------------------------------------------------------

// A path inside the store, given relative to it. Hidden names (the trash included),
// "..", and absolute paths are refused, and so is anything a symlink leads outside.
function storePath(s: Store, raw: unknown, what: string, allowRoot = false): string {
  let rel = String(raw ?? '').trim()
  if (rel.startsWith(s.root + sep)) rel = rel.slice(s.root.length + 1)
  else if (rel === s.root) rel = ''
  rel = rel.replace(/^\.\/+/, '').replace(/\/+$/, '')
  if (!rel) {
    if (allowRoot) return s.root
    throw new Error(`${what} is required`)
  }
  if (rel.startsWith('/') || rel.startsWith('~')) throw new Error(`${what} must be a path inside the file store, like "receipts/2026"`)
  const parts = rel.split('/')
  for (const part of parts) {
    if (!part || part.startsWith('.') || /[\x00-\x1f\\:]/.test(part) || part.length > 120) {
      throw new Error(`${what} has a name that isn't allowed: "${part}"`)
    }
  }
  if (parts.length > 8) throw new Error(`${what} is nested too deep`)
  const full = join(s.root, ...parts)
  assertInside(s.root, full)
  return full
}

// Follows symlinks on the part of the path that exists, so a link can't lead out.
function assertInside(root: string, full: string): void {
  mkdirSync(root, { recursive: true })
  let probe = full
  while (!existsSync(probe)) probe = dirname(probe)
  const real = realpathSync(probe)
  const realRoot = realpathSync(root)
  if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new Error('that path leads outside the allowed folder')
}

const relOf = (s: Store, full: string) => (full === s.root ? '' : full.slice(s.root.length + 1))
const sizeOf = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`
const today = (s: Store) => new Date().toLocaleDateString('en-CA', { timeZone: s.tz })
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')

function freeName(dir: string, name: string): string {
  let dest = join(dir, name)
  for (let n = 2; existsSync(dest); n++) dest = join(dir, `${basename(name, extname(name))} (${n})${extname(name)}`)
  return dest
}

// ---- files --------------------------------------------------------------------

export function storeList(s: Store, args: Record<string, unknown>): string {
  const root = storePath(s, args.folder, 'folder', true)
  if (root === s.root) mkdirSync(s.root, { recursive: true })
  if (!existsSync(root)) return `There is no folder "${relOf(s, root)}" yet. Saving a file into it creates it.`
  if (!statSync(root).isDirectory()) throw new Error('that is a file, not a folder; Read it instead')
  const lines: string[] = []
  let files = 0
  let bytes = 0
  const walk = (dir: string, depth: number): void => {
    const entries = readdirSync(dir, { withFileTypes: true })
      .filter(e => !e.name.startsWith('.'))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    for (const e of entries) {
      const full = join(dir, e.name)
      if (e.isDirectory()) {
        if (lines.length < MAX_LISTED) lines.push(`${'  '.repeat(depth)}${e.name}/`)
        walk(full, depth + 1)
      } else if (e.isFile()) {
        const st = statSync(full)
        files++
        bytes += st.size
        if (lines.length < MAX_LISTED) {
          lines.push(`${'  '.repeat(depth)}${e.name}  (${sizeOf(st.size)}, ${st.mtime.toLocaleDateString('en-CA', { timeZone: s.tz })})`)
        }
      }
    }
  }
  walk(root, 0)
  if (!lines.length) return `${relOf(s, root) || 'The file store'} is empty.`
  const more = lines.length >= MAX_LISTED ? '\n(more not shown; list a subfolder to see the rest)' : ''
  return `${root}/\n${lines.join('\n')}${more}\n\n${files} files, ${sizeOf(bytes)}. Read a file with its full path under ${s.root}.`
}

export function storeSave(s: Store, args: Record<string, unknown>): string {
  const chatDir = s.chatDir
  const source = String(args.source ?? '')
  if (!source.startsWith('/')) throw new Error("source must be the full path of a file in this chat's folder (downloads/ or images/)")
  if (!existsSync(source)) throw new Error('there is no file at that source path')
  assertInside(chatDir, source)
  if (source.startsWith(s.root + sep)) throw new Error('that file is already in the store; use store_move to reorganize')
  const st = statSync(source)
  if (!st.isFile()) throw new Error('source must be a file')
  if (st.size > MAX_FILE_BYTES) throw new Error(`that file is ${sizeOf(st.size)}; the limit is ${sizeOf(MAX_FILE_BYTES)}`)

  const dir = storePath(s, args.folder, 'folder')
  const rawName = String(args.name ?? '').trim() || basename(source)
  let name = rawName.replace(/[\/\\:\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file'
  if (!extname(name)) name += extname(source)
  mkdirSync(dir, { recursive: true })

  // The same file saved twice is one file: a restart or a second look at an email
  // must not pile up copies.
  const hash = sha(source)
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const other = join(dir, e.name)
    if (e.isFile() && statSync(other).size === st.size && sha(other) === hash) {
      return `Already saved: ${other} is the same file. Nothing was copied.`
    }
  }
  const dest = freeName(dir, name)
  copyFileSync(source, dest)
  return `Saved ${dest} (${sizeOf(st.size)}).`
}

export function storeMove(s: Store, args: Record<string, unknown>): string {
  const from = storePath(s, args.from, 'from')
  const to = storePath(s, args.to, 'to')
  if (!existsSync(from)) throw new Error(`there is nothing at "${relOf(s, from)}"`)
  if (existsSync(to)) throw new Error(`"${relOf(s, to)}" already exists; pick another name, or delete that one first`)
  if (to.startsWith(from + sep)) throw new Error("a folder can't be moved inside itself")
  mkdirSync(dirname(to), { recursive: true })
  renameSync(from, to)
  return `Moved ${relOf(s, from)} to ${to}.`
}

export function storeDelete(s: Store, args: Record<string, unknown>): string {
  const target = storePath(s, args.path, 'path')
  if (!existsSync(target)) throw new Error(`there is nothing at "${relOf(s, target)}"`)
  if (relOf(s, target) === LEDGER) throw new Error("the expense ledger can't be deleted; fix a row with Edit instead")
  const trash = join(s.root, TRASH)
  mkdirSync(trash, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  renameSync(target, join(trash, `${stamp} ${basename(target)}`))
  return `Deleted ${relOf(s, target)}. It sits in this store's trash, where only the admin can get it back or remove it for good.`
}

// ---- expenses -----------------------------------------------------------------

const quote = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
const clean = (v: unknown, max: number) => String(v ?? '').replace(/[\x00-\x1f]+/g, ' ').trim().slice(0, max)
const money = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

function parseCsvLine(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++ }
      else if (ch === '"') quoted = false
      else cur += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { out.push(cur); cur = '' }
    else cur += ch
  }
  out.push(cur)
  return out
}

type Expense = { date: string; amount: number; merchant: string; category: string; paidBy: string; note: string; receipt: string }

function readLedger(s: Store): { rows: Expense[]; bad: number } {
  const file = join(s.root, LEDGER)
  if (!existsSync(file)) return { rows: [], bad: 0 }
  const rows: Expense[] = []
  let bad = 0
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/).slice(1)) {
    if (!line.trim()) continue
    const [date = '', amount = '', merchant = '', category = '', paidBy = '', note = '', receipt = ''] = parseCsvLine(line)
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Number(amount)) || amount.trim() === '') { bad++; continue }
    rows.push({ date, amount: Number(amount), merchant, category: category.toLowerCase(), paidBy, note, receipt })
  }
  return { rows, bad }
}

function validDate(raw: unknown, what: string): string {
  const date = String(raw)
  const d = new Date(`${date}T12:00:00Z`)
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) {
    throw new Error(`${what} must be a real date as YYYY-MM-DD`)
  }
  return date
}

export function logExpense(s: Store, args: Record<string, unknown>): string {
  const date = args.date ? validDate(args.date, 'date') : today(s)
  const amount = Math.round(Number(args.amount) * 100) / 100
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) >= 1_000_000) throw new Error('amount must be a number of dollars, like 42.17 (negative for a refund)')
  const merchant = clean(args.merchant, 80)
  const category = clean(args.category, 40).toLowerCase()
  if (!merchant) throw new Error('merchant is required')
  if (!category) throw new Error('category is required')
  const paidBy = clean(args.paid_by, 40)
  const note = clean(args.note, 200)
  let receipt = ''
  if (args.receipt) {
    const full = storePath(s, args.receipt, 'receipt')
    if (!existsSync(full)) throw new Error(`there is no stored file at "${relOf(s, full)}"; save the receipt with store_save first`)
    receipt = relOf(s, full)
  }

  const { rows } = readLedger(s)
  const same = rows.find(r => r.date === date && r.amount === amount && r.merchant.toLowerCase() === merchant.toLowerCase())
  if (same && args.allow_duplicate !== true) {
    return `Not logged: ${money(amount)} at ${same.merchant} on ${date} is already in the ledger. If this really is a second purchase, call again with allow_duplicate true.`
  }
  const file = join(s.root, LEDGER)
  mkdirSync(dirname(file), { recursive: true })
  if (!existsSync(file)) writeFileSync(file, LEDGER_HEADER + '\n')
  else if (!readFileSync(file, 'utf8').endsWith('\n')) appendFileSync(file, '\n')
  appendFileSync(file, [date, amount.toFixed(2), merchant, category, paidBy, note, receipt].map(quote).join(',') + '\n')

  const month = date.slice(0, 7)
  const monthRows = [...rows, { date, amount, category } as Expense].filter(r => r.date.startsWith(month))
  const sum = (list: Expense[]) => list.reduce((t, r) => t + r.amount, 0)
  const known = [...new Set(rows.map(r => r.category))].sort()
  const isNew = !known.includes(category) && known.length ? ` "${category}" is a new category; the others so far are ${known.join(', ')}.` : ''
  return `Logged ${money(amount)} at ${merchant} on ${date} under ${category}. ${month} so far: ${money(sum(monthRows.filter(r => r.category === category)))} in ${category}, ${money(sum(monthRows))} in all.${isNew}`
}

export function expenseReport(s: Store, args: Record<string, unknown>): string {
  const now = today(s)
  const from = args.from ? validDate(args.from, 'from') : `${now.slice(0, 7)}-01`
  const to = args.to ? validDate(args.to, 'to') : now
  if (from > to) throw new Error('from must not be after to')
  const category = clean(args.category, 40).toLowerCase()
  const merchant = clean(args.merchant, 80).toLowerCase()
  const { rows, bad } = readLedger(s)
  const hit = rows
    .filter(r => r.date >= from && r.date <= to)
    .filter(r => !category || r.category === category)
    .filter(r => !merchant || r.merchant.toLowerCase().includes(merchant))
    .sort((a, b) => a.date.localeCompare(b.date))
  const warn = bad ? `\n\n${bad} ledger line${bad === 1 ? '' : 's'} could not be read and ${bad === 1 ? 'is' : 'are'} not counted; Read ${join(s.root, LEDGER)} and fix ${bad === 1 ? 'it' : 'them'}.` : ''
  if (!hit.length) return `No expenses logged from ${from} to ${to}${category ? ` in ${category}` : ''}${merchant ? ` at "${merchant}"` : ''}.${warn}`

  const totals = new Map<string, { sum: number; n: number }>()
  for (const r of hit) {
    const t = totals.get(r.category) ?? { sum: 0, n: 0 }
    t.sum += r.amount
    t.n++
    totals.set(r.category, t)
  }
  const total = hit.reduce((t, r) => t + r.amount, 0)
  const byCategory = [...totals].sort((a, b) => b[1].sum - a[1].sum).map(([c, t]) => `  ${c}: ${money(t.sum)} (${t.n})`)
  const shown = hit.slice(-60)
  const list = shown.map(r => `  ${r.date}  ${money(r.amount)}  ${r.merchant}  [${r.category}]${r.paidBy ? `  paid by ${r.paidBy}` : ''}${r.note ? `  ${r.note}` : ''}${r.receipt ? `  receipt: ${r.receipt}` : ''}`)
  return [
    `Expenses ${from} to ${to}: ${money(total)} across ${hit.length} item${hit.length === 1 ? '' : 's'}.`,
    'By category:',
    ...byCategory,
    hit.length > shown.length ? `Last ${shown.length} items:` : 'Items:',
    ...list,
  ].join('\n') + warn
}
