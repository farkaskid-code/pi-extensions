/**
 * Shared limits and thresholds for the guard extension.
 */

/** Maximum wrapper / `shell -c` unwrapping depth when screening bash commands. */
export const MAX_UNWRAP_DEPTH = 4;

/** Maximum length of a command snippet embedded in block/confirm messages. */
export const SNIPPET_MAX_CHARS = 300;

/** Stuck-loop detection thresholds. */
export const LOOP_FAIL_THRESHOLD = 3;
export const LOOP_READ_THRESHOLD = 3;
/** Re-emit a loop nudge every N additional repeats after the initial threshold (3, 5, 7, ...). */
export const LOOP_REPEAT_EVERY = 2;
/** Sliding window of recent bash outcomes kept for identical-error detection. */
export const LOOP_ERROR_WINDOW = 10;
export const LOOP_FINGERPRINT_CHARS = 180;
export const LOOP_MIN_FINGERPRINT_CHARS = 12;
/** Cap per-tracker key maps so long runs do not grow unbounded. */
export const LOOP_MAX_TRACKED_KEYS = 200;
