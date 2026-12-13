/**
 * Shared limits and thresholds for the guard extension.
 */

/** Maximum wrapper / `shell -c` unwrapping depth when screening bash commands. */
export const MAX_UNWRAP_DEPTH = 4;

/** Maximum length of a command snippet embedded in block/confirm messages. */
export const SNIPPET_MAX_CHARS = 300;

/** Bash output compaction thresholds (~2.5k tokens or ~140 lines). */
export const OUTPUT_MAX_CHARS = 10_000;
export const OUTPUT_MAX_LINES = 140;
export const OUTPUT_HEAD_LINES = 40;
export const OUTPUT_TAIL_LINES = 60;
export const OUTPUT_MAX_SIGNAL_LINES = 25;
export const OUTPUT_MAX_LINE_CHARS = 400;
export const OUTPUT_CHAR_HEAD = 3_000;
export const OUTPUT_CHAR_TAIL = 4_000;

/** Stuck-loop detection thresholds. */
export const LOOP_FAIL_THRESHOLD = 3;
export const LOOP_READ_THRESHOLD = 3;
/** Re-emit a loop nudge every N additional repeats after the initial threshold (3, 5, 7, ...). */
export const LOOP_REPEAT_EVERY = 2;
/** Sliding window of recent bash outcomes kept for identical-error detection. */
export const LOOP_ERROR_WINDOW = 10;
export const LOOP_FINGERPRINT_CHARS = 180;
export const LOOP_MIN_FINGERPRINT_CHARS = 12;
