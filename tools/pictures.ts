// Picture tools for every chat. Both only write new files into this chat's own
// images folder, and neither sends anything off this Mac.
import { spawn } from 'child_process'
import { randomBytes } from 'crypto'
import { existsSync, mkdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { HAL_DIR, STATE_DIR } from './config.ts'

const IMAGEGEN = join(HAL_DIR, 'imagegen')
const LOCK = join(STATE_DIR, 'imagegen.lock')
const LOCK_STALE_MS = 5 * 60_000
const WAIT_MS = 4 * 60_000
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function imagesDir(): string {
  const chat = process.env.HAL_CHAT_DIR
  if (!chat) throw new Error('this session has no chat folder')
  const dir = join(chat, 'images')
  mkdirSync(dir, { recursive: true })
  return dir
}

function run(cmd: string, args: string[], cwd: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: 'ignore', timeout: timeoutMs })
    child.on('error', reject)
    child.on('exit', code => (code === 0 ? resolve() : reject(new Error(`${cmd} exited with ${code}`))))
  })
}

// One picture at a time across all chats: each takes about 7 GB of memory.
async function withLock<T>(work: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + WAIT_MS
  for (;;) {
    try {
      mkdirSync(LOCK)
      break
    } catch {
      try {
        if (Date.now() - statSync(LOCK).mtimeMs > LOCK_STALE_MS) rmdirSync(LOCK)
      } catch {}
      if (Date.now() > deadline) throw new Error('another picture is still being made; try again shortly')
      await sleep(2000)
    }
  }
  try {
    return await work()
  } finally {
    rmdirSync(LOCK)
  }
}

export async function generateImage(rawPrompt: unknown): Promise<string> {
  const prompt = String(rawPrompt ?? '').trim().slice(0, 500)
  if (!prompt) throw new Error('prompt is required')
  if (!existsSync(join(IMAGEGEN, 'model', 'unet', 'model.onnx'))) {
    throw new Error('the picture model is not installed on this Mac (run setup.sh and choose to download it); use render_svg instead')
  }
  const out = join(imagesDir(), `made-${randomBytes(4).toString('hex')}.png`)
  await withLock(() => run(process.execPath, ['run', join(IMAGEGEN, 'generate.ts'), out, prompt], IMAGEGEN, 180_000))
  if (!existsSync(out)) throw new Error('no picture was produced')
  return `Made ${out}. Read it to check that it looks right, then send it with reply and files.`
}

// The renderer is a web engine, so allow only self-contained drawings: nothing that
// can load a local file, reach the network, or run code.
export function assertSafeSvg(svg: string): void {
  if (!/<svg[\s>]/i.test(svg)) throw new Error('that is not an SVG')
  const hrefs = svg.matchAll(/\bhref\s*=\s*["']?\s*([^"'\s>]*)/gi)
  for (const [, target] of hrefs) {
    if (!target?.startsWith('#')) throw new Error('links to outside files are not allowed; draw everything inline')
  }
  for (const [, target] of svg.matchAll(/url\(\s*["']?\s*([^"')\s]*)/gi)) {
    if (!target?.startsWith('#')) throw new Error('outside url() references are not allowed')
  }
  if (/<script|<foreignObject|<!ENTITY|<!DOCTYPE|<iframe|<embed|<object|@import|\bon[a-z]+\s*=|javascript:/i.test(svg)) {
    throw new Error('scripts, embedded pages, and imports are not allowed')
  }
}

// qlmanage always pads its output to a 1200px square, with the drawing at top left.
async function cropToDrawing(png: string, svg: string): Promise<void> {
  const root = svg.match(/<svg[^>]*>/i)?.[0] ?? ''
  const number = (name: string) => Number(root.match(new RegExp(`\\b${name}\\s*=\\s*["']\\s*([\\d.]+)(?:px)?\\s*["']`, 'i'))?.[1])
  const box = root.match(/viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i)
  const width = number('width') || Number(box?.[1])
  const height = number('height') || Number(box?.[2])
  if (!width || !height) return
  const scale = 1200 / Math.max(width, height)
  await run(
    '/usr/bin/sips',
    ['-c', String(Math.round(height * scale)), String(Math.round(width * scale)), '--cropOffset', '0', '0', png],
    process.cwd(),
    30_000,
  )
}

export async function renderSvg(rawSvg: unknown): Promise<string> {
  const svg = String(rawSvg ?? '')
  if (svg.length > 500_000) throw new Error('that drawing is too large')
  assertSafeSvg(svg)
  const dir = imagesDir()
  const name = `drawing-${randomBytes(4).toString('hex')}`
  const source = join(dir, `${name}.svg`)
  writeFileSync(source, svg)
  try {
    await run('/usr/bin/qlmanage', ['-t', '-s', '1200', '-o', dir, source], dir, 60_000)
    const rendered = `${source}.png`
    if (!existsSync(rendered)) throw new Error('the drawing could not be rendered')
    const out = join(dir, `${name}.png`)
    renameSync(rendered, out)
    await cropToDrawing(out, svg)
    return `Made ${out}. Read it to check that it looks right, then send it with reply and files.`
  } finally {
    rmSync(source, { force: true })
  }
}

export const PICTURE_TOOLS = [
  {
    name: 'generate_image',
    description:
      'Make a realistic or artistic 512x512 picture from a description, using a private model on this Mac. Takes about 30 seconds, longer if another picture is in progress. Weak at legible text, exact numbers, and hands. Use render_svg for charts and diagrams.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Short visual description in English: subject, setting, style, lighting. 500 characters at most.',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'render_svg',
    description:
      'Turn self-contained SVG code you write into a PNG that displays on any phone. Use it for charts, tables, diagrams, cartoons, and anything with exact text or numbers. Set explicit width and height. Outside links, scripts, and embedded pages are rejected.',
    inputSchema: {
      type: 'object',
      properties: { svg: { type: 'string', description: 'The complete SVG document' } },
      required: ['svg'],
    },
  },
]
