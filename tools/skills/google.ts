// Google lookups (config.google): drive times, "remind me when to leave", places, weather.
import { findPlace, googleAllowed, remindToLeave, travelTime, weather } from '../google.ts'
import type { Config } from '../config.ts'
import type { Skill, SkillContext } from './types.ts'

const common = {
  scope: 'everyone' as const,
  enabled: (cfg: Config) => cfg.google.enabled,
  available: (ctx: SkillContext) => googleAllowed(ctx.chatGuid),
  where: 'in the chats set up for Google lookups',
}

export default [
  {
    ...common,
    name: 'travel_time',
    description: 'Drive time with live traffic, from home unless origin is given. Give arrive_by to learn when to leave, or depart_at for a future departure. Times are household time.',
    inputSchema: {
      type: 'object',
      properties: {
        destination: { type: 'string', description: 'Address or place name, as specific as possible (add the city)' },
        origin: { type: 'string', description: 'Optional starting address (default: home)' },
        arrive_by: { type: 'string', description: 'Optional, YYYY-MM-DD HH:MM' },
        depart_at: { type: 'string', description: 'Optional, YYYY-MM-DD HH:MM' },
      },
      required: ['destination'],
    },
    guide: 'drive times with live traffic, from home unless they say otherwise ("how long to…", "when should I leave…"). Never share the home address itself.',
    run: args => travelTime(args),
  },
  {
    ...common,
    name: 'remind_to_leave',
    description: "Text this chat shortly before it's time to leave for somewhere, using live traffic from home.",
    inputSchema: {
      type: 'object',
      properties: {
        destination: { type: 'string', description: 'Address or place name, with the city' },
        arrive_by: { type: 'string', description: 'When they need to be there, YYYY-MM-DD HH:MM' },
        title: { type: 'string', description: 'Short label, like "Dentist"' },
      },
      required: ['destination', 'arrive_by'],
    },
    guide: 'when someone wants a heads-up before leaving for something. If automatic "leave by" texts are on, calendar events with a location already get one, so don\'t set duplicates for those.',
    run: (args, ctx) => remindToLeave(args, ctx.chatGuid!),
  },
  {
    ...common,
    name: 'find_place',
    description: 'Look up businesses and places: address, open now or closed, today\'s hours, phone, rating, website. Searches within about 25 miles of home; for anywhere else, set "near" to that city.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to find, like "pharmacy" or "Smile Dental"' },
        near: { type: 'string', description: 'City or address to search around, like "Austin, TX" (default: home)' },
        open_now: { type: 'boolean', description: 'Only places open right now' },
        max: { type: 'integer', description: 'How many results, 1-5 (default 3)' },
      },
      required: ['query'],
    },
    guide: 'look up a business: open now, today\'s hours, phone, address, rating, near home unless they name a place ("is X open", "what\'s the number for", "find a … near …"). Prefer it over web search for those.',
    run: args => findPlace(args),
  },
  {
    ...common,
    name: 'weather',
    description: 'Weather for home or any place: now plus today (default), the next 12 hours, tomorrow, or the week.',
    inputSchema: {
      type: 'object',
      properties: {
        place: { type: 'string', description: 'Optional city or address (default: home)' },
        when: { type: 'string', enum: ['now', 'hourly', 'tomorrow', 'week'] },
      },
    },
    guide: 'weather now, the next 12 hours, tomorrow, or the week, near home unless they name a place ("will it rain"). Prefer it over web search for weather.',
    run: args => weather(args),
  },
] satisfies Skill[]
