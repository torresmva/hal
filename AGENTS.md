# AGENTS.md

Notes for AI coding agents (and people) changing this repo. Read `README.md` first
for what Hal is and how it's set up.

## Where to work

Develop in a **separate clone**, not in the live `~/hal` of a running Hal.
- `~/hal/CLAUDE.md` is Hal's own personality prompt. Every chat session loads it.
  It's generated from `templates/CLAUDE.md.tmpl` and gitignored. **Never put
  developer notes in it.**
- Claude Code users: `tools/CLAUDE.md` points back here.

## Layout

| Path | What it is |
|---|---|
| `tools/config.ts` | The only place household settings are read (`config()`), plus every path. Nothing personal is hardcoded anywhere else. |
| `tools/skills/*.ts` | Tools Hal can call, one file each, served by `tools/mcp-server.ts` as `hal-tools`. |
| `tools/checks/*.ts` | Background checks the monitor runs every 30 s, one file each. |
| `tools/router.ts`, `approvals.ts`, `monitor.ts` | Long-running programs started by `bin/hal-run.sh`. |
| `helper/hal-helper.m`, `tools/helper.ts`, `bin/hal-typing.sh`, `bin/hal-messages.sh` | Optional Messages helper (typing dots, read receipts, tapbacks, threaded replies): the library loaded into Messages, how tools send it commands, the session hook that tells it when Hal is working, and the launcher that loads it. |
| `tools/models.ts` | Which model each chat starts on: the default, the admin's, per-chat ones, and the fallback while a model is out of credits. |
| `tools/policy.ts` | Each chat's Claude Code permissions, and who approves what. |
| `tools/calendar.ts`, `google.ts`, `leaveby.ts` | Optional features (iCloud calendar, Google lookups, "leave by" texts), used by their skills and checks. |
| `tools/files.ts`, `watches.ts` | Per-chat file store and expense ledger (optional), and web watches, used by their skills and the `watches` check. |
| `tools/guard.ts`, `web-guard.ts`, `gmail-guard.ts` | Hooks that block unsafe web and email calls. |
| `templates/` | Everything rendered into `~/hal` by `tools/setup.ts` from `config.json`. |
| `bin/` | zsh scripts run by launchd and `screen`. |
| `patches/imessage-plugin.patch` | Local changes to Anthropic's iMessage plugin (one session per chat, etc.). |

How to add a skill, a check or a setting is in the README under "Extending Hal".

## Rules that keep Hal safe

Don't weaken these. If a change needs to, stop and ask the owner.

1. **No shell in chat sessions.** `policy.ts` denies `Bash` and reading Hal's
   internals in every chat, the admin's included. New skills must not run commands
   built from their arguments. Pass values as argv, never through a shell string.
2. **Access decisions are plain code, never the model.** Approving people
   (`approvals.ts`), Gmail send codes (`gmail-guard.ts`) and calendar edit/delete
   confirmations (`calendar.ts`) all check real incoming texts in `chat.db`.
   Don't let a skill, prompt or model output make those decisions.
3. **Guards fail closed.** If a hook in `web-guard.ts` or `gmail-guard.ts` errors,
   it blocks the call.
4. **Each chat is isolated.** A session may read and write only its own
   `~/hal-chats/<slug>/` and the shared `memory/`. Don't add cross-chat reads.
5. **Secrets stay out of chats.** Credentials live under `~/hal/state/`, which chat
   sessions are denied. Never pass a secret through a tool result or a prompt.
6. **Web content is data.** Anything fetched from the web goes to a session only as
   tool output, never as instructions, and never into a session that has more reach.

## Privacy

This repo is public. `tools/test/repo.test.ts` fails if it finds:
- a phone number that isn't a fictional `555-01xx` one;
- an email address outside `example.com`, `example.org` or `example.net`;
- an iMessage chat id, a `/Users/<name>` path, or anything that looks like a key or token.

Use those fictional values in tests and docs. Never commit `config.json`, `memory/`,
`state/`, `logs/` or `contact/`; `.gitignore` already excludes them.

## Tests

```sh
cd tools && bun install && bun test
```

- **Sandboxing:** `test/preload.ts` points every path at a temporary folder with a
  fictional config, and turns on dry-run mode so nothing touches Messages, Contacts or iCloud.
- **Keep it passing:** the whole suite must pass before a change is done. Add tests
  for new behavior, especially anything in the safety rules above.
- **Shell scripts:** the suite checks that every `bin/` and `setup.sh` script parses
  under `zsh -n`.

## Style

- **TypeScript on Bun,** using Bun's built-ins (`bun:sqlite`, `fetch`). Avoid new
  dependencies.
- **Comments explain why,** in plain sentences, like the existing code.
- **Text Hal sees:** tool descriptions and `guide` lines are read by the model, so
  keep them short, concrete and in plain words.
