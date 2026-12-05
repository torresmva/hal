// Finds every check in this folder. See types.ts for how to add one.
import { readdirSync } from 'fs'
import { join } from 'path'
import type { Check, MonitorContext } from './types.ts'

const NOT_CHECKS = new Set(['index.ts', 'types.ts', 'helpers.ts'])

export async function loadChecks(dir = import.meta.dir): Promise<Check[]> {
  const files = readdirSync(dir).filter(f => f.endsWith('.ts') && !NOT_CHECKS.has(f) && !f.endsWith('.test.ts')).sort()
  const checks: Check[] = []
  for (const f of files) {
    const found = (await import(join(dir, f))).default
    if (!found) throw new Error(`tools/checks/${f} has no default export`)
    checks.push(...(Array.isArray(found) ? found : [found]))
  }
  const names = new Set<string>()
  for (const c of checks) {
    if (names.has(c.name)) throw new Error(`two checks are named ${c.name}`)
    names.add(c.name)
  }
  return checks.sort((a, b) => a.order - b.order)
}

// Runs checks in order, each isolated so one failure can't stop the rest.
export function runChecks(checks: Check[], ctx: MonitorContext): void {
  for (const check of checks) {
    try {
      const result = check.run(ctx)
      if (result instanceof Promise) result.catch(err => ctx.log(`check ${check.name} failed: ${err}`))
    } catch (err) {
      ctx.log(`check ${check.name} failed: ${err}`)
    }
  }
}
