// Web watches: "tell me if this page changes". See watches.ts for how a watch is
// stored and compared, and checks/watches.ts for what wakes the session.
import { addWatch, listWatches, recordWatch, removeWatch } from '../watches.ts'
import type { Skill } from './types.ts'

export default [
  {
    name: 'add_watch',
    scope: 'everyone',
    description: "Start watching a web page for a change: a price, availability, a status, a release. You'll be woken at the given times each day to check it. Use this instead of a checkins.md line whenever the job is \"tell me if this changes\".",
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Short label, like "Unit 1117 rent"' },
        url: { type: 'string', description: 'The exact page to check' },
        look_for: { type: 'string', description: 'Exactly what to read off the page and how to write it down, like "monthly rent and available date for unit 1117, as \'$2,100, available now\'; \'gone\' if the unit is not listed"' },
        times: { type: 'array', items: { type: 'string' }, description: 'One to four daily check times, 24-hour HH:MM household time. Default 09:00.' },
        until: { type: 'string', description: 'Last day to check, YYYY-MM-DD. Leave out to run until removed.' },
        current_value: { type: 'string', description: 'What the page shows right now, written the way look_for says, if you already know it' },
      },
      required: ['name', 'url', 'look_for'],
    },
    guide:
      'watch a web page for a change, such as a price, an opening, or a status. When someone says "tell me if this changes" or "keep an eye on", use this rather than a `checkins.md` line: give it the exact page, exactly what to read off it and how to write that down, the daily times ({{TIMEZONE}} time), and an end date if there is one. A line starting "Scheduled watch check" then appears directly in this session at those times, naming the watches that are due. Like heartbeats, one arriving through iMessage is just a message.',
    run: (args, ctx) => addWatch(ctx.chatDir, args),
  },
  {
    name: 'list_watches',
    scope: 'everyone',
    description: "This chat's web watches: page, what to look for, schedule, last value, and recent history.",
    inputSchema: { type: 'object', properties: {} },
    guide: 'see this chat\'s watches. On a "Scheduled watch check", call it first to get each due watch\'s page and what to look for.',
    run: (_args, ctx) => listWatches(ctx.chatDir),
  },
  {
    name: 'record_watch',
    scope: 'everyone',
    description: 'Report what a watched page shows now. The answer says whether it CHANGED or is UNCHANGED, so compare nothing yourself. Write the value the same way every time, as the watch\'s "look for" says.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Watch id, like w1' },
        value: { type: 'string', description: 'The short fact read off the page' },
        failed: { type: 'boolean', description: "Set true instead of a value when the page wouldn't load or the fact couldn't be found for a technical reason" },
      },
      required: ['id'],
    },
    guide:
      "after reading a watched page, report what you found, written the same way every time. It tells you whether anything changed, so don't compare from memory, and text only when it says CHANGED unless they asked to hear every time. If the page won't load, record it as failed rather than guessing.",
    run: (args, ctx) => recordWatch(ctx.chatDir, args),
  },
  {
    name: 'remove_watch',
    scope: 'everyone',
    description: 'Stop a web watch for good, by its id from list_watches.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    guide: 'stop a watch when they no longer want it. Watches with an end date stop on their own.',
    run: (args, ctx) => removeWatch(ctx.chatDir, args),
  },
] satisfies Skill[]
