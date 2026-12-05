import { beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { config, HAL_DIR, MEMORY_DIR } from '../config.ts'
import { ACCESS_FILE, LAUNCH_AGENTS, render, renderAll, templateVars } from '../setup.ts'

describe('render', () => {
  test('fills placeholders and refuses unknown ones', () => {
    expect(render('Hi {{ADMIN_NAME}}', { ADMIN_NAME: 'Alex' })).toBe('Hi Alex')
    expect(() => render('{{NOPE}}', {})).toThrow(/unknown placeholder/)
  })
})

describe('renderAll', () => {
  let results: Awaited<ReturnType<typeof renderAll>>
  beforeAll(async () => { results = await renderAll(config(), '/opt/bun/bin/bun') })
  const read = (p: string) => readFileSync(p, 'utf8')

  test('writes every generated file with no placeholders left', () => {
    const files = [
      join(HAL_DIR, 'CLAUDE.md'), join(HAL_DIR, 'admin-prompt.md'), join(HAL_DIR, '.mcp.json'),
      join(HAL_DIR, '.claude', 'settings.json'), join(HAL_DIR, 'contact', 'hal.vcf'),
      ...readdirSync(MEMORY_DIR).map(f => join(MEMORY_DIR, f)),
      ...readdirSync(LAUNCH_AGENTS).map(f => join(LAUNCH_AGENTS, f)),
    ]
    expect(files.length).toBe(11)
    for (const f of files) {
      expect(existsSync(f)).toBe(true)
      expect(read(f)).not.toMatch(/\{\{|\}\}/)
    }
    expect(results.every(r => r.action === 'wrote')).toBe(true)
  })

  test('JSON outputs parse and point at this install', () => {
    const settings = JSON.parse(read(join(HAL_DIR, '.claude', 'settings.json')))
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toBe(`/opt/bun/bin/bun run ${HAL_DIR}/tools/web-guard.ts`)
    const mcp = JSON.parse(read(join(HAL_DIR, '.mcp.json')))
    expect(mcp.mcpServers['hal-tools'].args).toEqual(['run', `${HAL_DIR}/tools/mcp-server.ts`])
    expect(settings.enabledMcpjsonServers).toEqual(['hal-tools'])
    expect(settings.permissions.allow).toContain('mcp__hal-tools')
  })

  test('the prompt names the configured admin and their exact handles', () => {
    const md = read(join(HAL_DIR, 'CLAUDE.md'))
    expect(md).toContain('## Alex is the admin')
    expect(md).toContain('exactly `+15555550100` or `alex@example.com`')
    expect(md).toContain(`${HAL_DIR}/contact/hal.vcf`)
    expect(md).toContain('morning brief')
    // Every skill's guide made it into the prompt, with placeholders filled in.
    expect(md).toContain("- `add_contact`, only in Alex's DM: when Alex asks you to add someone")
    expect(md).toContain("- `propose_update`, outside Alex's DM:")
    expect(md).toContain('- `render_svg`: write SVG code')
    expect(md).not.toContain('list_events') // calendar is off in this config
  })

  test('launchd jobs point at the install', () => {
    expect(read(join(LAUNCH_AGENTS, 'com.hal.watchdog.plist'))).toContain(`<string>${HAL_DIR}/bin/hal-watchdog.sh</string>`)
  })

  test('seeds the iMessage allowlist with the admin', () => {
    const access = JSON.parse(read(ACCESS_FILE))
    expect(access.dmPolicy).toBe('allowlist')
    expect(access.allowFrom).toEqual(['+15555550100', 'alex@example.com'])
  })

  test('rerunning keeps memory and existing approvals, but re-adds a missing admin', async () => {
    writeFileSync(join(MEMORY_DIR, 'family.md'), '# Family\n- learned stuff\n')
    writeFileSync(ACCESS_FILE, JSON.stringify({ allowFrom: ['+15555550142'], groups: { g: {} } }))
    const again = await renderAll(config(), '/opt/bun/bin/bun')
    expect(read(join(MEMORY_DIR, 'family.md'))).toContain('learned stuff')
    expect(again.find(r => r.path.endsWith('family.md'))!.action).toBe('kept')
    const access = JSON.parse(read(ACCESS_FILE))
    expect(access.allowFrom).toEqual(['+15555550142', '+15555550100', 'alex@example.com'])
    expect(access.groups).toEqual({ g: {} })
  })

  test('brief line reflects whether the brief is on', () => {
    expect(templateVars({ ...config(), brief: { ...config().brief, enabled: false } }, 'bun').BRIEF_LINE).toMatch(/no morning brief/)
  })
})
