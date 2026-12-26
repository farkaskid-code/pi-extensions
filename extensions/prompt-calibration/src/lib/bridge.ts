/**
 * Cross-extension bridge used by ui-changes to intercept Shift+Tab and cycle
 * calibration profiles synchronously.
 *
 * `pi.events` is async fire-and-forget, so it cannot answer "did you handle
 * this key?" in time. A `globalThis` symbol (the same pattern as lsp-diag's
 * process pool) gives both extensions a shared synchronous hook.
 */

export const CALIBRATION_BRIDGE_KEY = Symbol.for("pi-prompt-calibration.bridge.v1");

export interface CalibrationBridgeContext {
  model?: { provider: string; id: string };
  ui: {
    setStatus?: (key: string, text: string | undefined) => void;
  };
}

export interface CalibrationBridge {
  cycle: (ctx: CalibrationBridgeContext, direction: "next" | "prev") => boolean;
}
