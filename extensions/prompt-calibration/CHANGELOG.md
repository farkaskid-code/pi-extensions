# Changelog

## 0.4.0 - 2026-12-16

- Replaced guidelines/variant-directory config with model-specific calibration
  profiles (`guidelines` + optional `thinkingLevel`) in
  `~/.pi/agent/calibration-profiles.json`.
- No profile is active by default: no guidelines section is injected and the
  thinking level is left untouched (stock Pi).
- Added `/calibrate` command (`list`, `use`, `next`/`prev`, `off`, `default`,
  `reload`, `schema`). Session selections are session-only; `default` persists
  per model.
- Profiles auto-reload when the file changes; `/calibrate default` writes
  atomically and refuses to overwrite invalid JSON.
- Removed `/guidelines`, `guidelines`/`guidelinesFile`/`guidelinesDir`/
  `activeGuidelines` config fields, and their env overrides. Added
  `profilesFile` / `PI_PROMPT_CALIBRATION_PROFILES_FILE`.
- `/pi-docs` toggle is unchanged.

## 0.3.1 - 2026-12-16

- `/guidelines reload` now reloads config from disk and refreshes the variant
  list, and preserves the disabled state.
- Reset the `/pi-docs` runtime override on `session_start`.
- Expand a leading `~/` in `guidelinesDir` and `guidelinesFile` paths.
- Track the resolved guidelines source so status output no longer reports a
  missing/empty file as active; empty files no longer fall through to variants.
- `/guidelines` subcommands are case-insensitive; variant listing skips
  directories.

## 0.3.0 - 2026-12-16

- Added guidelines variant directory support (`guidelinesDir`, default
  `~/.pi/agent/guidelines/`) and `/guidelines` command to list, cycle
  (`next`/`prev`), select by name, disable (`off`), or reload (`reload`)
  variants during a session.
- Added `activeGuidelines` config and `PI_PROMPT_CALIBRATION_GUIDELINES_DIR` /
  `PI_PROMPT_CALIBRATION_ACTIVE_GUIDELINES` env overrides.

## 0.2.0 - 2026-12-16

- Default guidelines changed to the concise ship-clean-work nudge:
  `Ship clean, tight work: handle edge cases up front and keep responses brief.`
  plus the secrets/commit safety line.

## 0.1.0 - 2026-12-16

Initial release.

- Injects a configurable `guidelines` section into the system prompt (default: the pragmatic senior engineer guidelines).
- Toggles the built-in Pi `docs` section: disabled by default, enabled via `--pi-docs`, `promptCalibration.piDocs` config, or `/pi-docs on`.
- Config files: `~/.pi/agent/prompt-calibration.json` and trusted `<cwd>/.pi/prompt-calibration.json`; env overrides `PI_PROMPT_CALIBRATION_DOCS`, `PI_PROMPT_CALIBRATION_GUIDELINES_FILE`.
