/**
 * lsp-nav extension
 *
 * One compact semantic navigation tool (`lsp`) for typed codebases: file
 * symbol outline, go-to-definition, find-references, and hover type info,
 * answered by the same language-server pool as the `index.ts` diagnostics
 * extension (see `src/pool.ts`). Independently toggleable: disabling either
 * extension leaves the other working, and the pool only tears its processes
 * down once the last holder releases it.
 *
 * Module layout: this file is wiring only. Pure formatting/lookup logic lives
 * in `src/lib/nav.ts`; the client and process pool are shared with diagnostics.
 */

import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { shortPath } from "./lib/format.ts";
import {
  formatHover,
  formatLocations,
  formatOutline,
  resolveSymbolPosition,
} from "./lib/nav.ts";
import { getSharedPool } from "./pool.ts";

const NAV_ACTIONS = ["outline", "definition", "references", "hover"] as const;

const NavParams = Type.Object({
  action: StringEnum(NAV_ACTIONS),
  path: Type.String({ description: "Path to a source file (relative to cwd or absolute; must be a file, not a directory)" }),
  symbol: Type.Optional(
    Type.String({ description: "Symbol or Class.member name in the file (required for definition, references, hover)" }),
  ),
  line: Type.Optional(Type.Number({ description: "1-indexed line hint when symbol appears multiple times" })),
});

type NavAction = (typeof NAV_ACTIONS)[number];

interface NavDetails {
  action: NavAction;
  path: string;
  symbol?: string;
  line?: number;
}

/**
 * The host's typebox `Static` cannot see through pi-ai's `StringEnum` brand,
 * so `params.action` types as `unknown`. Narrow it at runtime instead.
 */
function navAction(value: unknown): NavAction | undefined {
  return NAV_ACTIONS.find((action) => action === value);
}

export default function (pi: ExtensionAPI) {
  const pool = getSharedPool();
  const holderId = Symbol("lsp-nav");
  let started = false;

  pi.on("session_start", () => {
    started = true;
    pool.acquire(holderId);
  });

  pi.on("session_shutdown", async () => {
    started = false;
    await pool.release(holderId);
  });

  pi.registerTool({
    name: "lsp",
    label: "LSP",
    description:
      "Semantic code navigation via language server: file symbol outline, go-to-definition, find-references, or hover type info.",
    promptSnippet: "Semantic code navigation (outline, definition, references, hover) via LSP",
    promptGuidelines: [
      "Use lsp on typed codebases for file outlines, definitions, references, and hover types instead of reading whole files or filtering noisy rg matches; trust its file:line and type results directly.",
    ],
    parameters: NavParams,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const action = navAction(params.action);
      const details: NavDetails = {
        action: action ?? "outline",
        path: params.path,
        symbol: params.symbol,
        line: params.line,
      };
      const fail = (text: string) => ({
        content: [{ type: "text" as const, text }],
        details,
      });

      if (!action) return fail(`Unknown action: ${String(params.action)}.`);
      if (!params.path || !params.path.trim()) return fail("A file path is required.");
      if (action !== "outline" && !params.symbol) {
        return fail(`A symbol name is required for ${action}.`);
      }

      // The session_start event may have fired before this extension was
      // loaded; claim the pool lazily in that case.
      if (!started) {
        started = true;
        pool.acquire(holderId);
      }
      const combinedSignal = signal
        ? AbortSignal.any([signal, pool.shutdownSignal])
        : pool.shutdownSignal;

      const absolutePath = resolve(ctx.cwd, params.path);

      try {
        if (statSync(absolutePath).isDirectory()) {
          return fail(`${params.path} is a directory; lsp requires a source file path (e.g. src/index.ts).`);
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          return fail(`File not found: ${params.path}.`);
        }
      }

      let target;
      try {
        target = await pool.resolveServerForFile(absolutePath, ctx);
      } catch (err) {
        return fail(`LSP lookup failed for ${params.path}: ${(err as Error).message}`);
      }
      if (!target) return fail(`No LSP server available for ${params.path}.`);

      const client = pool.getOrCreateClient(target.picked, target.projectRoot, ctx.cwd, ctx);
      if (!client) {
        return fail(`The LSP server for ${params.path} is unavailable (failed to start or is backing off after errors).`);
      }

      try {
        await client.initialize(target.rootUri, target.projectRoot, combinedSignal);
      } catch (err) {
        return fail(`LSP server failed to initialize for ${params.path}: ${(err as Error).message}`);
      }

      // Serialize per file so concurrent navigation and diagnostics edits
      // cannot interleave didOpen/didChange on the same document.
      return pool.fileQueue.run(pool.queueKey(absolutePath), async () => {
        try {
          const text = await pool.ensureDocumentOpen(
            client,
            target.uri,
            target.picked.rule.languageIdFor(target.ext),
            absolutePath,
            target.picked.rule.maxFileSizeBytes,
            combinedSignal,
          );
          if (text === undefined) {
            return fail(`${params.path} is too large or unreadable for LSP navigation.`);
          }

          if (action === "outline") {
            const symbols = await client.documentSymbols(target.uri, combinedSignal);
            return {
              content: [{ type: "text" as const, text: formatOutline(symbols, shortPath(absolutePath)) }],
              details,
            };
          }

          if (!params.symbol) return fail(`A symbol name is required for ${action}.`);
          const resolution = resolveSymbolPosition(text, params.symbol, params.line);
          if (!resolution.ok) return fail(resolution.error);

          if (action === "hover") {
            const hover = await client.hover(target.uri, resolution.position, combinedSignal);
            return {
              content: [{ type: "text" as const, text: formatHover(hover) }],
              details,
            };
          }

          const raw =
            action === "definition"
              ? await client.definition(target.uri, resolution.position, combinedSignal)
              : await client.references(target.uri, resolution.position, true, combinedSignal);
          // Per-call line cache so previews stay fresh after edits in the same session.
          const lineCache = new Map<string, string[]>();
          const readLine = (absPath: string, line0: number): string | undefined => {
            let lines = lineCache.get(absPath);
            if (!lines) {
              try {
                lines = readFileSync(absPath, "utf8").split(/\r?\n/);
              } catch {
                return undefined;
              }
              lineCache.set(absPath, lines);
            }
            return lines[line0];
          };
          return {
            content: [{ type: "text" as const, text: formatLocations(raw, ctx.cwd, { readLine }) }],
            details,
          };
        } catch (err) {
          // LSP errors, timeouts, and aborts become concise tool output; the
          // tool must never reject.
          return fail(`LSP ${action} failed for ${params.path}: ${(err as Error).message}`);
        }
      });
    },
  });
}