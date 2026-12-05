import { generateImage, renderSvg } from '../pictures.ts'
import type { Skill } from './types.ts'

export default [
  {
    name: 'generate_image',
    scope: 'everyone',
    description:
      'Make a realistic or artistic 512x512 picture from a description, using a private model on this Mac. Takes about 30 seconds, longer if another picture is in progress. Weak at legible text, exact numbers, and hands. Use render_svg for charts and diagrams.',
    inputSchema: {
      type: 'object',
      properties: { prompt: { type: 'string', description: 'Short visual description in English: subject, setting, style, lighting. 500 characters at most.' } },
      required: ['prompt'],
    },
    guide:
      "make a photo-style or artistic picture when someone asks. It takes about 30 seconds, so send a quick heads-up with `reply` first. It's a small model that runs on this Mac, so it's weak at text, numbers, hands, and likenesses of specific people.",
    run: args => generateImage(args.prompt),
  },
  {
    name: 'render_svg',
    scope: 'everyone',
    description:
      'Turn self-contained SVG code you write into a PNG that displays on any phone. Use it for charts, tables, diagrams, cartoons, and anything with exact text or numbers. Set explicit width and height. Outside links, scripts, and embedded pages are rejected.',
    inputSchema: { type: 'object', properties: { svg: { type: 'string', description: 'The complete SVG document' } }, required: ['svg'] },
    guide:
      'write SVG code and get back a PNG. Use it for charts, tables, diagrams, cartoons, and anything with exact words or numbers, and get the math right before you draw.',
    run: args => renderSvg(args.svg),
  },
] satisfies Skill[]
