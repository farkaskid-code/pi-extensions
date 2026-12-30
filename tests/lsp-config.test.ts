import { describe, expect, it } from "vitest";
import {
	BUILTIN_RULES,
	cachedTscLspSupport,
	extensionsFromInclude,
	mergeRules,
	normalizeExtension,
	normalizeServers,
	positiveNumber,
	ruleFromConfig,
	ruleMatches,
	sanitizeServer,
	supportsTscLsp,
	timeoutNumber,
} from "../extensions/lsp-diag/src/lib/config.ts";
import { BINARY_CACHE_TTL_MS, DEFAULT_STARTUP_TIMEOUT_MS, MAX_TIMEOUT_MS } from "../extensions/lsp-diag/src/lib/limits.ts";

describe("positiveNumber / timeoutNumber", () => {
	it("rejects non-positive and non-finite numbers", () => {
		expect(positiveNumber(5)).toBe(5);
		expect(positiveNumber(0)).toBeUndefined();
		expect(positiveNumber(-1)).toBeUndefined();
		expect(positiveNumber(Number.NaN)).toBeUndefined();
		expect(positiveNumber(Number.POSITIVE_INFINITY)).toBeUndefined();
		expect(positiveNumber("5")).toBeUndefined();
	});

	it("clamps timeouts to the setTimeout limit", () => {
		expect(timeoutNumber(1000)).toBe(1000);
		expect(timeoutNumber(10 * 60 * 1000)).toBe(MAX_TIMEOUT_MS);
		expect(timeoutNumber(0)).toBeUndefined();
	});
});

describe("sanitizeServer", () => {
	it("normalizes bin, args, env and validates enums", () => {
		// Config comes from JSON, so runtime values may violate the types.
		const garbage = {
			id: "x",
			bin: ["a", 5, "b"],
			args: [1, "x"],
			env: { A: "1", B: 2 },
			diagnosticsMode: "bogus",
			cwd: 42,
			startupTimeoutMs: 10 * 60 * 1000,
		} as unknown as Parameters<typeof sanitizeServer>[0];
		const sanitized = sanitizeServer(garbage);
		expect(sanitized.bin).toEqual(["a", "b"]);
		expect(sanitized.args).toEqual(["x"]);
		expect(sanitized.env).toEqual({ A: "1" });
		expect(sanitized.diagnosticsMode).toBeUndefined();
		expect(sanitized.cwd).toBeUndefined();
		expect(sanitized.startupTimeoutMs).toBe(MAX_TIMEOUT_MS);
	});

	it("keeps a string bin and valid modes", () => {
		const sanitized = sanitizeServer({ id: "x", bin: "lang", diagnosticsMode: "pull" });
		expect(sanitized.bin).toBe("lang");
		expect(sanitized.diagnosticsMode).toBe("pull");
	});
});

describe("normalizeServers", () => {
	it("returns [] for garbage input", () => {
		expect(normalizeServers(null)).toEqual([]);
		expect(normalizeServers("x")).toEqual([]);
		expect(normalizeServers({ servers: "x" })).toEqual([]);
	});

	it("drops entries without a string id and sanitizes the rest", () => {
		const servers = normalizeServers({
			servers: [{ id: "a" }, null, { noId: true }, "str", { id: "b", bin: ["x", 1] }],
		});
		expect(servers.map((server) => server.id)).toEqual(["a", "b"]);
		expect(servers[1].bin).toEqual(["x"]);
	});
});

describe("extensionsFromInclude / normalizeExtension", () => {
	it("extracts dot-prefixed lower-case extensions, deduplicated", () => {
		expect(extensionsFromInclude(["*.ts", "*.TS", "*.ts", "src/*.py"])).toEqual([".ts", ".py"]);
		expect(extensionsFromInclude(undefined)).toEqual([]);
		expect(extensionsFromInclude(["plain"])).toEqual([]);
	});

	it("normalizes extension spelling", () => {
		expect(normalizeExtension("TS")).toBe(".ts");
		expect(normalizeExtension(".JS")).toBe(".js");
	});
});

describe("ruleFromConfig", () => {
	it("applies defaults without a base rule", () => {
		const rule = ruleFromConfig({ id: "x", bin: "x-lang" }, undefined);
		expect(rule.diagnosticsMode).toBe("push");
		expect(rule.rootMarkers).toEqual([".git"]);
		expect(rule.languageIdFor(".ts")).toBe("plaintext");
		expect(rule.startupTimeoutMs).toBe(DEFAULT_STARTUP_TIMEOUT_MS);
		expect(rule.binaries).toEqual(["x-lang"]);
	});

	it("normalizes configured language ids and claims only those extensions", () => {
		const rule = ruleFromConfig({ id: "x", languageIdByExtension: { TS: "my-ts" } }, undefined);
		expect(rule.extensions).toEqual([".ts"]);
		expect(rule.languageIdFor(".ts")).toBe("my-ts");
		expect(rule.languageIdFor(".js")).toBe("plaintext");
	});

	it("falls back to the base rule for unconfigured extensions", () => {
		const base = BUILTIN_RULES.find((rule) => rule.id === "typescript")!;
		const rule = ruleFromConfig({ id: "typescript", languageIdByExtension: { ts: "custom" } }, base);
		expect(rule.languageIdFor(".ts")).toBe("custom");
		expect(rule.languageIdFor(".tsx")).toBe("typescriptreact");
		expect(rule.extensions).toEqual([".ts"]);
	});

	it("inherits binaries, args and markers from the base when unset", () => {
		const base = BUILTIN_RULES.find((rule) => rule.id === "tsc")!;
		const rule = ruleFromConfig({ id: "tsc" }, base);
		expect(rule.binaries).toEqual(["tsc", "tsgo"]);
		expect(rule.args).toEqual(["--lsp", "--stdio"]);
		expect(rule.diagnosticsMode).toBe("pull");
	});

	it("derives extensions from include patterns when no language ids are set", () => {
		const rule = ruleFromConfig({ id: "x", include: ["*.md"] }, undefined);
		expect(rule.extensions).toEqual([".md"]);
	});
});

describe("mergeRules", () => {
	it("keeps built-in order and appends new config entries", () => {
		const rules = mergeRules([{ id: "custom", bin: "foo", include: ["*.xyz"] }]);
		expect(rules.map((rule) => rule.id)).toEqual([
			"deno",
			"tsc",
			"typescript",
			"basedpyright",
			"gopls",
			"rust",
			"custom",
		]);
	});

	it("overrides a built-in in place", () => {
		const rules = mergeRules([{ id: "tsc", bin: "mytsc" }]);
		const tsc = rules.find((rule) => rule.id === "tsc")!;
		expect(tsc.binaries).toEqual(["mytsc"]);
		expect(rules.findIndex((rule) => rule.id === "tsc")).toBe(1);
	});

	it("removes disabled built-ins", () => {
		const rules = mergeRules([{ id: "rust", enabled: false }]);
		expect(rules.find((rule) => rule.id === "rust")).toBeUndefined();
	});
});

describe("ruleMatches", () => {
	it("matches by extension or exact filename", () => {
		const rule = { ...BUILTIN_RULES[0], filenames: ["Dockerfile"] };
		expect(ruleMatches(rule, ".ts", "main.ts")).toBe(true);
		expect(ruleMatches(rule, ".rs", "Dockerfile")).toBe(true);
		expect(ruleMatches(rule, ".rs", "main.rs")).toBe(false);
	});
});

describe("BUILTIN_RULES", () => {
	it("gates deno on a Deno project file", () => {
		const deno = BUILTIN_RULES.find((rule) => rule.id === "deno")!;
		expect(deno.requires).toEqual(["deno.json", "deno.jsonc"]);
	});

	it("uses pull diagnostics for tsc and gates it on a version probe", () => {
		const tsc = BUILTIN_RULES.find((rule) => rule.id === "tsc")!;
		expect(tsc.diagnosticsMode).toBe("pull");
		expect(typeof tsc.accepts).toBe("function");
	});
});

describe("supportsTscLsp cache TTL", () => {
	it("reuses a fresh probe and expires it after the TTL", async () => {
		const binary = "definitely-not-a-real-tsc-binary-xyz";
		const probe = supportsTscLsp(binary);
		expect(await probe).toBe(false);
		expect(cachedTscLspSupport(binary)).toBe(probe);
		expect(cachedTscLspSupport(binary, Date.now() + BINARY_CACHE_TTL_MS + 1)).toBeUndefined();
	});
});