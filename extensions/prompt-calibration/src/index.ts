/**
 * prompt-calibration extension — model-specific calibration profiles and Pi docs toggle
 *
 * 1. Calibration profiles pair guidelines with a thinking level, scoped to a
 *    model (`provider/model-id`). Profiles live in
 *    `~/.pi/agent/calibration-profiles.json` (override with `profilesFile` or
 *    `PI_PROMPT_CALIBRATION_PROFILES_FILE`). With no active profile, the
 *    extension leaves the prompt and thinking level alone (stock Pi).
 * 2. Toggles the built-in Pi `docs` section. Disabled by default; enable with
 *    `--pi-docs`, `piDocs: true` in the config, or `/pi-docs on`.
 *
 * Config files: `~/.pi/agent/prompt-calibration.json` and trusted
 * `<cwd>/.pi/prompt-calibration.json`. Env overrides:
 * `PI_PROMPT_CALIBRATION_DOCS`, `PI_PROMPT_CALIBRATION_PROFILES_FILE`.
 *
 * Module layout: this file is wiring only. Pure logic lives in `src/lib/`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { DEFAULT_CONFIG, type PromptCalibrationConfig } from "./lib/config.ts";
import {
  loadProfilesFile,
  loadPromptCalibrationConfig,
  resolveProfilesFile,
  statProfilesFile,
  updateDefaultInProfilesFile,
} from "./lib/config-io.ts";
import { applyDocsToggle, formatDocsStatus, resolveDocsEnabled } from "./lib/docs.ts";
import {
  cycleProfile,
  emptyProfilesFile,
  getModelProfiles,
  listProfileNames,
  modelKey,
  resolveProfileSelection,
  type CalibrationProfile,
  type ProfilesFile,
} from "./lib/profiles.ts";

type ThinkingLevel = ReturnType<ExtensionAPI["getThinkingLevel"]>;

interface ModelLike {
  provider: string;
  id: string;
}

interface NotifyContext {
  model?: ModelLike;
  cwd: string;
  ui: { notify: (msg: string, level?: "error" | "info" | "warning") => void };
}

export default function (pi: ExtensionAPI) {
  let config: PromptCalibrationConfig = DEFAULT_CONFIG;
  let profilesPath = "";
  let profilesFile: ProfilesFile = emptyProfilesFile();
  let profilesWarnings: string[] = [];
  let profilesMtimeMs: number | undefined;
  let profilesSize: number | undefined;
  let profilesExists = false;
  let lastNotifiedWarnings = "";

  // Session-only selections: undefined = follow default, null = explicitly off.
  const activeByModel = new Map<string, string | null>();
  let activeModelKey: string | undefined;
  let activeProfileName: string | undefined;
  let activeProfile: CalibrationProfile | undefined;
  let thinkingAppliedByProfile = false;
  let baselineThinkingLevel: ThinkingLevel | undefined;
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

  function currentModelKey(ctx: { model?: ModelLike }): string | undefined {
    return ctx.model ? modelKey(ctx.model) : undefined;
  }

  async function loadProfiles(cwd: string): Promise<void> {
    profilesPath = resolveProfilesFile(config.profilesFile, cwd);
    const loaded = await loadProfilesFile(profilesPath);
    profilesFile = loaded.file;
    profilesWarnings = loaded.warnings;
    profilesMtimeMs = loaded.mtimeMs;
    profilesSize = loaded.size;
    profilesExists = loaded.exists;
  }

  async function refreshProfilesIfChanged(cwd: string): Promise<boolean> {
    if (!profilesPath) {
      await loadProfiles(cwd);
      return true;
    }
    const info = await statProfilesFile(profilesPath);
    if (info.error) {
      if (profilesWarnings.some((warning) => warning.includes(info.error!))) return false;
      await loadProfiles(cwd);
      return true;
    }
    if (
      info.exists !== profilesExists ||
      info.mtimeMs !== profilesMtimeMs ||
      info.size !== profilesSize
    ) {
      await loadProfiles(cwd);
      return true;
    }
    return false;
  }

  function notifyWarnings(ctx: NotifyContext): void {
    const signature = profilesWarnings.join("; ");
    if (signature === lastNotifiedWarnings) return;
    lastNotifiedWarnings = signature;
    if (signature) ctx.ui.notify(`prompt-calibration: ${signature}`, "warning");
  }

  function applyThinking(profile: CalibrationProfile | undefined): void {
    if (profile?.thinkingLevel) {
      if (!thinkingAppliedByProfile) {
        baselineThinkingLevel = pi.getThinkingLevel();
      }
      pi.setThinkingLevel(profile.thinkingLevel);
      thinkingAppliedByProfile = true;
      return;
    }
    if (thinkingAppliedByProfile) {
      if (baselineThinkingLevel) pi.setThinkingLevel(baselineThinkingLevel);
      thinkingAppliedByProfile = false;
      baselineThinkingLevel = undefined;
    }
  }

  function syncForCurrentModel(
    ctx: { model?: ModelLike },
    opts: { modelChanged?: boolean } = {},
  ): void {
    const key = currentModelKey(ctx);
    if (!key) {
      activeModelKey = undefined;
      activeProfileName = undefined;
      activeProfile = undefined;
      if (opts.modelChanged) {
        thinkingAppliedByProfile = false;
        baselineThinkingLevel = undefined;
      }
      return;
    }

    if (opts.modelChanged || key !== activeModelKey) {
      // Pi has already applied the new model's own thinking level; treat it as baseline.
      thinkingAppliedByProfile = false;
      baselineThinkingLevel = undefined;
      activeModelKey = key;
    }

    const selection = resolveProfileSelection({
      modelProfiles: getModelProfiles(profilesFile, key),
      sessionSelection: activeByModel.get(key),
    });
    activeProfileName = selection.name;
    activeProfile = selection.profile;
    applyThinking(selection.profile);
  }

  function formatStatus(ctx: { model?: ModelLike }): string {
    const key = currentModelKey(ctx);
    if (!key) return "prompt-calibration: no active model";
    const modelProfiles = getModelProfiles(profilesFile, key);
    const names = listProfileNames(modelProfiles);
    const active = activeProfileName
      ? `${activeProfileName}${activeProfile?.thinkingLevel ? ` (thinking ${activeProfile.thinkingLevel})` : ""}`
      : "none (stock pi)";
    const effectiveThinking = pi.getThinkingLevel();
    const lines = [
      `prompt-calibration: model ${key}`,
      `  active: ${active}`,
      `  default: ${modelProfiles?.default ?? "none"}`,
      `  thinking: ${effectiveThinking}`,
      `  available: ${names.join(", ") || "(none)"}`,
      `  profiles: ${profilesPath}`,
    ];
    if (activeProfile?.thinkingLevel && activeProfile.thinkingLevel !== effectiveThinking) {
      lines.push(
        `  warning: profile thinking level "${activeProfile.thinkingLevel}" clamped to "${effectiveThinking}" by model`,
      );
    }
    if (profilesWarnings.length > 0) lines.push(`  warnings: ${profilesWarnings.join("; ")}`);
    return lines.join("\n");
  }

  function formatSchema(): string {
    return [
      `prompt-calibration: profiles file ${profilesPath}`,
      'Schema: {"version":1,"models":{"<provider>/<model-id>":{"default":"<profile>","profiles":{"<name>":{"guidelines":"...","thinkingLevel":"off|minimal|low|medium|high|xhigh|max"}}}}}',
      "A profile needs guidelines, thinkingLevel, or both. Edit the file, then run /calibrate reload (or wait for the next turn).",
    ].join("\n");
  }

  function selectProfile(name: string, ctx: NotifyContext): void {
    const key = currentModelKey(ctx);
    if (!key) {
      ctx.ui.notify("prompt-calibration: no active model", "warning");
      return;
    }
    const modelProfiles = getModelProfiles(profilesFile, key);
    if (!modelProfiles || !Object.prototype.hasOwnProperty.call(modelProfiles.profiles, name)) {
      const names = listProfileNames(modelProfiles);
      ctx.ui.notify(
        `prompt-calibration: unknown profile "${name}" for ${key}. Available: ${names.join(", ") || "(none)"}`,
        "warning",
      );
      return;
    }
    activeByModel.set(key, name);
    syncForCurrentModel(ctx);
    ctx.ui.notify(formatStatus(ctx), "info");
  }

  async function setDefaultProfile(name: string | undefined, ctx: NotifyContext): Promise<void> {
    const key = currentModelKey(ctx);
    if (!key) {
      ctx.ui.notify("prompt-calibration: no active model", "warning");
      return;
    }
    if (name !== undefined) {
      const modelProfiles = getModelProfiles(profilesFile, key);
      if (!modelProfiles || !Object.prototype.hasOwnProperty.call(modelProfiles.profiles, name)) {
        const names = listProfileNames(modelProfiles);
        ctx.ui.notify(
          `prompt-calibration: unknown profile "${name}" for ${key}. Available: ${names.join(", ") || "(none)"}`,
          "warning",
        );
        return;
      }
    }

    const result = await updateDefaultInProfilesFile(profilesPath, key, name);
    if (!result.ok) {
      ctx.ui.notify(`prompt-calibration: ${result.error}`, "warning");
      return;
    }
    await loadProfiles(ctx.cwd);
    if (name !== undefined) activeByModel.set(key, name);
    syncForCurrentModel(ctx);
    ctx.ui.notify(formatStatus(ctx), "info");
  }

  pi.registerCommand("calibrate", {
    description:
      "Show, switch, or set default calibration profiles (list|use|next|prev|off|default|reload|schema)",
    handler: async (args, ctx) => {
      await refreshProfilesIfChanged(ctx.cwd);
      syncForCurrentModel(ctx);

      const parts = args.trim().split(/\s+/).filter(Boolean);
      const cmd = (parts[0] ?? "").toLowerCase();

      if (cmd === "" || cmd === "list") {
        ctx.ui.notify(formatStatus(ctx), "info");
        return;
      }
      if (cmd === "schema") {
        ctx.ui.notify(formatSchema(), "info");
        return;
      }
      if (cmd === "reload") {
        config = await loadPromptCalibrationConfig(ctx.cwd, ctx.isProjectTrusted());
        await loadProfiles(ctx.cwd);
        syncForCurrentModel(ctx);
        ctx.ui.notify(formatStatus(ctx), "info");
        return;
      }
      if (cmd === "use") {
        const name = parts[1];
        if (!name) {
          ctx.ui.notify("prompt-calibration: usage /calibrate use <name>", "warning");
          return;
        }
        selectProfile(name, ctx);
        return;
      }
      if (cmd === "next" || cmd === "prev") {
        const key = currentModelKey(ctx);
        if (!key) {
          ctx.ui.notify("prompt-calibration: no active model", "warning");
          return;
        }
        const names = listProfileNames(getModelProfiles(profilesFile, key));
        if (names.length === 0) {
          ctx.ui.notify("prompt-calibration: no profiles for this model", "warning");
          return;
        }
        const next = cycleProfile(names, activeProfileName, cmd);
        if (!next) {
          ctx.ui.notify("prompt-calibration: no profiles for this model", "warning");
          return;
        }
        selectProfile(next, ctx);
        return;
      }
      if (cmd === "off") {
        const key = currentModelKey(ctx);
        if (!key) {
          ctx.ui.notify("prompt-calibration: no active model", "warning");
          return;
        }
        activeByModel.set(key, null);
        syncForCurrentModel(ctx);
        ctx.ui.notify(formatStatus(ctx), "info");
        return;
      }
      if (cmd === "default") {
        const arg = parts[1];
        if (!arg) {
          ctx.ui.notify("prompt-calibration: usage /calibrate default <name>|off", "warning");
          return;
        }
        await setDefaultProfile(arg.toLowerCase() === "off" ? undefined : arg, ctx);
        return;
      }
      selectProfile(parts[0], ctx);
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    config = await loadPromptCalibrationConfig(ctx.cwd, ctx.isProjectTrusted());
    runtimeDocsOverride = undefined;
    activeByModel.clear();
    activeModelKey = undefined;
    activeProfileName = undefined;
    activeProfile = undefined;
    thinkingAppliedByProfile = false;
    baselineThinkingLevel = undefined;
    await loadProfiles(ctx.cwd);
    syncForCurrentModel(ctx, { modelChanged: true });
    notifyWarnings(ctx);
  });

  pi.on("model_select", async (_event, ctx) => {
    await refreshProfilesIfChanged(ctx.cwd);
    syncForCurrentModel(ctx, { modelChanged: true });
    notifyWarnings(ctx);
  });

  pi.on("before_agent_start", async (event, ctx) => {
    const changed = await refreshProfilesIfChanged(ctx.cwd);
    const key = currentModelKey(ctx);
    if (changed || key !== activeModelKey) {
      syncForCurrentModel(ctx, { modelChanged: key !== activeModelKey });
    }
    notifyWarnings(ctx);

    const enabled = resolveDocsEnabled({
      runtimeOverride: runtimeDocsOverride,
      flag: pi.getFlag("pi-docs") === true,
      config: config.piDocs,
    });
    applyDocsToggle(event.systemPromptOptions.sections, enabled);
    if (activeProfile?.guidelines) {
      event.systemPromptOptions.sections.guidelines = activeProfile.guidelines;
    }
  });
}
