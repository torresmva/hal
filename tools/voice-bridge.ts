#!/usr/bin/env bun
// voice-bridge.ts — Hal's voice front-end ingress.
//
// A thin text-in / text-out bridge for a local voice device (flashed Echo
// Show 5 running techo5). The device does wake word + STT on-device, POSTs the
// transcript here, and speaks whatever text we return. We relay the transcript
// to a dedicated "voice" Hal session (same ~/hal/CLAUDE.md identity + memory,
// resumed across requests for continuity) and return its reply.
//
// NON-INVASIVE BY DESIGN: this does not touch router.ts / monitor.ts / the
// hal-chat sessions. It is its own process. Started by hand (or a launchd/screen
// unit) only once the admin turns it on. Binds to 127.0.0.1 until the device exists;
// change BIND to the LAN/tailnet addr when ready.
//
// Test locally with no device:
//   bun run voice-bridge.ts &
//   curl -s localhost:8130/ask -H "authorization: Bearer $(cat ~/hal/state/voice-token)" \
//        -H 'content-type: application/json' -d '{"text":"hey hal, what time is it?"}'

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config, HAL_DIR, HOME, TRANSCRIPTS_DIR } from "./config.ts";

const HAL = HAL_DIR;
const STATE = join(HAL, "state", "chats", "voice");
const SID_FILE = join(STATE, "session-id");
const SETTINGS_FILE = join(STATE, "settings.json"); // sandbox, mirrors hal-chat sessions
const TOKEN_FILE = join(HAL, "state", "voice-token");
const MODEL_FILE = join(HAL, "state", "model"); // monitor writes "opus" here on credit exhaustion

const BIND = process.env.VOICE_BIND ?? "127.0.0.1";
const PORT = Number(process.env.VOICE_PORT ?? 8130);
const REQUEST_TIMEOUT_MS = 90_000;

// Spoken-channel framing. Overrides the iMessage-specific "use the reply tool"
// parts of CLAUDE.md: here, stdout IS the channel and gets read aloud by TTS.
const VOICE_PROMPT = `This session is Hal's home voice channel, not iMessage. A person in the house is talking to you out loud through a speaker-display in the kitchen. Their words reach you as text (speech-to-text, so expect transcription slips). Whatever plain text you output is read back aloud to them immediately — there is no reply tool here and no screen to read, so your words ARE the response.

Talk like Hal always does: warm, brief, a real friend. But tune for the ear, not the eye:
- Keep it to a sentence or two. No markdown, no lists, no emoji, no URLs, no code — none of that survives being spoken.
- Say numbers, times and dates the way a person would say them out loud.
- If you're not sure what they said, ask them to repeat rather than guessing.
- One reply per turn. Don't narrate tool use; just answer.
You still have your memory and your tools. Use them, then speak the answer.`;

function token(): string | null {
  try { return readFileSync(TOKEN_FILE, "utf8").trim() || null; } catch { return null; }
}
function model(): string {
  try { const m = readFileSync(MODEL_FILE, "utf8").trim(); if (m) return m; } catch {}
  return config().models.primary;
}
function sessionArgs(): string[] {
  let sid: string | null = null;
  try { sid = readFileSync(SID_FILE, "utf8").trim() || null; } catch {}
  if (!sid) {
    sid = crypto.randomUUID();
    Bun.write(SID_FILE, sid);
  }
  const transcript = join(TRANSCRIPTS_DIR, `${sid}.jsonl`);
  return existsSync(transcript) ? ["--resume", sid] : ["--session-id", sid];
}

// Run `claude -p` headless in ~/hal, resuming the voice transcript. Return reply text.
function askHal(text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = [
      "-p", text,
      "--model", model(),
      ...sessionArgs(),
      "--permission-mode", "dontAsk",
      "--append-system-prompt", VOICE_PROMPT,
      "--output-format", "json",
    ];
    if (existsSync(SETTINGS_FILE)) args.push("--settings", SETTINGS_FILE);
    const child = spawn("claude", args, {
      cwd: HAL,
      stdio: ["ignore", "pipe", "pipe"], // no stdin: silences the 3s stdin warning
      env: { ...process.env, PATH: `${HOME}/.bun/bin:${HOME}/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin`, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
    });
    let out = "", err = "";
    const kill = setTimeout(() => { child.kill("SIGTERM"); reject(new Error("timeout")); }, REQUEST_TIMEOUT_MS);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => { clearTimeout(kill); reject(e); });
    child.on("close", (code) => {
      clearTimeout(kill);
      if (code !== 0) return reject(new Error(`claude exited ${code}: ${err.slice(0, 500)}`));
      try {
        const j = JSON.parse(out);
        resolve((j.result ?? j.text ?? "").toString().trim() || "Sorry, I didn't catch that.");
      } catch {
        resolve(out.trim() || "Sorry, I didn't catch that.");
      }
    });
  });
}

const expected = token();
if (!expected) {
  console.error(`No token at ${TOKEN_FILE}. Create one first:\n  head -c 32 /dev/urandom | xxd -p > ${TOKEN_FILE} && chmod 600 ${TOKEN_FILE}`);
  process.exit(1);
}

Bun.serve({
  hostname: BIND,
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/health") return new Response("ok\n");
    if (req.method !== "POST" || url.pathname !== "/ask") return new Response("not found\n", { status: 404 });

    const auth = req.headers.get("authorization") ?? "";
    if (auth !== `Bearer ${expected}`) return new Response("unauthorized\n", { status: 401 });

    let text = "";
    try { text = ((await req.json()) as any)?.text?.toString().trim() ?? ""; } catch {}
    if (!text) return Response.json({ error: "missing text" }, { status: 400 });

    try {
      const reply = await askHal(text);
      return Response.json({ reply });
    } catch (e: any) {
      console.error(`[voice-bridge] ${new Date().toISOString()} ${e?.message ?? e}`);
      return Response.json({ reply: "Something went wrong on my end, try me again in a sec." }, { status: 200 });
    }
  },
});

console.error(`[voice-bridge] listening on http://${BIND}:${PORT}  (model=${model()})`);
