#!/usr/bin/env bun
// Prints one value from ~/hal/config.json (with defaults applied) for the shell
// scripts, so they share the single config file with the TypeScript tools.
//   bun config-get.ts models.primary      -> claude-fable-5-1
//   bun config-get.ts heartbeat.hours     -> 9 13 17 20   (arrays: space-separated)
//   bun config-get.ts transcripts         -> Claude Code's transcript folder for ~/hal
//   bun config-get.ts model <chat slug>   -> the model that chat should start on now
//   bun config-get.ts typing <chat guid>  -> 1 if Hal shows typing and read receipts there, else 0
//   bun config-get.ts browser <chat guid> -> 1 if that chat may drive Chrome, else 0
import { browserIn, config, TRANSCRIPTS_DIR, typingIn } from './config.ts'
import { effectiveModel } from './models.ts'

const key = process.argv[2] ?? ''
if (key === 'transcripts') {
  console.log(TRANSCRIPTS_DIR)
} else if (key === 'browser') {
  console.log(browserIn(process.argv[3] ?? '') ? 1 : 0)
} else if (key === 'typing') {
  console.log(typingIn(process.argv[3] ?? '') ? 1 : 0)
} else if (key === 'model') {
  console.log(effectiveModel(process.argv[3] ?? ''))
} else {
  let v: unknown = config()
  for (const part of key.split('.')) v = v == null ? undefined : (v as Record<string, unknown>)[part]
  if (v === undefined) {
    console.error(`no config value: ${key}`)
    process.exit(1)
  }
  console.log(Array.isArray(v) ? v.join(' ') : typeof v === 'object' ? JSON.stringify(v) : String(v))
}
