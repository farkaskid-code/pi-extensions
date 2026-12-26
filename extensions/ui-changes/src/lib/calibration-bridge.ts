/**
 * Read-side of the prompt-calibration bridge. The symbol matches
 * `extensions/prompt-calibration/src/lib/bridge.ts`; both extensions share it
 * through `globalThis` so Shift+Tab can cycle profiles synchronously.
 */

export const CALIBRATION_BRIDGE_KEY = Symbol.for("pi-prompt-calibration.bridge.v1");

export interface CalibrationBridge {
  cycle: (ctx: unknown, direction: "next" | "prev") => boolean;
}

export function getCalibrationBridge(): CalibrationBridge | undefined {
  const candidate = (globalThis as Record<symbol, unknown>)[CALIBRATION_BRIDGE_KEY];
  if (!candidate || typeof candidate !== "object") return undefined;
  const bridge = candidate as Partial<CalibrationBridge>;
  return typeof bridge.cycle === "function" ? (bridge as CalibrationBridge) : undefined;
}
