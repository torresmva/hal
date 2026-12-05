# Developer notes

You're working on Hal's source. Read `../AGENTS.md` before changing anything: it
covers the layout, the safety rules you must not weaken, the privacy test, and how
to run the tests (`bun test` in this folder).

This file is for developers. The `CLAUDE.md` at the repo root is Hal's personality
prompt, generated from `templates/CLAUDE.md.tmpl` and loaded by every chat session,
so never put developer notes there.
