#!/usr/bin/env bun
// Makes one picture locally with SD-Turbo. Nothing leaves this Mac.
// Usage: generate.ts <output.png> <prompt>
import * as ort from 'onnxruntime-node'
import { deflateSync } from 'zlib'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'

const [out, prompt] = process.argv.slice(2)
if (!out || !prompt) throw new Error('usage: generate.ts <output.png> <prompt>')

const MODEL = join(import.meta.dir, 'model')
const SIZE = 512
const LATENT = SIZE / 8
const VAE_SCALE = 0.18215
const SIGMA = 14.6146 // sd-turbo's single-step noise level at timestep 999
const options: ort.InferenceSession.SessionOptions = {
  executionProviders: ['cpu'],
  // Leave a core free so iMessage and the chat sessions stay responsive.
  intraOpNumThreads: 3,
  freeDimensionOverrides: { batch_size: 1, num_channels: 4, height: LATENT, width: LATENT, sequence_length: 77 },
}

// CLIP tokenizer
function byteMap(): Map<number, string> {
  const bytes: number[] = []
  for (let i = 33; i <= 126; i++) bytes.push(i)
  for (let i = 161; i <= 172; i++) bytes.push(i)
  for (let i = 174; i <= 255; i++) bytes.push(i)
  const chars = [...bytes]
  let n = 0
  for (let b = 0; b < 256; b++) {
    if (!bytes.includes(b)) {
      bytes.push(b)
      chars.push(256 + n++)
    }
  }
  return new Map(bytes.map((b, i) => [b, String.fromCharCode(chars[i]!)]))
}

function tokenize(text: string): Int32Array {
  const vocab: Record<string, number> = JSON.parse(readFileSync(join(MODEL, 'tokenizer/vocab.json'), 'utf8'))
  const ranks = new Map<string, number>()
  readFileSync(join(MODEL, 'tokenizer/merges.txt'), 'utf8')
    .split('\n')
    .slice(1)
    .filter(Boolean)
    .forEach((line, i) => ranks.set(line, i))
  const bytes = byteMap()
  const START = vocab['<|startoftext|>']!
  const END = vocab['<|endoftext|>']!
  const ids = [START]
  const words = text.toLowerCase().trim().match(/'s|'t|'re|'ve|'m|'ll|'d|[\p{L}]+|[\p{N}]|[^\s\p{L}\p{N}]+/gu) ?? []
  for (const word of words) {
    let parts = [...Buffer.from(word, 'utf8')].map(b => bytes.get(b)!)
    parts[parts.length - 1] += '</w>'
    while (parts.length > 1) {
      let best = -1
      let bestRank = Infinity
      for (let i = 0; i < parts.length - 1; i++) {
        const rank = ranks.get(`${parts[i]} ${parts[i + 1]}`)
        if (rank !== undefined && rank < bestRank) {
          bestRank = rank
          best = i
        }
      }
      if (best < 0) break
      parts = [...parts.slice(0, best), parts[best]! + parts[best + 1]!, ...parts.slice(best + 2)]
    }
    for (const part of parts) {
      const id = vocab[part]
      if (id !== undefined) ids.push(id)
    }
  }
  const clipped = ids.slice(0, 76)
  clipped.push(END)
  while (clipped.length < 77) clipped.push(END)
  return Int32Array.from(clipped)
}

function gaussian(): number {
  const u = 1 - Math.random()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random())
}

function png(rgb: Uint8Array, size: number): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (b: Buffer) => {
    let c = 0xffffffff
    for (const v of b) c = table[(c ^ v) & 255]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc(body))
    return Buffer.concat([len, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8
  header[9] = 2
  const raw = Buffer.alloc((size * 3 + 1) * size)
  for (let y = 0; y < size; y++) {
    Buffer.from(rgb.buffer, rgb.byteOffset + y * size * 3, size * 3).copy(raw, y * (size * 3 + 1) + 1)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const started = Date.now()
const encoder = await ort.InferenceSession.create(join(MODEL, 'text_encoder/model.onnx'), options)
const encoded = await encoder.run({ input_ids: new ort.Tensor('int32', tokenize(prompt), [1, 77]) })
const hidden = encoded.last_hidden_state as ort.Tensor
await encoder.release()

const count = LATENT * LATENT * 4
const noise = new Float32Array(count)
const scaled = new Float32Array(count)
const inputScale = 1 / Math.sqrt(SIGMA * SIGMA + 1)
for (let i = 0; i < count; i++) {
  noise[i] = gaussian() * SIGMA
  scaled[i] = noise[i]! * inputScale
}
const unet = await ort.InferenceSession.create(join(MODEL, 'unet/model.onnx'), options)
const predicted = await unet.run({
  sample: new ort.Tensor('float32', scaled, [1, 4, LATENT, LATENT]),
  timestep: new ort.Tensor('int64', BigInt64Array.from([999n]), [1]),
  encoder_hidden_states: hidden,
})
const residual = predicted.out_sample.data as Float32Array
await unet.release()

const latents = new Float32Array(count)
for (let i = 0; i < count; i++) latents[i] = (noise[i]! - SIGMA * residual[i]!) / VAE_SCALE

const vae = await ort.InferenceSession.create(join(MODEL, 'vae_decoder/model.onnx'), options)
const decoded = await vae.run({ latent_sample: new ort.Tensor('float32', latents, [1, 4, LATENT, LATENT]) })
const pixels = decoded.sample.data as Float32Array
await vae.release()

const rgb = new Uint8Array(SIZE * SIZE * 3)
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    for (let c = 0; c < 3; c++) {
      const v = pixels[c * SIZE * SIZE + y * SIZE + x]!
      rgb[(y * SIZE + x) * 3 + c] = Math.max(0, Math.min(255, Math.round((v / 2 + 0.5) * 255)))
    }
  }
}
writeFileSync(out, png(rgb, SIZE))
console.log(`done in ${Math.round((Date.now() - started) / 1000)}s`)
process.exit(0)
