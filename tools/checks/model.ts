// Each chat runs on its model from config.models (models.ts) while that model has
// credits. When chats hit the credits error, the models they were on are noted in
// state/models-out.json and just the chats set to those models are restarted;
// hal-chat.sh asks for the model on every start and gets config.models.fallback
// for them. Every 6 hours, while chats are quiet, each noted model is tried again
// and its chats are switched back when it answers. A chat that hit the error gets a
// catch-up prompt once it's back, because a restart doesn't replay texts that
// already failed.
import { spawnSync } from 'child_process'
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'fs'
import { join } from 'path'
import { STATE_DIR, TRANSCRIPTS_DIR } from '../config.ts'
import { adoptLegacy, planFallback, readOut, slugsOn, writeOut } from '../models.ts'
import { HOUR, typeInto } from './helpers.ts'
import type { Check } from './types.ts'

const CHAT_STATE = join(STATE_DIR, 'chats')
export const OUT_OF_CREDITS = /out of usage credits|usage limit reached|hit your .*limit/i
const PROBE_EVERY = 6 * HOUR
const CATCH_UP = 'You were offline for a while because the model ran out of credits, and you are back now. Check chat_messages and answer whatever in this chat is still unanswered, once.'

const chatSlugs = () => (existsSync(CHAT_STATE) ? readdirSync(CHAT_STATE) : [])
// Every chat session's command line names its settings file under state/chats, and
// nothing else does. hal-chat.sh starts the session again on the right model.
const restartChats = (slugs: string[]) => { for (const s of slugs) spawnSync('/usr/bin/pkill', ['-f', `--settings ${CHAT_STATE}/${s}/`]) }
const list = (items: string[]) => items.join(', ')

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
    const FALLBACK = cfg.models.fallback
    state.creditsSeenAt ??= new Date(now).toISOString()
    state.catchUp ??= {}
    state.modelProbes ??= {}
    adoptLegacy(now, cfg)
    // Catch-up prompts go out once the restarted session has had time to load.
    for (const [name, at] of Object.entries(state.catchUp as Record<string, number>)) {
      if (now - at < 45_000) continue
      delete state.catchUp[name]
      typeInto(name, CATCH_UP)
      log(`sent catch-up prompt to ${name}`)
    }

    const out = readOut()
    const { screens, latest } = chatsOutOfCredits(state.creditsSeenAt, now)
    state.creditsSeenAt = latest
    if (screens.length) {
      const { newlyOut, stuck } = planFallback(screens.map(s => s.replace(/^hal-chat-/, '')), out, cfg)
      if (newlyOut.length) {
        for (const model of newlyOut) { out[model] = now; state.modelProbes[model] = now }
        writeOut(out)
        const moved = slugsOn(newlyOut, chatSlugs(), cfg)
        restartChats(moved)
        for (const s of screens) state.catchUp[s] = now
        log(`${list(newlyOut)} out of credits in ${list(screens)}; switched ${moved.length} chats to ${FALLBACK}`)
        text(`${list(newlyOut)} ran out of credits, so I switched the ${moved.length === 1 ? 'chat' : `${moved.length} chats`} on it to ${FALLBACK} and restarted them. I'll try again every 6 hours and switch back when it works.`)
      }
      if (stuck.length) alert('fallback-limit', `chats are hitting a usage limit on ${list(stuck)} with nothing left to fall back to, so they can't answer until it resets.`, 2 * HOUR)
      return
    }

    // Now and then, check whether a model that ran out works again, only while the
    // chats are quiet so the restart doesn't cut anyone off. One model per tick.
    const model = Object.keys(out).find(k => now - (state.modelProbes[k] ?? out[k]!) >= PROBE_EVERY)
    for (const k of Object.keys(state.modelProbes)) if (!out[k]) delete state.modelProbes[k]
    if (!model) return
    const busy = db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM message WHERE date / 1000000000 + 978307200 > unixepoch() - 300`).get()?.n
    if (busy) return
    state.modelProbes[model] = now
    const probe = spawnSync('claude', ['-p', '--model', model, '--strict-mcp-config', 'Reply with just the word OK.'], {
      cwd: '/tmp', encoding: 'utf8', timeout: 120_000, env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
    })
    const answer = `${probe.stdout ?? ''} ${probe.stderr ?? ''}`
    if (probe.status === 0 && /\bOK\b/.test(probe.stdout ?? '') && !OUT_OF_CREDITS.test(answer)) {
      delete out[model]
      delete state.modelProbes[model]
      writeOut(out)
      restartChats(slugsOn([model], chatSlugs(), cfg))
      log(`${model} answers again; switched its chats back`)
      text(`${model} works again, so the chats set to it are back on it.`)
    } else {
      log(`${model} probe: still unavailable (${answer.trim().slice(0, 120)})`)
    }
  },
} satisfies Check
