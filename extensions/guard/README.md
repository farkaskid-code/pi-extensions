# pi-guard

Lightweight bash mistake guard and stuck-loop detection.

## Install

```bash
pi install ./extensions/guard
```

## How it works

- Zero LLM tools and no system-prompt additions. It intercepts `tool_call` and `tool_result` only.
- `tool_call` screens `bash` commands positionally: Tier 1 hard blocks (destructive deletes of critical paths, `mkfs`, `dd` to block devices, shutdown/reboot, fork bombs, `curl`/`wget` piped into a shell) never prompt; Tier 2 (e.g. `sudo`/`doas`, recursive `rm` outside concrete `/tmp` paths, destructive git operations) asks for confirmation. With no UI available it fails closed for Tier 2. `!` user commands (`user_bash`) are never guarded.
- `tool_result` tracks repeated failing bash commands, repeated identical error fingerprints, repeated failed edits to the same file, and repeated identical reads, appending a steering nudge (never a hard block) when a loop is detected.

This is a lightweight obvious-mistake guard, not a security boundary: unusual shell syntax may bypass it. No configuration, environment variables, or slash commands. There is no build step: Pi loads `src/index.ts` directly via jiti.
