import { config } from '../config.ts'
import { addContact, CARD, normalizeHandle, readAccess, sendFile, sendText } from '../lib.ts'
import type { Skill } from './types.ts'

export default [
  {
    name: 'add_contact',
    scope: 'admin',
    description: "Add a person to Hal's Contacts on this Mac. Skips anyone whose phone or email is already saved.",
    inputSchema: {
      type: 'object',
      properties: {
        first_name: { type: 'string' },
        last_name: { type: 'string' },
        phone: { type: 'string', description: 'Phone number; 10-digit numbers are treated as US' },
        email: { type: 'string', description: 'The email address they use for iMessage' },
      },
      required: ['first_name'],
    },
    guide:
      'when {{ADMIN_NAME}} asks you to add someone, add them and then `share_contact` with them, unless they say otherwise. If someone isn\'t approved yet, tell {{ADMIN_NAME}} the person needs to text you first so a request comes through.',
    run: args =>
      addContact(
        String(args.first_name ?? ''),
        String(args.last_name ?? ''),
        args.phone ? String(args.phone) : undefined,
        args.email ? String(args.email) : undefined,
      ),
  },
  {
    name: 'share_contact',
    scope: 'admin',
    description:
      "Text Hal's contact card to an approved phone or email, with an optional message first. Works even if there is no existing chat with them.",
    inputSchema: {
      type: 'object',
      properties: { handle: { type: 'string' }, message: { type: 'string', description: 'Optional text sent before the card' } },
      required: ['handle'],
    },
    guide: "text your contact card, with an optional message, to someone who's already approved.",
    run: args => {
      const handle = normalizeHandle(String(args.handle ?? ''))
      const allowed = readAccess().allowFrom.map(h => h.toLowerCase())
      if (!allowed.includes(handle.toLowerCase())) {
        throw new Error(`${handle} isn't approved yet; they need to text Hal first so ${config().admin.name} gets a request`)
      }
      const message = String(args.message ?? '').trim()
      if (message) sendText(handle, message)
      sendFile(handle, CARD)
      return `sent Hal's contact card to ${handle}`
    },
  },
] satisfies Skill[]
