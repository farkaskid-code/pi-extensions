/**
 * prompt-calibration extension — configurable guidelines and Pi docs toggle
 *
 * 1. Injects a `guidelines` section into the system prompt. Defaults to the
 *    pragmatic senior engineer guidelines; override with `guidelines` or
 *    `guidelinesFile` in the config.
 * 2. Toggles the built-in Pi `docs` section. Disabled by default; enable with
 *    `--pi-docs`, `piDocs: true` in the config, or `/pi-docs on`.
 *
 * Config files: `~/.pi/agent/prompt-calibration.json` and trusted
 * `<cwd>/.pi/prompt-calibration.json`. Env overrides:
 * `PI_PROMPT_CALIBRATION_DOCS`, `PI_PROMPT_CALIBRATION_GUIDELINES_FILE`.
 *
 * Module layout: this file is wiring only. Pure logic lives in `src/lib/`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { DEFAULT_CONFIG, type PromptCalibrationConfig } from "./lib/config.ts";
import { loadPromptCalibrationConfig, readGuidelinesFile } from "./lib/config-io.ts";
import { applyDocsToggle, formatDocsStatus, resolveDocsEnabled } from "./lib/docs.ts";
import { DEFAULT_GUIDELINES, resolveGuidelines } from "./lib/guidelines.ts";

export default function (pi: ExtensionAPI) {
  let config: PromptCalibrationConfig = DEFAULT_CONFIG;
  let guidelines = DEFAULT_GUIDELINES;
  let runtimeDocsOverride: boolean | undefined;

  pi.registerFlag("pi-docs", {
    description: "Include Pi documentation in the system prompt",
    type: "boolean",
    default: false,
  });

  pi.registerCommand("pi-docs", {
    description: "Toggle Pi documentation in the system prompt (on|off)",
    handler: async (args, ctx) => {
      const arg = args.trim().toLowerCase();
      if (arg === "on") runtimeDocsOverride = true;
      else if (arg === "off") runtimeDocsOverride = false;
      else if (arg !== "") {
        ctx.ui.notify("prompt-calibration: usage /pi-docs [on|off]", "warning");
        return;
      }

      const enabled = resolveDocsEnabled({
        runtimeOverride: runtimeDocsOverride,
        flag: pi.getFlag("pi-docs") === true,
        config: config.piDocs,
      });
      ctx.ui.notify(formatDocsStatus(enabled), "info");
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    config = await loadPromptCalibrationConfig(ctx.cwd, ctx.isProjectTrusted());
    const fileContent = config.guidelinesFile
      ? await readGuidelinesFile(config.guidelinesFile, ctx.cwd)
      : undefined;
    guidelines = resolveGuidelines({ inline: config.guidelines, fileContent });
  });

  pi.on("before_agent_start", async (event) => {
    const enabled = resolveDocsEnabled({
      runtimeOverride: runtimeDocsOverride,
      flag: pi.getFlag("pi-docs") === true,
      config: config.piDocs,
    });
    applyDocsToggle(event.systemPromptOptions.sections, enabled);
    if (guidelines) event.systemPromptOptions.sections.guidelines = guidelines;
  });
}
