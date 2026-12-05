// A skill is one tool Hal can call. Drop a file in tools/skills/ that default-exports
// a Skill (or an array of them) and it is picked up everywhere: the MCP server lists
// it, setup puts its guide line in Hal's prompt, and the tests check it. Chat
// sessions are allowed the whole hal-tools server, so no permission edit is needed.
import type { Config } from '../config.ts'

export type SkillContext = {
  isAdmin: boolean // the admin's own DM (phone or email)
  chatDir?: string // this chat's private folder, ~/hal-chats/<slug>
  chatGuid?: string // this chat's iMessage id
}

export type Skill = {
  name: string // snake_case; Claude sees it as mcp__hal-tools__<name>
  description: string // what the tool does, shown to Claude with the schema
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[] }
  // everyone: every chat. admin: only the admin's DM. others: every chat except the admin's DM.
  scope: 'everyone' | 'admin' | 'others'
  // One or two sentences for Hal's prompt: when to use it and how. May use
  // {{ADMIN_NAME}} and the other setup placeholders.
  guide: string
  // Optional: switch the skill off entirely from config (it's then not listed or in the prompt).
  enabled?(cfg: Config): boolean
  // Optional: narrow which chats get it beyond scope, e.g. a list of chats in config.
  // `where` then describes those chats for the prompt.
  available?(ctx: SkillContext, cfg: Config): boolean
  where?: string
  run(args: Record<string, unknown>, ctx: SkillContext): string | Promise<string>
}
