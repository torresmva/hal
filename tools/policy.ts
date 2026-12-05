// Who may do what, in one place: each chat's Claude Code permissions, and who can
// approve an email. Pure functions over the config, so they can be unit tested.
import { adminNumberDm, config, slugOf, type Config } from './config.ts'

// Chat folders allowed the browser: the admin's phone-number DM and config.browser.chats.
export const browserSlugs = (c: Config = config()) => new Set([adminNumberDm(c), ...c.browser.chats].map(slugOf))

// Chats allowed to use the Gmail connector (claude.ai's), from config.gmail.chats.
export function gmailChatSlugs(c: Config = config()): Set<string> {
  return new Set(c.gmail.chats.map(ch => slugOf(ch.guid)))
}

// The people whose reply with a code approves an email sent from this chat, or
// null when the chat may not send email at all.
export function gmailApprovers(chatGuid: string, c: Config = config()): string[] | null {
  const entry = c.gmail.chats.find(ch => ch.guid === chatGuid)
  return entry && entry.approvers.length ? entry.approvers : null
}

// True when a chat's members are exactly the expected handles, ignoring order,
// duplicates, and case.
export function sameMembers(actual: string[], expected: string[]): boolean {
  const norm = (list: string[]) => [...new Set(list.map(h => h.toLowerCase()))].sort()
  const a = norm(actual)
  const e = norm(expected)
  return a.length === e.length && a.every((h, i) => h === e[i])
}

export function permissionsFor(slug: string, admin: boolean, c: Config = config()) {
  // No conversation has a shell, the admin's included: every chat can reach the web,
  // and a session that reads web pages must not be able to run commands or read
  // anything beyond its own notes and the shared memory files. The admin does system
  // work from their own terminal instead. Admin DMs can also edit memory.
  const gmail = gmailChatSlugs(c).has(slug)
  const allow = [`Read(~/hal-chats/${slug}/**)`, `Edit(~/hal-chats/${slug}/**)`]
  if (admin) allow.push('Edit(~/hal/memory/**)')
  // Chrome in the admin's phone-number DM and the chats in config.browser, which
  // hal-chat.sh also launches with --chrome. tools/web-guard.ts checks every Chrome
  // call and blocks scripts and uploads.
  if (browserSlugs(c).has(slug)) allow.push('mcp__claude-in-chrome__*')
  if (gmail) allow.push('mcp__claude_ai_Gmail')
  return {
    allow,
    deny: [
      'Bash',
      'Read(~/.claude/**)',
      'Read(~/.claude.json)',
      'Edit(~/.claude/**)',
      'Read(~/hal/state/**)',
      'Read(~/hal/logs/**)',
      'Read(~/hal/patches/**)',
      'Read(~/hal/config.json)',
      'Read(~/hal/admin-prompt.md)',
      'Edit(~/hal/CLAUDE.md)',
      'Edit(~/hal/.claude/**)',
      'Edit(~/hal/tools/**)',
      'Edit(~/hal/bin/**)',
      // A chat's file store (files.ts) is files/ in its own folder, which the allow
      // above already covers. Its trash is for the admin only.
      `Read(~/hal-chats/${slug}/files/.trash/**)`,
      `Edit(~/hal-chats/${slug}/files/.trash/**)`,
      'Read(~/Library/Messages/**)',
      'Read(~/Library/**)',
      ...(gmail ? [] : ['mcp__claude_ai_Gmail']),
    ],
  }
}
