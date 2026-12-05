#!/usr/bin/env bun
// Hal's own tools, served over MCP as "hal-tools". Every tool is a skill in
// tools/skills/; this file only lists and runs them. Which tools a chat sees
// depends on HAL_IS_ADMIN, set per chat by hal-chat.sh.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { callSkill, loadSkills, toolsFor } from './skills/index.ts'
import type { SkillContext } from './skills/types.ts'

const ctx: SkillContext = {
  isAdmin: process.env.HAL_IS_ADMIN === 'true',
  chatDir: process.env.HAL_CHAT_DIR,
  chatGuid: process.env.HAL_CHAT_GUID,
}
const skills = await loadSkills()
const mcp = new Server({ name: 'hal-tools', version: '2.0.0' }, { capabilities: { tools: {} } })

mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolsFor(skills, ctx.isAdmin) }))

mcp.setRequestHandler(CallToolRequestSchema, async req => {
  const name = req.params.name
  try {
    const text = await callSkill(skills, name, (req.params.arguments ?? {}) as Record<string, unknown>, ctx)
    return { content: [{ type: 'text', text }] }
  } catch (err) {
    return { content: [{ type: 'text', text: `${name} failed: ${err instanceof Error ? err.message : String(err)}` }], isError: true }
  }
})

await mcp.connect(new StdioServerTransport())
process.stdin.on('end', () => process.exit(0))
process.stdin.on('close', () => process.exit(0))
