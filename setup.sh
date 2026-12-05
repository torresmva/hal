#!/bin/zsh
# Sets Hal up on this Mac. Safe to run again after changing config.json or pulling
# updates: it only adds what's missing and regenerates files that come from config.
#
#   ./setup.sh              full setup
#   ./setup.sh --render     only regenerate files from config.json
#   ./setup.sh --uninstall  stop Hal and remove its launchd jobs (keeps your data)
set -u
HAL="$HOME/hal"
here=${0:A:h}
bold=$'\e[1m' dim=$'\e[2m' red=$'\e[31m' green=$'\e[32m' yellow=$'\e[33m' off=$'\e[0m'
step() { print -r -- ""; print -r -- "${bold}==> $*${off}"; }
ok()   { print -r -- "  ${green}✓${off} $*"; }
warn() { print -r -- "  ${yellow}!${off} $*"; }
die()  { print -r -- "  ${red}✗ $*${off}"; exit 1; }
confirm() { read -q "?  $1 [y/N] " && { print; return 0; } || { print; return 1; }; }
export PATH="$HOME/.bun/bin:$HOME/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"

[[ $(uname) == Darwin ]] || die "Hal only runs on macOS (it drives Messages, Contacts, and Calendar)."
[[ "$here" == "$HAL" ]] || die "This folder must live at ~/hal (it's at $here). Move or clone it there and rerun."
cd "$HAL"

agents=(com.hal.watchdog com.hal.heartbeat)

if [[ ${1:-} == --uninstall ]]; then
  step "Stopping Hal"
  for a in $agents; do
    launchctl bootout "gui/$UID/$a" 2>/dev/null
    rm -f "$HOME/Library/LaunchAgents/$a.plist"
  done
  screen -ls | grep -oE '[0-9]+\.(halbot|hal-chat-[^[:space:]]+)' | while read -r s; do screen -S "$s" -X quit; done
  ok "Stopped. Your config, memory, and chat notes are still in ~/hal and ~/hal-chats."
  exit 0
fi

render() {
  step "Generating files from config.json"
  bun tools/setup.ts render || die "Rendering failed; check config.json."
}
if [[ ${1:-} == --render ]]; then render; exit 0; fi

step "Checking tools"
if ! command -v bun >/dev/null; then
  warn "Bun (the JavaScript runtime Hal's tools use) isn't installed."
  confirm "Install it now from bun.sh?" || die "Bun is required."
  curl -fsSL https://bun.sh/install | bash || die "Bun install failed."
  export PATH="$HOME/.bun/bin:$PATH"
fi
ok "bun $(bun --version)"
command -v claude >/dev/null || die "Claude Code isn't installed. Install it (https://claude.com/claude-code), run 'claude' once to log in, then rerun this."
ok "claude $(claude --version 2>/dev/null | head -1)"
claude auth status 2>/dev/null | grep -q '"loggedIn": *true' || warn "Claude Code doesn't look logged in. Run 'claude' and /login before starting Hal."
command -v screen >/dev/null || die "GNU screen is missing (it ships with macOS; is /usr/bin/screen there?)."
command -v jq >/dev/null || warn "jq is missing, so the status line won't record plan usage (macOS 15 includes it)."

step "Installing dependencies"
(cd tools && bun install --frozen-lockfile >/dev/null) || die "bun install failed in tools/."
ok "tools"

step "Running the tests"
(cd tools && bun test 2>&1 | tail -3) || die "Tests failed. Please report this rather than running Hal."

step "Configuration"
[[ -f config.json ]] || bun tools/setup.ts init || die "Setup questions were not completed."
chmod 600 config.json
ok "config.json"
render

step "iMessage plugin"
if [[ ! -d "$HOME/.claude/plugins/marketplaces/claude-plugins-official" ]]; then
  claude plugin marketplace add anthropics/claude-plugins-official || die "Could not add the official plugin marketplace."
fi
plugin_dir=$(ls -d "$HOME"/.claude/plugins/cache/claude-plugins-official/imessage/*(N/) 2>/dev/null | tail -1)
if [[ -z "$plugin_dir" ]]; then
  claude plugin install imessage@claude-plugins-official || die "Could not install the iMessage plugin."
  plugin_dir=$(ls -d "$HOME"/.claude/plugins/cache/claude-plugins-official/imessage/*(N/) | tail -1)
fi
[[ -f "$plugin_dir/server.ts" ]] || die "iMessage plugin not found after install."
ok "installed at ${plugin_dir/$HOME/~}"
# Hal's patch makes each chat session serve exactly one conversation, dedupes
# repeated replies, converts iPhone photos, saves other files people send, passes
# on tapbacks on Hal's own messages, and fixes sending to DMs.
# An earlier version of the patch is replaced: go back to Anthropic's file first.
if grep -q 'Local patch' "$plugin_dir/server.ts" && ! grep -q 'function savedFile' "$plugin_dir/server.ts"; then
  if [[ -f "$plugin_dir/server.ts.orig" ]]; then
    cp "$plugin_dir/server.ts.orig" "$plugin_dir/server.ts"
  else
    die "The iMessage plugin has an older Hal patch and no saved original. Reinstall it (claude plugin uninstall imessage@claude-plugins-official, then rerun this)."
  fi
fi
if grep -q 'function savedFile' "$plugin_dir/server.ts"; then
  ok "already patched"
elif (cd "$plugin_dir" && patch -p1 --dry-run -s < "$HAL/patches/imessage-plugin.patch" >/dev/null); then
  cp "$plugin_dir/server.ts" "$plugin_dir/server.ts.orig"
  (cd "$plugin_dir" && patch -p1 -s < "$HAL/patches/imessage-plugin.patch") && ok "patched (original saved as server.ts.orig)"
else
  die "The patch doesn't fit this plugin version ($plugin_dir:t). Hal is tested with 0.2.0; without the patch every chat would see every other chat, so setup stops here."
fi
(cd "$plugin_dir" && bun install >/dev/null 2>&1)

step "Messages helper (optional)"
if [[ "$(bun tools/config-get.ts messagesHelper.enabled)" != true ]]; then
  ok "off (config.messagesHelper.enabled)"
elif ! command -v clang >/dev/null || ! xcode-select -p >/dev/null 2>&1; then
  warn "messagesHelper is on in config.json but Apple's Command Line Tools aren't installed (xcode-select --install); skipping."
else
  ./helper/build.sh >/dev/null && ok "helper built" || warn "the helper did not build; Hal will run without typing dots, reactions, and threaded replies."
  csrutil status | grep -q disabled || warn "System Integrity Protection is on, so Messages will ignore the helper. See README: Messages helper."
fi

step "Picture model (optional)"
if [[ -f imagegen/model/unet/model.onnx ]]; then
  ok "already downloaded"
elif confirm "Download the 2.5 GB SD-Turbo model so Hal can make pictures? It's under Stability AI's non-commercial community license."; then
  base=https://huggingface.co/schmuell/sd-turbo-ort-web/resolve/main
  for f in text_encoder/model.onnx unet/model.onnx vae_decoder/model.onnx tokenizer/vocab.json tokenizer/merges.txt; do
    mkdir -p "imagegen/model/${f:h}"
    curl -fL --progress-bar -o "imagegen/model/$f.part" "$base/$f" && mv "imagegen/model/$f.part" "imagegen/model/$f" || die "Download of $f failed; rerun setup to retry."
  done
  (cd imagegen && bun install --frozen-lockfile >/dev/null) || die "bun install failed in imagegen/."
  ok "downloaded"
else
  warn "Skipped. generate_image will say it isn't installed; render_svg still works."
fi

step "Starting Hal"
for a in $agents; do
  launchctl bootout "gui/$UID/$a" 2>/dev/null
  launchctl bootstrap "gui/$UID" "$HOME/Library/LaunchAgents/$a.plist" && ok "$a loaded" || warn "$a failed to load"
done

admin=$(bun tools/config-get.ts admin.name)
cat <<EOF

${bold}Almost done. A few things only you can do, once:${off}

  1. Sign this Mac's Messages app in to Hal's own Apple ID, with iMessage on.
  2. System Settings > Privacy & Security:
       Full Disk Access:  turn on Terminal (Hal reads Messages' database).
       Automation:        allow Terminal to control Messages and Contacts
                          (macOS asks the first time; say Allow).
  3. Keep the Mac awake with the lid closed:  sudo pmset -a disablesleep 1
  4. Text Hal from ${admin}'s phone. When someone new texts Hal, ${admin} gets a
     text with a code; reply "approve <code> Their Name" to let them in.

Hal starts within a minute (the watchdog opens Terminal). Logs are in ~/hal/logs.
To change settings: edit ~/hal/config.json, run ./setup.sh --render, then
restart Hal with:  screen -S halbot -X quit   (the watchdog brings it back).
EOF
