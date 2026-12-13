import { describe, expect, it } from "vitest";
import {
	LoopTracker,
	errorFingerprint,
	normalizeCommand,
	normalizePath,
} from "../extensions/guard/src/lib/loop.ts";

describe("loop normalization helpers", () => {
	it("normalizes whitespace in commands and leading ./ in paths", () => {
		expect(normalizeCommand("  npm   run\t test  ")).toBe("npm run test");
		expect(normalizePath("./src/index.ts")).toBe("src/index.ts");
	});

	it("extracts stable error fingerprints ignoring timestamps, durations, and temp paths", () => {
		const a = "2026-12-13T04:00:01Z FAIL tests/a.test.ts (142ms)\nSee /tmp/pi-guard/a1.log";
		const b = "2026-12-13T04:01:55Z FAIL tests/a.test.ts (89ms)\nSee /tmp/pi-guard/b9.log";
		expect(errorFingerprint(a)).toBe(errorFingerprint(b));
		expect(errorFingerprint("Command exited with code 1")).toBeNull();
		expect(errorFingerprint("")).toBeNull();
	});
});

describe("LoopTracker", () => {
	it("triggers on repeated failing bash commands even with intervening edits, and resets on success", () => {
		const tracker = new LoopTracker();
		const runFail = () =>
			tracker.record({
				toolName: "bash",
				input: { command: "npm run check" },
				text: "src/a.ts(1,1): error TS2304: Cannot find name 'foo'",
				isError: true,
			});

		expect(runFail()).toBeNull();
		// Intervening successful edit should NOT hide the edit -> failing check loop.
		expect(
			tracker.record({
				toolName: "edit",
				input: { path: "src/a.ts" },
				text: "ok",
				isError: false,
			}),
		).toBeNull();
		expect(runFail()).toBeNull();

		const alert3 = runFail();
		expect(alert3?.kind).toBe("bash_repeat_fail");
		expect(alert3?.count).toBe(3);

		// Cooldown: 4th fails silently, 5th re-alerts.
		expect(runFail()).toBeNull();
		const alert5 = runFail();
		expect(alert5?.kind).toBe("bash_repeat_fail");
		expect(alert5?.count).toBe(5);

		// A passing run clears the failure counter.
		expect(
			tracker.record({
				toolName: "bash",
				input: { command: "npm run check" },
				text: "ok",
				isError: false,
			}),
		).toBeNull();
		expect(runFail()).toBeNull();
	});

	it("triggers same_error_repeat when slightly varied commands hit the exact same error", () => {
		const tracker = new LoopTracker();
		const err = "Error: ENOENT: no such file or directory, open 'config.json'";

		expect(
			tracker.record({ toolName: "bash", input: { command: "node a.js" }, text: err, isError: true }),
		).toBeNull();
		// An unrelated succeeding command (like ls) should not hide the recurring error.
		expect(
			tracker.record({ toolName: "bash", input: { command: "ls" }, text: "a.js", isError: false }),
		).toBeNull();
		expect(
			tracker.record({ toolName: "bash", input: { command: "node a.js --v" }, text: err, isError: true }),
		).toBeNull();
		const alert = tracker.record({
			toolName: "bash",
			input: { command: "node ./a.js --debug" },
			text: err,
			isError: true,
		});
		expect(alert?.kind).toBe("same_error_repeat");
		expect(alert?.count).toBe(3);
	});

	it("triggers edit_repeat_fail on repeated failed edits and clears on success", () => {
		const tracker = new LoopTracker();
		const failEdit = () =>
			tracker.record({
				toolName: "edit",
				input: { path: "src/foo.ts" },
				text: "Could not find exact oldText",
				isError: true,
			});

		expect(failEdit()).toBeNull();
		expect(failEdit()).toBeNull();
		const alert = failEdit();
		expect(alert?.kind).toBe("edit_repeat_fail");
		expect(alert?.count).toBe(3);

		expect(
			tracker.record({ toolName: "edit", input: { path: "src/foo.ts" }, text: "ok", isError: false }),
		).toBeNull();
		expect(failEdit()).toBeNull();
	});

	it("triggers read_repeat on identical repeated reads unless the file is edited in between", () => {
		const tracker = new LoopTracker();
		const doRead = () =>
			tracker.record({
				toolName: "read",
				input: { path: "src/bar.ts", offset: 1, limit: 50 },
				text: "const x = 1;",
				isError: false,
			});

		expect(doRead()).toBeNull();
		expect(doRead()).toBeNull();
		const alert = doRead();
		expect(alert?.kind).toBe("read_repeat");
		expect(alert?.count).toBe(3);

		// Editing the file makes re-reading it fresh again.
		expect(
			tracker.record({ toolName: "edit", input: { path: "src/bar.ts" }, text: "ok", isError: false }),
		).toBeNull();
		expect(doRead()).toBeNull();
		expect(doRead()).toBeNull();
		expect(doRead()?.kind).toBe("read_repeat");
	});

	it("reset clears all tracked counters", () => {
		const tracker = new LoopTracker();
		for (let i = 0; i < 2; i++) {
			tracker.record({
				toolName: "bash",
				input: { command: "vitest run" },
				text: "FAIL tests/x.test.ts",
				isError: true,
			});
		}
		tracker.reset();
		expect(
			tracker.record({
				toolName: "bash",
				input: { command: "vitest run" },
				text: "FAIL tests/x.test.ts",
				isError: true,
			}),
		).toBeNull();
	});
});
