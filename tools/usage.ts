#!/usr/bin/env bun
// Usage report. Tokens come from this Mac's Claude Code transcripts, and plan
// percentages come from the status line data, which cover the whole account.
import { Database } from 'bun:sqlite'
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { HOME, SETUP_TRANSCRIPTS_DIR, STATE_DIR, TRANSCRIPTS_DIR } from './config.ts'

const SETUP_DIR = SETUP_TRANSCRIPTS_DIR
const HAL_DIR = TRANSCRIPTS_DIR
const HOUR = 3_600_000
const compact = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n)

type Usage = { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number }
type Totals = { fresh: number; cached: number; output: number; replies: number }
const blank = (): Totals => ({ fresh: 0, cached: 0, output: 0, replies: 0 })

function jsonlFiles(dir: string): string[] {
  const out: string[] = []
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...jsonlFiles(path))
    else if (name.endsWith('.jsonl')) out.push(path)
  }
  return out
}

function chatLabels(): Map<string, string> {
  const labels = new Map<string, string>()
  const slugToName = new Map<string, string>()
  try {
    const db = new Database(join(HOME, 'Library', 'Messages', 'chat.db'), { readonly: true })
    const chats = db.query<{ guid: string; style: number; name: string | null; ident: string }, []>(
      `SELECT guid, style, display_name AS name, chat_identifier AS ident FROM chat`,
    ).all()
    const members = db.query<{ id: string }, [string]>(
      `SELECT h.id FROM handle h JOIN chat_handle_join j ON j.handle_id = h.ROWID
       JOIN chat c ON c.ROWID = j.chat_id WHERE c.guid = ?`,
    )
    for (const c of chats) {
      const who = members.all(c.guid).map(m => m.id).join(', ')
      slugToName.set(
        c.guid.replace(/[^A-Za-z0-9]/g, '_'),
        c.style === 45 ? `DM ${c.ident}` : `Group ${c.name ? `"${c.name}" ` : ''}(${who})`,
      )
    }
    db.close()
  } catch {}
  const stateDir = join(STATE_DIR, 'chats')
  for (const slug of existsSync(stateDir) ? readdirSync(stateDir) : []) {
    try {
      const sid = readFileSync(join(stateDir, slug, 'session-id'), 'utf8').trim()
      labels.set(sid, slugToName.get(slug) ?? slug)
    } catch {}
  }
  return labels
}

function collect() {
  const now = Date.now()
  const startOfDay = new Date().setHours(0, 0, 0, 0)
  const labels = chatLabels()
  const windows = { h5: blank(), today: blank(), d7: blank() }
  const setup = blank()
  const halAll = blank()
  const perChat = new Map<string, Totals>()
  const seen = new Set<string>()
  const add = (t: Totals, u: Usage) => {
    t.fresh += (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
    t.cached += u.cache_read_input_tokens ?? 0
    t.output += u.output_tokens ?? 0
    t.replies += 1
  }
  for (const project of [SETUP_DIR, HAL_DIR]) {
    for (const file of jsonlFiles(project)) {
      const sid = file.split('/').pop()!.replace('.jsonl', '')
      // Streaming writes several rows per reply, each with the full count, so use the last.
      const rows = new Map<string, { at: number; u: Usage }>()
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line.includes('"usage"')) continue
        try {
          const row = JSON.parse(line)
          if (row.type !== 'assistant' || !row.message?.usage || !row.message.id) continue
          rows.set(row.message.id, { at: Date.parse(row.timestamp), u: row.message.usage })
        } catch {}
      }
      for (const [id, { at, u }] of rows) {
        if (seen.has(id)) continue
        seen.add(id)
        if (project === SETUP_DIR) {
          add(setup, u)
        } else {
          add(halAll, u)
          const label = labels.get(sid) ?? 'Earlier Hal sessions'
          if (!perChat.has(label)) perChat.set(label, blank())
          add(perChat.get(label)!, u)
        }
        if (now - at < 5 * HOUR) add(windows.h5, u)
        if (at >= startOfDay) add(windows.today, u)
        if (now - at < 168 * HOUR) add(windows.d7, u)
      }
    }
  }
  return { windows, setup, halAll, perChat }
}

function planLines(): string[] {
  try {
    const plan = JSON.parse(readFileSync(join(STATE_DIR, 'usage', 'plan.json'), 'utf8'))
    const age = Math.round((Date.now() / 1000 - plan.updated) / 60)
    const part = (name: string, w?: { used_percentage: number; resets_at: number }) => {
      if (!w) return null
      const reset = new Date(w.resets_at * 1000).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })
      return `${name}: ${Math.round(w.used_percentage)}% used, resets ${reset}`
    }
    return [
      'Whole Claude plan, including your other use:',
      ...[part('5-hour', plan.five_hour), part('7-day', plan.seven_day)].filter((l): l is string => !!l),
      `(as of ${age} min ago; it only updates when a session here gets a Claude response)`,
    ]
  } catch {
    return ['Whole Claude plan: no reading yet. It appears after the next Claude response in a session here.']
  }
}

const line = (t: Totals) => `${compact(t.fresh + t.output)} new, ${compact(t.cached)} cached, ${t.replies} responses`
const { windows, setup, halAll, perChat } = collect()
const chats = [...perChat.entries()].sort((a, b) => b[1].fresh + b[1].output - (a[1].fresh + a[1].output))
console.log(
  [
    ...planLines(),
    '',
    'This Mac only (setup session plus Hal):',
    `Last 5 hours: ${line(windows.h5)}`,
    `Today: ${line(windows.today)}`,
    `Last 7 days: ${line(windows.d7)}`,
    '',
    'All time, by session:',
    `Setup session: ${line(setup)}`,
    `Hal, all chats: ${line(halAll)}`,
    ...chats.map(([name, t]) => `  ${name}: ${line(t)}`),
  ].join('\n'),
)
