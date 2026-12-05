#!/usr/bin/env bun
// Prints one value from ~/hal/config.json (with defaults applied) for the shell
// scripts, so they share the single config file with the TypeScript tools.
//   bun config-get.ts models.primary      -> claude-fable-5-1
//   bun config-get.ts heartbeat.hours     -> 9 13 17 20   (arrays: space-separated)
//   bun config-get.ts transcripts         -> Claude Code's transcript folder for ~/hal
import { config, TRANSCRIPTS_DIR } from './config.ts'

const key = process.argv[2] ?? ''
if (key === 'transcripts') {
  console.log(TRANSCRIPTS_DIR)
} else {
  let v: unknown = config()
  for (const part of key.split('.')) v = v == null ? undefined : (v as Record<string, unknown>)[part]
  if (v === undefined) {
    console.error(`no config value: ${key}`)
    process.exit(1)
  }
  console.log(Array.isArray(v) ? v.join(' ') : typeof v === 'object' ? JSON.stringify(v) : String(v))
}
