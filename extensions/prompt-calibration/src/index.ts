/**
 * prompt-calibration extension — configurable guidelines and Pi docs toggle
 *
 * 1. Injects a `guidelines` section into the system prompt. Defaults to the
 *    concise ship-clean-work guidelines; override with `guidelines`,
 *    `guidelinesFile`, or a variant from `guidelinesDir` (default
 *    `~/.pi/agent/guidelines/`). Cycle variants with `/guidelines`.
 * 2. Toggles the built-in Pi `docs` section. Disabled by default; enable with
 *    `--pi-docs`, `piDocs: true` in the config, or `/pi-docs on`.
 *
 * Config files: `~/.pi/agent/prompt-calibration.json` and trusted
 * `<cwd>/.pi/prompt-calibration.json`. Env overrides:
 * `PI_PROMPT_CALIBRATION_DOCS`, `PI_PROMPT_CALIBRATION_GUIDELINES_FILE`,
 * `PI_PROMPT_CALIBRATION_GUIDELINES_DIR`, `PI_PROMPT_CALIBRATION_ACTIVE_GUIDELINES`.
 *
 * Module layout: this file is wiring only. Pure logic lives in `src/lib/`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { DEFAULT_CONFIG, type PromptCalibrationConfig } from "./lib/config.ts";
import {
  listGuidelineFiles,
  loadPromptCalibrationConfig,
  readGuidelineVariant,
  readGuidelinesFile,
  resolveGuidelinesDir,
} from "./lib/config-io.ts";
import { applyDocsToggle, formatDocsStatus, resolveDocsEnabled } from "./lib/docs.ts";
import {
  DEFAULT_GUIDELINES,
  DEFAULT_VARIANT,
  cycleVariant,
  listVariantNames,
  resolveGuidelines,
} from "./lib/guidelines.ts";

export default function (pi: ExtensionAPI) {
  let config: PromptCalibrationConfig = DEFAULT_CONFIG;
  let guidelines: string | undefined = DEFAULT_GUIDELINES;
  let guidelinesDir = "";
  let variantNames: string[] = [];
  let activeVariant: string | undefined;
  let guidelinesDisabled = false;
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

  async function loadGuidelines(cwd: string): Promise<void> {
    guidelinesDir = resolveGuidelinesDir(config.guidelinesDir, cwd);
    variantNames = listVariantNames(await listGuidelineFiles(guidelinesDir));

    const fileContent = config.guidelinesFile
      ? await readGuidelinesFile(config.guidelinesFile, cwd)
      : undefined;

    if (config.guidelines || fileContent) {
      activeVariant = undefined;
      guidelines = resolveGuidelines({ inline: config.guidelines, fileContent });
      return;
    }

    const preferred =
      config.activeGuidelines && variantNames.includes(config.activeGuidelines)
        ? config.activeGuidelines
        : variantNames.includes(DEFAULT_VARIANT)
          ? DEFAULT_VARIANT
          : variantNames[0];
    activeVariant = preferred;
    const variantContent = preferred
      ? await readGuidelineVariant(guidelinesDir, preferred)
      : undefined;
    guidelines = resolveGuidelines({ variantContent });
  }

  async function selectVariant(
    name: string,
    ctx: { ui: { notify: (msg: string, level?: "error" | "info" | "warning") => void } },
  ): Promise<void> {
    const content = await readGuidelineVariant(guidelinesDir, name);
    if (content === undefined) {
      ctx.ui.notify(
        `prompt-calibration: unknown guidelines variant "${name}". Available: ${variantNames.join(", ") || "(none)"}`,
        "warning",
      );
      return;
    }
    activeVariant = name;
    guidelinesDisabled = false;
    guidelines = resolveGuidelines({ variantContent: content });
    ctx.ui.notify(`prompt-calibration: guidelines variant "${name}"`, "info");
  }

  function formatGuidelinesStatus(): string {
    if (guidelinesDisabled) return "prompt-calibration: guidelines disabled";
    if (activeVariant) {
      return `prompt-calibration: guidelines variant "${activeVariant}" (available: ${variantNames.join(", ") || "(none)"})`;
    }
    if (config.guidelines) return "prompt-calibration: guidelines from inline config";
    if (config.guidelinesFile) return `prompt-calibration: guidelines from ${config.guidelinesFile}`;
    return "prompt-calibration: guidelines default";
  }

  pi.registerCommand("guidelines", {
    description: "Show, cycle, or select guidelines variants (next|prev|<name>|off|reload)",
    handler: async (args, ctx) => {
      const parts = args.trim().split(/\s+/).filter(Boolean);
      const cmd = parts[0] ?? "";

      if (cmd === "" || cmd === "list") {
        ctx.ui.notify(formatGuidelinesStatus(), "info");
        return;
      }
      if (cmd === "next" || cmd === "prev") {
        const next = cycleVariant(variantNames, activeVariant, cmd);
        if (!next) {
          ctx.ui.notify("prompt-calibration: no guidelines variants found", "warning");
          return;
        }
        await selectVariant(next, ctx);
        return;
      }
      if (cmd === "off") {
        guidelinesDisabled = true;
        ctx.ui.notify("prompt-calibration: guidelines disabled", "info");
        return;
      }
      if (cmd === "reload") {
        if (activeVariant) {
          const content = await readGuidelineVariant(guidelinesDir, activeVariant);
          if (content !== undefined) {
            guidelines = resolveGuidelines({ variantContent: content });
            guidelinesDisabled = false;
            ctx.ui.notify(formatGuidelinesStatus(), "info");
            return;
          }
        }
        await loadGuidelines(ctx.cwd);
        guidelinesDisabled = false;
        ctx.ui.notify(formatGuidelinesStatus(), "info");
        return;
      }
      await selectVariant(parts[0], ctx);
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    config = await loadPromptCalibrationConfig(ctx.cwd, ctx.isProjectTrusted());
    guidelinesDisabled = false;
    await loadGuidelines(ctx.cwd);
  });

  pi.on("before_agent_start", async (event) => {
    const enabled = resolveDocsEnabled({
      runtimeOverride: runtimeDocsOverride,
      flag: pi.getFlag("pi-docs") === true,
      config: config.piDocs,
    });
    applyDocsToggle(event.systemPromptOptions.sections, enabled);
    if (guidelines && !guidelinesDisabled) event.systemPromptOptions.sections.guidelines = guidelines;
  });
}
