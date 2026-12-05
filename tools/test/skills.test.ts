import { beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { STATE_DIR } from '../config.ts'
import { availableTo, callSkill, guideLines, loadSkills, toolsFor } from '../skills/index.ts'
import type { Skill } from '../skills/types.ts'

let skills: Skill[]
beforeAll(async () => { skills = await loadSkills() })

describe('skill registry', () => {
  test('finds every skill file', () => {
    expect(skills.map(s => s.name).sort()).toEqual([
      'add_contact', 'add_event', 'add_watch', 'claude_usage', 'delete_event', 'expense_report', 'find_place', 'generate_image',
      'lid_battery_proof', 'list_events', 'list_watches', 'log_expense', 'propose_update', 'react', 'record_watch', 'remind_to_leave',
      'remove_watch', 'render_svg', 'reply_to', 'share_contact', 'store_delete', 'store_list', 'store_move', 'store_save', 'system_status',
      'travel_time', 'update_event', 'weather',
    ])
  })

  test('every skill is well formed', () => {
    for (const s of skills) {
      expect(s.name).toMatch(/^[a-z][a-z0-9_]*$/)
      expect(s.description.length).toBeGreaterThan(20)
      expect(s.guide.length).toBeGreaterThan(20)
      expect(['everyone', 'admin', 'others']).toContain(s.scope)
      expect(s.inputSchema.type).toBe('object')
      for (const r of s.inputSchema.required ?? []) expect(Object.keys(s.inputSchema.properties)).toContain(r)
      expect(typeof s.run).toBe('function')
    }
  })

  test('admin DMs and other chats see the right tools', () => {
    const admin = toolsFor(skills, { isAdmin: true }).map(t => t.name)
    const other = toolsFor(skills, { isAdmin: false }).map(t => t.name)
    expect(admin).toContain('system_status')
    expect(admin).toContain('generate_image')
    expect(admin).not.toContain('propose_update')
    expect(other).toEqual(expect.arrayContaining(['generate_image', 'render_svg', 'propose_update']))
    expect(other).not.toContain('add_contact')
    expect(other).not.toContain('system_status')
  })

  test('calling a tool outside its scope is refused', async () => {
    await expect(callSkill(skills, 'system_status', {}, { isAdmin: false })).rejects.toThrow(/isn't available/)
    await expect(callSkill(skills, 'propose_update', { file: 'shared', text: 'x' }, { isAdmin: true })).rejects.toThrow(/isn't available/)
    await expect(callSkill(skills, 'no_such_tool', {}, { isAdmin: true })).rejects.toThrow(/isn't available/)
  })

  test('guide lines label where each tool works', () => {
    const lines = guideLines(skills, 'Alex').split('\n')
    expect(lines.find(l => l.startsWith('- `list_events`'))).toContain('only in the chats set up for the family calendar')
    expect(lines).toHaveLength(skills.length)
    expect(lines.find(l => l.startsWith('- `system_status`'))).toContain("only in Alex's DM")
    expect(lines.find(l => l.startsWith('- `propose_update`'))).toContain("outside Alex's DM")
    expect(lines.find(l => l.startsWith('- `generate_image`'))).toMatch(/^- `generate_image`: /)
  })

  test('availableTo', () => {
    const s = (scope: Skill['scope']) => ({ scope }) as Skill
    const a = { isAdmin: true }, o = { isAdmin: false }
    expect([availableTo(s('everyone'), a), availableTo(s('everyone'), o)]).toEqual([true, true])
    expect([availableTo(s('admin'), a), availableTo(s('admin'), o)]).toEqual([true, false])
    expect([availableTo(s('others'), a), availableTo(s('others'), o)]).toEqual([false, true])
  })
})

describe('skills', () => {
  test('propose_update writes a proposal for the approval watcher', async () => {
    const out = await callSkill(skills, 'propose_update', { file: 'identity', text: '  Loves crunchy leaves  ' }, { isAdmin: false })
    expect(out).toBe('sent to Alex for approval')
    const dir = join(STATE_DIR, 'proposals')
    const files = readdirSync(dir)
    expect(files).toHaveLength(1)
    const p = JSON.parse(readFileSync(join(dir, files[0]!), 'utf8'))
    expect(p).toMatchObject({ file: 'identity', text: 'Loves crunchy leaves' })
    expect(p.code).toMatch(/^[0-9a-f]{6}$/)
  })

  test('propose_update validates its input', async () => {
    await expect(callSkill(skills, 'propose_update', { file: 'admin', text: 'x' }, { isAdmin: false })).rejects.toThrow(/identity or shared/)
    await expect(callSkill(skills, 'propose_update', { file: 'shared', text: ' ' }, { isAdmin: false })).rejects.toThrow(/required/)
  })

  test('share_contact refuses people who are not approved', async () => {
    require('fs').writeFileSync(process.env.HAL_ACCESS_FILE!, JSON.stringify({ allowFrom: ['+15555550100'], groups: {} }))
    await expect(callSkill(skills, 'share_contact', { handle: '555-555-0199' }, { isAdmin: true })).rejects.toThrow(/isn't approved yet.*Alex/)
  })

  test('add_contact goes through the dry-run contact code', async () => {
    expect(await callSkill(skills, 'add_contact', { first_name: 'Sam', phone: '5555550142' }, { isAdmin: true })).toBe('dry run: would add Sam ')
  })

  test('the MCP server file only wires skills together', () => {
    const server = readFileSync(join(import.meta.dir, '..', 'mcp-server.ts'), 'utf8')
    expect(server).toContain('loadSkills')
    expect(existsSync(join(import.meta.dir, '..', 'contacts-server.ts'))).toBe(false)
  })
})
