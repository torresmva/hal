// Finds every skill in this folder. See types.ts for how to add one.
import { readdirSync } from 'fs'
import { join } from 'path'
import type { Skill, SkillContext } from './types.ts'

const NOT_SKILLS = new Set(['index.ts', 'types.ts'])

export async function loadSkills(dir = import.meta.dir): Promise<Skill[]> {
  const files = readdirSync(dir).filter(f => f.endsWith('.ts') && !NOT_SKILLS.has(f) && !f.endsWith('.test.ts')).sort()
  const skills: Skill[] = []
  for (const f of files) {
    const mod = await import(join(dir, f))
    const found = mod.default
    if (!found) throw new Error(`tools/skills/${f} has no default export`)
    skills.push(...(Array.isArray(found) ? found : [found]))
  }
  const seen = new Set<string>()
  for (const s of skills) {
    if (seen.has(s.name)) throw new Error(`two skills are named ${s.name}`)
    seen.add(s.name)
  }
  return skills
}

export const availableTo = (s: Skill, isAdmin: boolean) =>
  s.scope === 'everyone' || (s.scope === 'admin' ? isAdmin : !isAdmin)

export function toolsFor(skills: Skill[], isAdmin: boolean) {
  return skills.filter(s => availableTo(s, isAdmin)).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
}

// Runs a skill by name, refusing ones this chat isn't allowed to use.
export async function callSkill(skills: Skill[], name: string, args: Record<string, unknown>, ctx: SkillContext): Promise<string> {
  const skill = skills.find(s => s.name === name)
  if (!skill || !availableTo(skill, ctx.isAdmin)) throw new Error(`${name} isn't available in this conversation`)
  return await skill.run(args, ctx)
}

// The bullet list for Hal's prompt. Admin-only skills say so, because the prompt
// is shared by every chat.
export function guideLines(skills: Skill[], adminName: string): string {
  return skills
    .map(s => {
      const where = s.scope === 'admin' ? `, only in ${adminName}'s DM` : s.scope === 'others' ? `, outside ${adminName}'s DM` : ''
      return `- \`${s.name}\`${where}: ${s.guide}`
    })
    .join('\n')
}
