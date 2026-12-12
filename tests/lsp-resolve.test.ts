import { mkdtempSync, mkdirSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
	acceptsWithin,
	executableNames,
	findProjectRoot,
	isExecutable,
	isWithin,
	sameLineage,
	satisfiesRequires,
} from "../extensions/lsp-diag/src/lib/resolve.ts";
import type { ServerRule } from "../extensions/lsp-diag/src/lib/config.ts";

const roots: string[] = [];

function makeRoot(): string {
	const root = mkdtempSync(join(tmpdir(), "lsp-diag-test-"));
	roots.push(root);
	return root;
}

afterAll(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("isWithin / sameLineage", () => {
	it("detects containment in both directions", () => {
		expect(isWithin("/proj", "/proj/src/a.ts")).toBe(true);
		expect(isWithin("/proj", "/proj")).toBe(true);
		expect(isWithin("/proj", "/other/a.ts")).toBe(false);
		expect(isWithin("/proj/src", "/proj")).toBe(false);
		expect(sameLineage("/proj", "/proj/src")).toBe(true);
		expect(sameLineage("/proj/src", "/proj")).toBe(true);
		expect(sameLineage("/a", "/b")).toBe(false);
	});
});

describe("findProjectRoot", () => {
	it("walks up to the nearest marker", () => {
		const root = makeRoot();
		mkdirSync(join(root, "a", "b"), { recursive: true });
		writeFileSync(join(root, "marker.pkg"), "");
		const file = join(root, "a", "b", "main.ts");
		expect(findProjectRoot(file, ["marker.pkg"], "/fallback")).toBe(root);
	});

	it("falls back when no marker exists", () => {
		const root = makeRoot();
		const file = join(root, "nested", "main.ts");
		mkdirSync(join(root, "nested"));
		expect(findProjectRoot(file, ["definitely-not-here.marker"], "/fallback")).toBe("/fallback");
	});

	it("prefers the closest marker over a farther one", () => {
		const root = makeRoot();
		mkdirSync(join(root, "sub"), { recursive: true });
		writeFileSync(join(root, "outer.marker"), "");
		writeFileSync(join(root, "sub", "inner.marker"), "");
		const file = join(root, "sub", "main.ts");
		expect(findProjectRoot(file, ["outer.marker", "inner.marker"], "/fallback")).toBe(
			join(root, "sub"),
		);
	});
});

describe("isExecutable", () => {
	const posix = process.platform !== "win32";

	it("accepts regular executable files", () => {
		if (!posix) return;
		const root = makeRoot();
		const bin = join(root, "tool");
		writeFileSync(bin, "#!/bin/sh\n");
		chmodSync(bin, 0o755);
		expect(isExecutable(bin)).toBe(true);
	});

	it("rejects non-executable files, directories, and missing paths", () => {
		const root = makeRoot();
		const plain = join(root, "plain.txt");
		writeFileSync(plain, "x");
		if (posix) {
			chmodSync(plain, 0o644);
			expect(isExecutable(plain)).toBe(false);
		}
		expect(isExecutable(root)).toBe(false);
		expect(isExecutable(join(root, "missing"))).toBe(false);
	});
});

describe("executableNames", () => {
	it("returns the bare name on non-Windows platforms", () => {
		if (process.platform !== "win32") expect(executableNames("tsc")).toEqual(["tsc"]);
		else expect(executableNames("tsc")).toContain("tsc");
	});
});

describe("satisfiesRequires", () => {
	it("passes when no prerequisites are declared", () => {
		const rule = { id: "x", requires: undefined } as ServerRule;
		expect(satisfiesRequires(rule, makeRoot())).toBe(true);
	});

	it("requires at least one marker to exist", () => {
		const root = makeRoot();
		const rule = { id: "deno", requires: ["deno.json", "deno.jsonc"] } as ServerRule;
		expect(satisfiesRequires(rule, root)).toBe(false);
		writeFileSync(join(root, "deno.jsonc"), "{}");
		expect(satisfiesRequires(rule, root)).toBe(true);
	});
});

describe("acceptsWithin", () => {
	it("passes synchronous results through", async () => {
		expect(await acceptsWithin(() => true, "bin", 50)).toBe(true);
		expect(await acceptsWithin(() => false, "bin", 50)).toBe(false);
	});

	it("waits for async checks that finish in time", async () => {
		const check = async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
			return true;
		};
		expect(await acceptsWithin(check, "bin", 200)).toBe(true);
	});

	it("treats a slow check as not accepted but lets it finish later", async () => {
		let settled = false;
		const slow = new Promise<boolean>((resolve) => {
			setTimeout(() => {
				settled = true;
				resolve(true);
			}, 30);
		});
		expect(await acceptsWithin(() => slow, "bin", 5)).toBe(false);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(settled).toBe(true);
	});
});