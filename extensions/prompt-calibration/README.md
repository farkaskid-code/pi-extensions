# pi-prompt-calibration

Model-specific calibration profiles (guidelines + thinking level) and a toggle for Pi's built-in docs section.

With no active profile, the extension leaves the system prompt and thinking level alone (stock Pi).

## Profiles file

Default path: `~/.pi/agent/calibration-profiles.json` (respects `PI_CODING_AGENT_DIR`). Override with `profilesFile` in `prompt-calibration.json` or `PI_PROMPT_CALIBRATION_PROFILES_FILE`.

```json
{
  "version": 1,
  "models": {
    "anthropic/claude-sonnet-4-5": {
      "default": "minimal",
      "profiles": {
        "minimal": {
          "guidelines": "Ship clean, tight work: handle edge cases up front and keep responses brief.",
          "thinkingLevel": "low"
        },
        "deep": {
          "guidelines": "Think carefully before editing; verify edge cases with tools.",
          "thinkingLevel": "high"
        }
      }
    }
  }
}
```

- Model keys are exact `${provider}/${model-id}`.
- A profile needs `guidelines`, `thinkingLevel`, or both.
- `thinkingLevel`: `off | minimal | low | medium | high | xhigh | max` (Pi clamps to model capability).
- `default` is optional; it is the profile auto-activated when that model is selected.
- Invalid entries are skipped and reported as warnings.

## Commands

- `/calibrate` or `/calibrate menu` — open the combined menu: profiles (in file order), `stock` (no profile), and the model's raw thinking levels. Selecting a raw level turns the profile off and sets that level.
- `/calibrate list` — show model, active/default profile, thinking level, available profiles, file path.
- `/calibrate use <name>` (or `/calibrate <name>`) — activate a profile for this session.
- `/calibrate next|prev` — cycle profiles for the current model.
- Shift+Tab cycles profiles for the current model when `ui-changes` is loaded; models without profiles fall back to Pi's stock thinking-level cycle.
- `/calibrate off` — deactivate for this session (stock Pi; restores the pre-profile thinking level).
- `/calibrate default <name>|off` — persist or clear the model's default profile.
- `/calibrate reload` — reload config and the profiles file, then reconcile the active profile.
- `/calibrate schema` — print the profiles file path and schema.

Session selections are session-only; only `default` persists.

## Agent workflow

Ask the agent to create/update a profile for a model; it edits `~/.pi/agent/calibration-profiles.json` directly. The extension auto-reloads when the file's mtime/size changes (checked on the next turn and on `/calibrate` commands), or run `/calibrate reload`.

## Config and docs toggle

`~/.pi/agent/prompt-calibration.json` and trusted `<cwd>/.pi/prompt-calibration.json`:

```json
{
  "piDocs": false,
  "profilesFile": "~/.pi/agent/calibration-profiles.json"
}
```

Env overrides: `PI_PROMPT_CALIBRATION_DOCS`, `PI_PROMPT_CALIBRATION_PROFILES_FILE`. CLI flag: `--pi-docs`. Command: `/pi-docs on|off`.
