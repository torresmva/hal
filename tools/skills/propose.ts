import { randomBytes } from 'crypto'
import { join } from 'path'
import { config, STATE_DIR } from '../config.ts'
import { writeJsonAtomic } from '../lib.ts'
import type { Skill } from './types.ts'

// Drops a proposal file; approvals.ts texts the admin and applies it only on their "approve".
export default {
  name: 'propose_update',
  scope: 'others',
  get description() {
    return `Ask ${config().admin.name} to approve adding a line to Hal's identity file or the family's shared notes. ${config().admin.name} sees the exact text, so never include anything private from this conversation.`
  },
  inputSchema: {
    type: 'object',
    properties: {
      file: { type: 'string', enum: ['identity', 'shared'] },
      text: { type: 'string', description: 'The line to add, 500 characters at most' },
    },
    required: ['file', 'text'],
  },
  guide: 'ask {{ADMIN_NAME}} to approve a line for your identity file or the shared family notes. They see the exact text, so never include anything private.',
  run: args => {
    const file = String(args.file ?? '')
    if (file !== 'identity' && file !== 'shared') throw new Error('file must be identity or shared')
    const text = String(args.text ?? '').trim().slice(0, 500)
    if (!text) throw new Error('text is required')
    const code = randomBytes(3).toString('hex')
    writeJsonAtomic(join(STATE_DIR, 'proposals', `${code}.json`), { code, file, text })
    return `sent to ${config().admin.name} for approval`
  },
} satisfies Skill
