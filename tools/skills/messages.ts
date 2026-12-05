// Tapbacks and threaded replies, through the helper Hal loads into Messages
// (config.messagesHelper; see helper.ts and README: Messages helper).
import type { Config } from '../config.ts'
import { react, replyTo, TAPBACKS } from '../helper.ts'
import type { Skill } from './types.ts'

const enabled = (cfg: Config) => cfg.messagesHelper.enabled

export default [
  {
    name: 'react',
    scope: 'everyone',
    enabled,
    description: 'Put a tapback on a message in this chat: love (heart), like (thumbs up), dislike (thumbs down), laugh (ha ha), emphasize (!!), or question (?). Everyone in the chat sees it.',
    inputSchema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: "The message_id from that message's tag" },
        reaction: { type: 'string', enum: [...TAPBACKS] },
        remove: { type: 'boolean', description: 'Set true to take back a reaction you put there' },
      },
      required: ['message_id', 'reaction'],
    },
    guide:
      "react to a message the way a person taps one: a heart for good news or a great photo, a laugh for a joke that landed, a thumbs up for \"got it\". In a group, a tapback alone is often the right answer when words would only say \"nice\". In a one-to-one chat, lean toward words: when someone tells you something, even a small update, give a short reply as well, because a lone tapback there can feel like being brushed off. Save the tapback-only answer for a pure sign-off like \"ok\", \"thanks\", or \"night\". Use tapbacks like a person does: now and then, and never on every message.",
    run: (args, ctx) => react(ctx.chatGuid, args),
  },
  {
    name: 'reply_to',
    scope: 'everyone',
    enabled,
    description: 'Send text as a threaded reply to one specific message in this chat, so it shows attached to that message.',
    inputSchema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: "The message_id from that message's tag" },
        text: { type: 'string', description: 'What to say, plain text' },
      },
      required: ['message_id', 'text'],
    },
    guide:
      "answer one particular message when it wouldn't be obvious which one you mean: a busy group where the talk has moved on, or an earlier question you're coming back to. It takes the place of `reply` for that answer, so never send the same thing both ways. For the ordinary back-and-forth, keep using `reply`.",
    run: (args, ctx) => replyTo(ctx.chatGuid, args),
  },
] satisfies Skill[]
