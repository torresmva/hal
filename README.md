# Hal 🦝

Hal is a family assistant that lives in iMessage. It runs on a Mac that stays on.
Every approved person or group chat gets its own Claude Code session, with its own
notes and its own history. Hal answers texts, remembers things, sends reminders,
looks things up on the web, and makes pictures. It keeps each chat private from the
others.

## How it works

```
Messages.app  ──►  approvals.ts   new people → texts the admin "approve <code> Name"
   chat.db    ──►  router.ts      one `screen` session per approved chat
                     └─ bin/hal-chat.sh → claude --channels imessage (one chat only)
              ──►  monitor.ts     health alerts, reminders (checkins.md), model fallback,
                                  morning brief
launchd       ──►  watchdog (every minute, restarts Hal), heartbeat (check-in nudges)
```

- **No shell for Hal.** Chat sessions can't run commands. They can only read their
  own folder under `~/hal-chats/` and the shared memory files.
- **Plain code for access.** Approvals, the allowlist, and Gmail send codes are
  handled by scripts. No AI is involved, so no message can talk its way in.
- **Web guard.** Every web, search, and Chrome call goes through
  `tools/web-guard.ts`. It blocks local-network addresses, and it blocks requests
  that would carry a family phone number or email address out.

## Requirements

- A Mac that stays on (macOS 14+; tested on 15), with its own Apple ID for Hal
  signed in to Messages.
- [Claude Code](https://claude.com/claude-code), logged in to an account with
  enough usage for several always-on sessions.
- [Bun](https://bun.sh). If it's missing, setup offers to install it.

## Install

```sh
git clone <this repo> ~/hal      # it must live at ~/hal
cd ~/hal
./setup.sh
```

Setup asks for the admin's name, phone number, and email, and for Hal's Apple ID.
It saves them in `~/hal/config.json`. Then it does the rest:

- installs dependencies and runs the tests
- generates `CLAUDE.md`, the hooks, the MCP config, the contact card, and the
  starting memory files
- installs and patches the official iMessage plugin
- optionally downloads the 2.5 GB picture model
- loads two launchd jobs

At the end it lists a few one-time steps for you: Full Disk Access for Terminal,
Automation permission, and keeping the Mac awake with the lid closed.

## Configuration

All settings live in one file, **`~/hal/config.json`**. See `config.example.json`
for every option with notes. After you edit it:

```sh
./setup.sh --render          # regenerate files from config
screen -S halbot -X quit     # restart Hal; the watchdog brings it back within a minute
```

| Setting | What it does |
|---|---|
| `admin` | Who runs Hal. Only texts from these handles count as admin commands. |
| `bot.appleId` | Hal's own Apple ID. |
| `timezone` | Used for the brief and the heartbeat schedule. |
| `models` | Primary model, plus a fallback for when the primary runs out of credits. |
| `heartbeat.hours` | When each chat gets a "check in if there's something worth saying" nudge. |
| `gmail.chats` | Chats that may use the claude.ai Gmail connector. Every send needs a texted code. |
| `brief` | Optional morning brief: weather, calendar, headlines. Off by default. |
| `network.pushNudge` | A workaround for routers that make incoming texts arrive late. Off by default. |

To find a chat's id (for `gmail` or `brief`), look in `~/hal/logs/router.log`.
Each running chat is listed as `hal-chat-<id with _ for punctuation>`.

## Day to day

- **Someone new texts Hal.** The admin gets a text with a code. Reply
  `approve <code> Their Name` or `deny <code>`. To revoke someone: `remove +15555550100`.
- **Group chats.** Mention "Hal" in a group and the admin gets an approval request.
- **Reminders.** Ask Hal ("remind me Friday at 3 to call the vet"). It writes a
  timed line to that chat's `checkins.md`, and the monitor wakes it on time.
- **Memory.** Shared facts go in `~/hal/memory/`. Anything said in a chat stays in
  that chat. From other chats, Hal can only propose shared changes, and the admin
  approves them by text.
- **Health.** The monitor texts the admin about power loss, a full disk, logouts,
  stuck sessions, and messages that went unanswered. In the admin's DM, ask Hal
  for `system status` or `claude usage`.

## Development

```sh
cd ~/hal/tools && bun test
```

The tests use a fictional config in a temporary folder. They never touch Messages,
Contacts, or a real `~/hal`. One test scans the repo for phone numbers, emails,
chat ids, and home paths, so personal data can't be committed by accident.

`bin/optional/` holds two root-level network tweaks (kernel TCP keepalive, and a
periodic restart of Apple's push service). Use them only if texts to Hal regularly
arrive late.

## Uninstall

```sh
./setup.sh --uninstall   # stops Hal and removes the launchd jobs; leaves your data
```

## Licenses

The picture model (SD-Turbo) is under Stability AI's non-commercial community
license, and setup downloads it only if you agree. The iMessage plugin is
Anthropic's. `patches/imessage-plugin.patch` modifies it locally.
