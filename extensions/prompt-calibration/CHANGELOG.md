# Changelog

## 0.1.0 - 2026-12-16

Initial release.

- Injects a configurable `guidelines` section into the system prompt (default: the pragmatic senior engineer guidelines).
- Toggles the built-in Pi `docs` section: disabled by default, enabled via `--pi-docs`, `promptCalibration.piDocs` config, or `/pi-docs on`.
- Config files: `~/.pi/agent/prompt-calibration.json` and trusted `<cwd>/.pi/prompt-calibration.json`; env overrides `PI_PROMPT_CALIBRATION_DOCS`, `PI_PROMPT_CALIBRATION_GUIDELINES_FILE`.
