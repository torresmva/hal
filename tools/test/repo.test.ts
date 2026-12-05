// Whole-repo checks: shell scripts parse, the plugin patch is well formed, and
// nothing personal has slipped into the files that get published.
import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'child_process'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'

const ROOT = join(import.meta.dir, '..', '..')
const SKIP_DIRS = new Set(['node_modules', '.git', 'model', 'state', 'logs', 'memory', 'contact'])
// Files setup.sh generates or the user owns, at the places it puts them; .gitignore
// keeps them out of the repo. Same-named files elsewhere (like tools/CLAUDE.md) are scanned.
const GENERATED = new Set(['config.json', 'CLAUDE.md', 'admin-prompt.md', '.mcp.json', '.claude/settings.json'])
const skip = (path: string) => GENERATED.has(relative(ROOT, path)) || path.endsWith('bun.lock')

function files(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (!SKIP_DIRS.has(name)) out.push(...files(path))
    } else if (!skip(path)) out.push(path)
  }
  return out
}

describe('privacy', () => {
  const all = files(ROOT).filter(f => !f.endsWith('.onnx'))

  test('no real-looking phone numbers (only 555-01xx fictional ones)', () => {
    const hits: string[] = []
    for (const f of all) {
      if (f.endsWith('repo.test.ts')) continue
      for (const m of readFileSync(f, 'utf8').matchAll(/(?<![\w.;-])\+?1?[\s.(-]*\d{3}[\s.)-]*\d{3}[\s.-]*\d{4}(?![\w])/g)) {
        const digits = m[0].replace(/\D/g, '').slice(-10)
        if (/^555\d{3}01\d\d$/.test(digits) || /^(\d)\1+$/.test(digits)) continue
        // Unix timestamps and file sizes are long digit runs without separators.
        if (/^\d+$/.test(m[0].trim()) && !m[0].trim().startsWith('+')) continue
        hits.push(`${relative(ROOT, f)}: ${m[0].trim()}`)
      }
    }
    expect(hits).toEqual([])
  })

  test('no email addresses except example domains and Anthropic no-reply', () => {
    const ok = /@(example\.(com|org|net)|anthropic\.com)$/i
    const hits: string[] = []
    for (const f of all) {
      for (const m of readFileSync(f, 'utf8').matchAll(/[\w.+-]+@[\w-]+\.[\w.-]*\w/g)) {
        if (!ok.test(m[0]) && !/^[\w.+-]+@(x|y)\.com$/.test(m[0])) hits.push(`${relative(ROOT, f)}: ${m[0]}`)
      }
    }
    expect(hits).toEqual([])
  })

  test('no iMessage chat ids, absolute home paths, or secrets', () => {
    const hits: string[] = []
    for (const f of all) {
      if (f.endsWith('repo.test.ts')) continue
      const text = readFileSync(f, 'utf8')
      for (const re of [/chat\d{6,}/g, /\/Users\/(?!sam\b|x\b)[a-z][\w.-]*/g, /-Users-(?!sam-)[a-z]+-/g, /\b(sk-ant-|ghp_|github_pat_|xox[bp]-)[\w-]{10,}/g, /BEGIN [A-Z ]*PRIVATE KEY/g]) {
        for (const m of text.matchAll(re)) hits.push(`${relative(ROOT, f)}: ${m[0]}`)
      }
    }
    expect(hits).toEqual([])
  })

  test('.gitignore keeps personal and generated files out', () => {
    const ignore = readFileSync(join(ROOT, '.gitignore'), 'utf8').split('\n')
    for (const p of ['/config.json', '/CLAUDE.md', '/admin-prompt.md', '/.mcp.json', '/.claude/', '/memory/', '/state/', '/logs/', '/contact/', 'node_modules/', '/imagegen/model/']) {
      expect(ignore).toContain(p)
    }
  })
})

describe('scripts', () => {
  test('every zsh script parses', () => {
    const scripts = files(ROOT).filter(f => /\.(sh|command)$/.test(f))
    expect(scripts.length).toBeGreaterThan(5)
    for (const s of scripts) {
      const res = spawnSync('/bin/zsh', ['-n', s], { encoding: 'utf8' })
      expect(`${relative(ROOT, s)} ${res.status} ${res.stderr}`).toBe(`${relative(ROOT, s)} 0 `)
    }
  })

  test('the iMessage plugin patch is a single-file unified diff for server.ts', () => {
    const patch = readFileSync(join(ROOT, 'patches', 'imessage-plugin.patch'), 'utf8')
    expect(patch.startsWith('--- a/server.ts\n+++ b/server.ts\n')).toBe(true)
    expect(patch.match(/^\+\+\+ /gm)).toHaveLength(1)
    expect(patch).toContain('HAL_CHAT_GUID')
    // setup.sh tells a current patch from an older one by this function.
    expect(patch).toContain('function savedFile')
    expect(patch).toContain('reaction_to_text')
  })

  test('config-get prints values for the shell scripts', () => {
    const get = (k: string) => spawnSync(process.execPath, [join(import.meta.dir, '..', 'config-get.ts'), k], { encoding: 'utf8', env: process.env })
    expect(get('heartbeat.hours').stdout).toBe('9 13 17 20\n')
    expect(get('admin.name').stdout).toBe('Alex\n')
    expect(get('nope.nothing').status).toBe(1)
  })
})
