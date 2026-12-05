// Finds every skill in this folder. See types.ts for how to add one.
import { readdirSync } from 'fs'
import { join } from 'path'
import { config, type Config } from '../config.ts'
import type { Skill, SkillContext } from './types.ts'

const NOT_SKILLS = new Set(['index.ts', 'types.ts'])

// Every skill file's skills, including ones config switches off.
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

// The skills this install uses.
export const activeSkills = (skills: Skill[], cfg: Config = config()) => skills.filter(s => !s.enabled || s.enabled(cfg))

export const availableTo = (s: Skill, ctx: SkillContext, cfg: Config = config()) =>
  (s.scope === 'everyone' || (s.scope === 'admin' ? ctx.isAdmin : !ctx.isAdmin)) &&
  (!s.enabled || s.enabled(cfg)) &&
  (!s.available || s.available(ctx, cfg))

export function toolsFor(skills: Skill[], ctx: SkillContext, cfg: Config = config()) {
  return skills.filter(s => availableTo(s, ctx, cfg)).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
}

// Runs a skill by name, refusing ones this chat isn't allowed to use.
export async function callSkill(skills: Skill[], name: string, args: Record<string, unknown>, ctx: SkillContext, cfg: Config = config()): Promise<string> {
  const skill = skills.find(s => s.name === name)
  if (!skill || !availableTo(skill, ctx, cfg)) throw new Error(`${name} isn't available in this conversation`)
  return await skill.run(args, ctx)
}

// The bullet list for Hal's prompt. Skills limited to some chats say so, because
// the prompt is shared by every chat.
export function guideLines(skills: Skill[], adminName: string): string {
  return skills
    .map(s => {
      const where = s.where
        ? `, only ${s.where}`
        : s.scope === 'admin' ? `, only in ${adminName}'s DM` : s.scope === 'others' ? `, outside ${adminName}'s DM` : ''
      return `- \`${s.name}\`${where}: ${s.guide}`
    })
    .join('\n')
}
