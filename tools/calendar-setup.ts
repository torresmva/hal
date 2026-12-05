#!/usr/bin/env bun
// Lists the iCloud calendars Hal's Apple ID can see, so you can put the right one in
// config.json as calendar.collection. Needs ~/hal/state/icloud-app-password first
// (see README: "Family calendar").
import { existsSync } from 'fs'
import { config } from './config.ts'
import { calendarHome, dav, PASSWORD_FILE } from './calendar.ts'

if (!existsSync(PASSWORD_FILE)) {
  console.error(`Save an app-specific password for ${config().bot.appleId} to ${PASSWORD_FILE} first (see README).`)
  process.exit(1)
}
const home = await calendarHome()
const xml = await (await dav('PROPFIND', home, '<d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:resourcetype/><d:current-user-privilege-set/></d:prop></d:propfind>', { depth: '1' })).text()
console.log(`Calendars for ${config().bot.appleId}:\n`)
for (const r of xml.split(/<(?:\w+:)?response[\s>]/).slice(1)) {
  const rt = r.match(/<(?:\w+:)?resourcetype[^>]*>([\s\S]*?)<\/(?:\w+:)?resourcetype>/)?.[1] ?? ''
  if (!/calendar[\s/>]/.test(rt) || /notification|inbox|outbox/.test(rt)) continue
  const href = r.match(/<(?:\w+:)?href[^>]*>([^<]+)</)?.[1] ?? ''
  const id = href.replace(/\/$/, '').split('/').pop()
  const name = r.match(/<(?:\w+:)?displayname[^>]*>([^<]*)</)?.[1] ?? '(no name)'
  const shared = /shared/.test(rt) ? 'shared with Hal' : "Hal's own"
  const write = /<(?:\w+:)?(write|write-content|all)[\s/>]/.test(r) ? 'can edit' : 'read-only'
  console.log(`  ${name.padEnd(24)} ${shared.padEnd(16)} ${write.padEnd(10)} id: ${id}`)
}
console.log('\nCopy the id of the shared calendar to manage into config.json as calendar.collection.')
