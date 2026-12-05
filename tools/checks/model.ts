// Chats run on config.models.primary while it has credits and fall back to
// config.models.fallback when it runs out. hal-chat.sh reads the model from
// ~/hal/state/model each time it starts Claude, so switching means writing that
// file and restarting the chat sessions (every chat session's command line names
// its settings file under state/chats, and nothing else does). A chat that hit the
// error gets a catch-up prompt once it's back, because a restart doesn't replay
// texts that already failed.
import { spawnSync } from 'child_process'
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { STATE_DIR, TRANSCRIPTS_DIR } from '../config.ts'
import { HOUR, typeInto } from './helpers.ts'
import type { Check } from './types.ts'

const MODEL_FILE = join(STATE_DIR, 'model')
const CHAT_STATE = join(STATE_DIR, 'chats')
export const OUT_OF_CREDITS = /out of usage credits|usage limit reached|hit your .*limit/i
const PROBE_EVERY = 6 * HOUR
const CATCH_UP = 'You were offline for a while because the model ran out of credits, and you are back now. Check chat_messages and answer whatever in this chat is still unanswered, once.'

const restartChats = () => spawnSync('/usr/bin/pkill', ['-f', `--settings ${CHAT_STATE}/`])

// Session id to screen name, from each chat's state folder.
function sessionScreens(): Map<string, string> {
  const out = new Map<string, string>()
  for (const slug of existsSync(CHAT_STATE) ? readdirSync(CHAT_STATE) : []) {
    try { out.set(readFileSync(join(CHAT_STATE, slug, 'session-id'), 'utf8').trim(), 'hal-chat-' + slug) } catch {}
  }
  return out
}

// Screens whose transcript shows the credits error since `since` (ISO time).
export function chatsOutOfCredits(since: string, now: number, dir = TRANSCRIPTS_DIR, names = sessionScreens()): { screens: string[]; latest: string } {
  const screens = new Set<string>()
  let latest = since
  for (const file of existsSync(dir) ? readdirSync(dir) : []) {
    if (!file.endsWith('.jsonl')) continue
    const path = join(dir, file)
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

export default {
  name: 'model-fallback',
  order: 130,
  run({ now, state, db, cfg, log, text, alert }) {
    const PRIMARY = cfg.models.primary
    const FALLBACK = cfg.models.fallback
    state.creditsSeenAt ??= new Date(now).toISOString()
    state.catchUp ??= {}
    // Catch-up prompts go out once the restarted session has had time to load.
    for (const [name, at] of Object.entries(state.catchUp as Record<string, number>)) {
      if (now - at < 45_000) continue
      delete state.catchUp[name]
      typeInto(name, CATCH_UP)
      log(`sent catch-up prompt to ${name}`)
    }

    let model = PRIMARY
    try { model = readFileSync(MODEL_FILE, 'utf8').trim() || PRIMARY } catch {}
    const { screens, latest } = chatsOutOfCredits(state.creditsSeenAt, now)
    state.creditsSeenAt = latest
    if (screens.length) {
      if (model === PRIMARY && FALLBACK && FALLBACK !== PRIMARY) {
        writeFileSync(MODEL_FILE, FALLBACK + '\n')
        state.lastPrimaryProbe = now
        restartChats()
        for (const s of screens) state.catchUp[s] = now
        log(`${PRIMARY} out of credits in ${screens.join(', ')}; switched chats to ${FALLBACK}`)
        text(`${PRIMARY} ran out of credits, so I switched every chat to ${FALLBACK} and restarted them. I'll try ${PRIMARY} again every 6 hours and switch back when it works.`)
      } else {
        alert('fallback-limit', `chats are hitting a usage limit even on ${model}, so I can't answer until it resets.`, 2 * HOUR)
      }
      return
    }

    // On the fallback, check now and then whether the primary works again, only
    // while the chats are quiet so the restart doesn't cut anyone off.
    if (model === PRIMARY || now - (state.lastPrimaryProbe ?? 0) < PROBE_EVERY) return
    const busy = db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM message WHERE date / 1000000000 + 978307200 > unixepoch() - 300`).get()?.n
    if (busy) return
    state.lastPrimaryProbe = now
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
  },
} satisfies Check
