# Changelog

## 0.1.0

Initial import into the pi-extensions repo (moved from `~/.pi/agent/extensions/guard.ts`).

- Tier 1 hard blocks: destructive deletes of critical paths, mkfs, dd to block devices, shutdown/reboot, fork bombs, curl|shell.
- Tier 2 interactive confirmation: sudo, recursive rm outside /tmp, git destructive ops, chmod 777, kill -9, etc. Fails closed in headless sessions.
- Positional (not substring) matching across shell separators and wrappers; `!` user commands never guarded.