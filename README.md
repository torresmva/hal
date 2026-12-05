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
              ──►  monitor.ts     runs every check in tools/checks/ (health alerts,
                                  reminders, model fallback, morning brief)
each chat     ──►  mcp-server.ts  serves every tool in tools/skills/ as "hal-tools"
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
| `models` | Which model each chat runs on, plus a fallback for when one runs out of credits. See "Choosing models". |
| `heartbeat.hours` | When each chat gets a "check in if there's something worth saying" nudge. |
| `gmail.chats` | Chats that may use the claude.ai Gmail connector. Every send needs a texted code. |
| `brief` | Optional morning brief: weather, calendar, headlines. Off by default. |
| `calendar` | Optional: a shared iCloud calendar Hal can read and manage in the chats you list. |
| `google` | Optional: drive times, places ("is it open?"), and weather lookups, plus Google Weather in the brief. |
| `leaveBy` | Optional: automatic "leave by" texts for calendar events with a location, using live traffic. |
| `files` | Optional: a per-chat file store and expense ledger. See "File store and expenses". |
| `browser.chats` | Optional: chats besides your own DM where Hal may drive this Mac's Chrome. See "Browser". |
| `messagesHelper` | Optional, dedicated Macs only: typing dots, read receipts, tapbacks, threaded replies. See "Messages helper". |
| `network.pushNudge` | A workaround for routers that make incoming texts arrive late. Off by default. |

To find a chat's id (for `gmail` or `brief`), look in `~/hal/logs/router.log`.
Each running chat is listed as `hal-chat-<id with _ for punctuation>`.

## Family calendar (optional)

Hal can read and manage a shared iCloud calendar: list what's coming up, add
events, and change or delete them. Edits and deletes wait until a person in that
chat texts "yes", and that check is done in code, so a web page or email can't
talk Hal into changing the calendar.

1. In Calendar on your iPhone or Mac, share the calendar with **Hal's Apple ID**,
   with **View & Edit** access, and accept the invitation on Hal's Mac.
2. Create an **app-specific password** for Hal's Apple ID at
   [account.apple.com](https://account.apple.com) → Sign-In and Security →
   App-Specific Passwords. Signing in sends a code to Hal's trusted devices or phone
   number. Don't reset Hal's password: Messages on the Mac would need it typed in
   on the Mac's own screen.
3. Save the password on Hal's Mac. Chat sessions can't read this folder.
   ```sh
   printf '%s' 'abcd-efgh-ijkl-mnop' > ~/hal/state/icloud-app-password
   chmod 600 ~/hal/state/icloud-app-password
   ```
4. Find the calendar's id:
   ```sh
   cd ~/hal/tools && bun calendar-setup.ts
   ```
5. In `config.json`, set `calendar.enabled` to `true`, set `calendar.collection` to
   that id, and list the chats that may manage it, each with the people whose "yes"
   counts there. Then run `./setup.sh --render` and restart Hal.

Hal reads events from Calendar's database on the Mac, which needs Terminal to have
Full Disk Access (setup asks for that anyway). Hal writes changes straight to
iCloud. Changing or deleting a repeating event affects every occurrence, and Hal
says so when it asks for the yes.

## Google: drive times, places, weather (optional)

With a Google Maps Platform key, Hal can:
- answer "how long to get to…" and "when should I leave…" with live traffic;
- set "remind me when to leave" heads-ups;
- look up businesses: open now, hours, phone, rating;
- check the weather, and use Google Weather in the morning brief.

With the family calendar on as well, `leaveBy` texts a heads-up before every timed
event that has a location.

1. At [console.cloud.google.com](https://console.cloud.google.com), create a project
   and attach billing. Each API has a free monthly allowance; set a budget alert
   anyway.
2. Under **APIs & Services → Library**, enable **Routes API**, **Places API (New)**
   and **Weather API**.
3. Under **APIs & Services → Credentials**, create an API key. Restrict it to those
   three APIs.
4. Save the key on Hal's Mac. Chat sessions can't read this folder.
   ```sh
   printf '%s' 'YOUR-KEY' > ~/hal/state/google-api-key
   chmod 600 ~/hal/state/google-api-key
   ```
5. In `config.json`, fill in `google` (home address and the chats that get the
   tools) and, optionally, `leaveBy`. Then run `./setup.sh --render` and restart Hal.

Every lookup sends the places involved (including home, for drive times) to Google.
Searches stay within about 25 miles of home unless Hal is asked about somewhere else.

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

## Choosing models

Every chat is its own Claude Code session, so how much of your plan Hal uses
depends on which model those sessions run. Setup asks three questions and saves the
answers under `models` in `config.json`:

| Setting | What it's for |
|---|---|
| `models.primary` | The model for every chat, unless one of the next two says otherwise. |
| `models.admin` | Optional. The model for your own DMs with Hal, for example a bigger one for yourself while family chats stay on a lighter one. |
| `models.chats` | Optional. A model for one specific chat, by chat id: `{ "<chat id>": "haiku" }`. This wins over the other two. |
| `models.fallback` | What a chat runs on while its own model is out of usage credits. `""` for none. |

Values are whatever `claude --model` accepts: a short name (`opus`, `sonnet`,
`haiku`) or a full model id such as `claude-fable-5-1`. On a smaller plan, `sonnet` for chats with
`haiku` as the fallback is a reasonable start; on a large one you can afford a
bigger model everywhere.

When chats hit the "out of credits" error, only the chats set to that model switch
to the fallback, and you get a text. The monitor tries the model again every 6
hours and switches them back. After editing `models`, restart Hal; no re-render is
needed, because each session asks for its model when it starts.

## File store and expenses

With `files.enabled`, Hal keeps a file store for each chat you list (or every chat,
if `files.chats` is empty). It's the `files/` folder inside that chat's own
`~/hal-chats/<chat>/`, so a store is exactly as private as the conversation: what
one person files in their DM is invisible to every other chat, and a group chat's
store is shared by that group.

- Hal files documents people send or forward, and email attachments worth keeping,
  into folders he organizes himself (`receipts/2026`, `lease`, and so on).
- He can list, move and rename. Deleting moves things to `files/.trash`, which
  chat sessions can't read; only you can restore or empty it.
- `log_expense` appends to `files/expenses/ledger.csv` and `expense_report` totals
  it by category. The adding up is done in code, not by the model.

Hal still has no shell. These are fixed tools that refuse any path outside the
store, and the only way into a store is from that chat's own folder.

## Web watches

Ask Hal to "keep an eye on" a page (a price, an apartment, a ticket release) and he
sets a watch: the page, exactly what to read off it, up to four check times a day,
and an optional end date. The monitor wakes that chat's session at those times; Hal
reads the page and reports the value, and the code decides whether it changed and
keeps the history, so he only texts when something is different. Watches are per
chat, always on, and need no setup.

## Browser

Hal can drive this Mac's Chrome (Anthropic's Claude in Chrome extension) to use
sites that a plain page fetch can't read. By default only your own phone-number DM
has it. List other chats under `browser.chats` to give it to them too; anyone in
those chats can then ask Hal to browse.

The web guard applies everywhere: no page scripts, uploads or recordings, no
addresses on your network, and nothing from Hal's notes typed into a page. In chats
other than yours it also refuses to open sites this Mac is likely signed in to
(Google mail, accounts and storage, iCloud, Apple ID, the Claude account). That
check sees the addresses Hal is told to open, not where a click leads, so treat it
as a fence and only list chats with people you trust.

## Messages helper

Off by default, and it should stay off unless this Mac does nothing but run Hal.

Four things a person does in Messages have no supported way in for a program:
showing the "typing…" dots, marking a text read, reacting with a tapback, and
answering one specific message as a threaded reply. Messages itself can do them, so
with `messagesHelper.enabled` Hal loads a small library of its own
(`helper/hal-helper.m`) into Messages when it starts. macOS only allows that with
two of its protections switched off:

1. Install Apple's Command Line Tools, to build the helper: `xcode-select --install`
2. Turn off library validation:
   `sudo defaults write /Library/Preferences/com.apple.security.libraryvalidation.plist DisableLibraryValidation -bool true`
3. Turn off System Integrity Protection. This needs someone at the Mac: boot into
   Recovery, open Utilities > Terminal, run `csrutil disable`, and restart.
4. Set `messagesHelper.enabled` to `true` in `config.json`, run `./setup.sh`, and
   restart Hal.

**What you give up.** System Integrity Protection is what stops software on the Mac
from changing system files and running code inside Apple's apps. With it off, a
program that got onto this Mac could do more damage. That's a reasonable trade on a
Mac that only runs Hal and holds nothing else, and a poor one on a Mac you also use
for your own things. Hal works fully without the helper.

**What Hal gains.**
- *Typing dots.* When a text reaches Hal, the dots show for 8 seconds, pause for 3,
  and repeat while he works, then stop the moment he replies. He can't be left
  typing: the helper stops on its own if Hal's session dies, never types for more
  than 10 minutes, and switches off any typing nobody asked for. One-to-one chats
  only: Messages on macOS 15 does not send typing in group chats.
- *Read receipts.* A text shows as read when Hal picks it up, in one-to-one chats,
  if read receipts are on in Messages' settings.
- *Tapbacks.* The `react` tool puts a heart, thumbs up or down, "ha ha", "!!" or
  "?" on a message, in any chat.
- *Threaded replies.* The `reply_to` tool answers one specific message, which
  keeps a busy group chat readable.

The helper has no network access. It only reads small files that Hal's own programs
write into a folder inside Messages' sandbox, and a chat session can only act on
messages in its own conversation. A macOS update can stop it working; Hal then
runs without these four things and says so if he tries to use one.

## Extending Hal

Hal has two plug-in points. Each new feature is one file, and there's nothing to
register.

### Add a tool (skill)

Create `tools/skills/<name>.ts` that default-exports a skill or an array of them:

```ts
import type { Skill } from './types.ts'

export default {
  name: 'flip_coin',
  scope: 'everyone',            // 'everyone' | 'admin' (admin DM only) | 'others' (all but the admin DM)
  description: 'Flip a coin and say heads or tails.',
  inputSchema: { type: 'object', properties: {} },
  guide: 'settle a friendly argument when someone asks you to flip a coin.',
  run: () => (Math.random() < 0.5 ? 'heads' : 'tails'),
} satisfies Skill
```

Then run `./setup.sh --render` and restart Hal. Here's what happens automatically:
- The MCP server lists the tool for the right chats and refuses calls from chats
  outside its scope.
- Setup adds the `guide` line to Hal's prompt, labeled with where the tool works.
  It can use `{{ADMIN_NAME}}`.
- Chat sessions are allowed the whole `hal-tools` server, so no permission edit is needed.
- `test/skills.test.ts` checks that the tool is well formed. Add your own test
  there for its behavior, and add it to the expected list in the first test.

`run` gets the arguments and `{ isAdmin, chatDir, chatGuid }`. Return the text
Hal should see. Throw an error to report a failure. Write files only inside
`chatDir`, and never let arguments reach a shell command line.

### Add a background check

Create `tools/checks/<name>.ts` that default-exports a check or an array of them:

```ts
import type { Check } from './types.ts'

export default {
  name: 'battery-health',
  order: 150,                                  // runs after the built-in checks
  enabled: cfg => true,                        // optional: switch it on/off from config
  run({ now, state, cfg, power, text, alert, log, db }) {
    if (power.percent !== null && power.percent < 15) alert('low-battery', 'battery under 15%.')
  },
} satisfies Check
```

Checks run every 30 seconds, in `order`, each isolated so a crash in one can't
stop the others. Set `intervalMs` to give a check its own timer. `state` is saved
between runs, so a check can keep its own keys there. `alert` texts the admin at
most once per cooldown, which defaults to 6 hours. `text` always sends. Shared
helpers like `run`, `typeInto` and `screenList` are in `checks/helpers.ts`.

### Add a setting

Add it to the `Config` type and its default in `tools/config.ts`, and add
validation to `validateConfig` if needed. Document it in `config.example.json`.
Code reads it with `config()`, and shell scripts read it with
`bun tools/config-get.ts some.key`.

## Development

Before changing the code, read [AGENTS.md](AGENTS.md). It covers the layout, the safety
rules changes must keep, and the privacy test. Work in a separate clone, not in a
running Hal's `~/hal`.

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
Anthropic's. `patches/imessage-plugin.patch` modifies it locally: one conversation
per session, no repeated replies, iPhone photos converted, other files people send
saved to the chat's `downloads/`, and tapbacks on Hal's own messages passed on.
