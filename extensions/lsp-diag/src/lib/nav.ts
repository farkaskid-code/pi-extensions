/**
 * Semantic navigation helpers: symbol lookup in file text, and formatting of
 * `documentSymbol` / `definition` / `references` / `hover` results into
 * compact tool output. Pure module — no Pi imports — so vitest can cover it
 * directly.
 */

import { isAbsolute, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  DocumentSymbol,
  HoverResult,
  Location,
  LocationLink,
  MarkedString,
  MarkupContent,
  Position,
  SymbolInformation,
} from "./lsp-types.ts";
import { sanitize, shortPath } from "./format.ts";
import { MAX_HOVER_CHARS, MAX_NAV_LOCATIONS, MAX_OUTLINE_SYMBOLS } from "./limits.ts";

/** Identifier characters; a match bounded by these is a whole-identifier hit. */
const IDENT_CHAR = /[A-Za-z0-9_$]/;

/** Escape regex special characters in a symbol name for safe interpolation. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * True when `symbol` is the identifier being declared on `line`.
 *
 * Checks that the symbol appears in a declaration-name position — right after
 * a declaration keyword (with optional modifiers), or at the start of the line
 * followed by `(` with a type annotation or body (`:` or `{`) after the
 * parameter list (class method style). This avoids false positives like
 * `const cfg = resolveOpts(opts)` matching as a declaration of `resolveOpts`.
 */
function isDeclarationLine(line: string, symbol: string): boolean {
  const esc = escapeRegExp(symbol);
  // Keyword-based declaration: export/abstract/async/static + keyword + symbol
  const keywordPattern = new RegExp(
    `(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+)?(?:async\\s+)?(?:static\\s+)?` +
      `\\b(?:class|interface|type|enum|namespace|module|function|def|fn|struct|trait|impl|const|let|var)\\s+${esc}\\b`,
  );
  if (keywordPattern.test(line)) return true;
  // Method/property style: optional modifiers, symbol at start of line,
  // followed by `(params)` then `:` (return type) or `{` (body) — not `;` (call).
  const methodPattern = new RegExp(
    `^\\s*(?:async\\s+|static\\s+|get\\s+|set\\s+|public\\s+|private\\s+|protected\\s+|readonly\\s+)?` +
      `${esc}\\s*(?:<[^>]*>)?\\s*\\([^)]*\\)\\s*[:{]`,
  );
  if (methodPattern.test(line)) return true;
  return false;
}

/** True when `line` declares a class/interface/object member property or field. */
function isMemberDeclarationLine(line: string, member: string): boolean {
  if (isDeclarationLine(line, member)) return true;
  const esc = escapeRegExp(member);
  const propPattern = new RegExp(
    `^\\s*(?:static\\s+|public\\s+|private\\s+|protected\\s+|readonly\\s+|abstract\\s+|override\\s+)*` +
      `${esc}\\s*[?!]?\\s*(?::|=|\\()`,
  );
  return propPattern.test(line);
}

/**
 * When `symbol` is a dotted identifier chain (`a.b` or `a.b.c`), LSP should
 * point at the final member segment (`b` / `c`) rather than the receiver (`a`).
 */
const DOTTED_IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+$/;

function memberOffset(symbol: string): number {
  if (!DOTTED_IDENT.test(symbol)) return 0;
  return symbol.lastIndexOf(".") + 1;
}

function hasBoundaryMatch(line: string, symbol: string): boolean {
  let idx = line.indexOf(symbol);
  while (idx >= 0) {
    const before = idx > 0 ? line[idx - 1] : "";
    const after = idx + symbol.length < line.length ? line[idx + symbol.length] : "";
    if ((!before || !IDENT_CHAR.test(before)) && (!after || !IDENT_CHAR.test(after))) {
      return true;
    }
    idx = line.indexOf(symbol, idx + 1);
  }
  return false;
}

/**
 * Resolve `Container.member` (e.g. `HtmlRenderer.render`) to the member's
 * declaration inside `Container` when the dotted string does not appear
 * verbatim in the file.
 */
function resolveQualifiedMember(
  lines: string[],
  symbol: string,
  line?: number,
): SymbolResolution | undefined {
  if (!DOTTED_IDENT.test(symbol)) return undefined;
  const dot = symbol.lastIndexOf(".");
  const container = symbol.slice(0, dot);
  const member = symbol.slice(dot + 1);
  // Only handle single-level `Container.member` declarations here.
  if (container.includes(".")) return undefined;

  const containerLines: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (isDeclarationLine(lines[i], container)) containerLines.push(i);
  }
  if (containerLines.length === 0) return undefined;

  let containerIdx: number;
  if (containerLines.length === 1) {
    containerIdx = containerLines[0];
  } else if (line !== undefined) {
    // Pick the container declaration closest to the line hint.
    containerIdx = containerLines.reduce((best, cur) =>
      Math.abs(cur + 1 - line) < Math.abs(best + 1 - line) ? cur : best,
    );
  } else {
    return undefined;
  }

  const containerIndent = (lines[containerIdx].match(/^\s*/) ?? [""])[0].length;
  const memberDeclLines: number[] = [];
  const memberAnyLines: number[] = [];

  for (let i = containerIdx + 1; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (trimmed !== "") {
      const indent = (raw.match(/^\s*/) ?? [""])[0].length;
      if (indent <= containerIndent) {
        // Closing brace of a block container, or start of a sibling top-level item.
        if (trimmed.startsWith("}") || /^(?:export\s+|default\s+|abstract\s+|async\s+)?(?:class|interface|type|enum|namespace|module|function|def|fn|struct|trait|impl)\b/.test(trimmed)) {
          break;
        }
      }
      if (hasBoundaryMatch(raw, member)) {
        memberAnyLines.push(i + 1);
        if (isMemberDeclarationLine(raw, member)) memberDeclLines.push(i + 1);
      }
    }
  }

  const picked = memberDeclLines.length > 0 ? memberDeclLines : memberAnyLines;
  if (picked.length === 1) {
    const line1 = picked[0];
    return {
      ok: true,
      position: { line: line1 - 1, character: columnOf(lines[line1 - 1], member) ?? 0 },
      matchedLine: line1,
    };
  }
  if (picked.length > 1) {
    const shown = picked.slice(0, 5).join(", ");
    const extra = picked.length - 5;
    const more = extra > 0 ? `, and ${extra} more` : "";
    return {
      ok: false,
      error: `Symbol "${symbol}" appears on multiple lines (${shown}${more}); pass \`line\` to disambiguate.`,
    };
  }
  return undefined;
}

export type SymbolResolution =
  | { ok: true; position: Position; matchedLine: number }
  | { ok: false; error: string };

/**
 * Column of `symbol` within one line, or undefined. Prefers a match whose
 * neighbours are not identifier characters (so `foo` does not match inside
 * `xfobar`), falling back to the first plain substring match. Indices are
 * UTF-16 code-unit offsets, which is what LSP `Position.character` uses.
 */
function columnOf(line: string, symbol: string): number | undefined {
  if (!symbol) return undefined;
  const first = symbol[0] ?? "";
  const last = symbol[symbol.length - 1] ?? "";
  if (!IDENT_CHAR.test(first) && !IDENT_CHAR.test(last)) {
    const idx = line.indexOf(symbol);
    return idx >= 0 ? idx : undefined;
  }
  let fallback: number | undefined;
  let idx = line.indexOf(symbol);
  while (idx >= 0) {
    const before = idx > 0 ? line[idx - 1] : "";
    const after = idx + symbol.length < line.length ? line[idx + symbol.length] : "";
    if ((!before || !IDENT_CHAR.test(before)) && (!after || !IDENT_CHAR.test(after))) {
      return idx;
    }
    if (fallback === undefined) fallback = idx;
    idx = line.indexOf(symbol, idx + 1);
  }
  return fallback;
}

/**
 * Resolve `symbol` to a 0-indexed LSP position in `text`. With a `line` hint
 * (1-indexed), that line is checked first, then neighbouring lines by growing
 * distance (+1, -1, +2, -2, +3, -3). Without a hint the whole file is scanned;
 * a unique declaration wins, anything else ambiguous is reported as an error.
 */
export function resolveSymbolPosition(
  text: string,
  symbol: string,
  line?: number,
): SymbolResolution {
  if (typeof symbol !== "string" || symbol.length === 0) {
    return { ok: false, error: "Symbol name is required." };
  }
  if (typeof text !== "string") {
    return { ok: false, error: "File content is unavailable." };
  }
  const lines = text.split(/\r?\n/);

  const dotShift = memberOffset(symbol);

  if (line !== undefined) {
    if (!Number.isInteger(line) || line < 1 || line > lines.length) {
      return {
        ok: false,
        error: `Line ${line} is out of range (file has ${lines.length} line${lines.length === 1 ? "" : "s"}).`,
      };
    }
    const offsets = [0, 1, -1, 2, -2, 3, -3];
    for (const offset of offsets) {
      const candidate = line + offset;
      if (candidate < 1 || candidate > lines.length) continue;
      const column = columnOf(lines[candidate - 1], symbol);
      if (column !== undefined) {
        return {
          ok: true,
          position: { line: candidate - 1, character: column + dotShift },
          matchedLine: candidate,
        };
      }
    }
    const qualified = resolveQualifiedMember(lines, symbol, line);
    if (qualified) return qualified;
    return { ok: false, error: `Symbol "${symbol}" not found near line ${line}` };
  }

  const boundaryLines: number[] = [];
  const plainLines: number[] = [];
  lines.forEach((text2, index) => {
    const first = symbol[0] ?? "";
    const last = symbol[symbol.length - 1] ?? "";
    const needsBoundary = IDENT_CHAR.test(first) || IDENT_CHAR.test(last);
    if (!text2.includes(symbol)) return;
    if (!needsBoundary) {
      plainLines.push(index + 1);
      return;
    }
    if (hasBoundaryMatch(text2, symbol)) {
      boundaryLines.push(index + 1);
      return;
    }
    plainLines.push(index + 1);
  });

  const candidates = boundaryLines.length > 0 ? boundaryLines : plainLines;
  if (candidates.length === 0) {
    const qualified = resolveQualifiedMember(lines, symbol);
    if (qualified) return qualified;
    return { ok: false, error: `Symbol "${symbol}" not found in file` };
  }
  if (candidates.length === 1) {
    const line1 = candidates[0];
    return {
      ok: true,
      position: { line: line1 - 1, character: (columnOf(lines[line1 - 1], symbol) ?? 0) + dotShift },
      matchedLine: line1,
    };
  }

  const declarations = candidates.filter((line1) => isDeclarationLine(lines[line1 - 1], symbol));
  if (declarations.length === 1) {
    const line1 = declarations[0];
    return {
      ok: true,
      position: { line: line1 - 1, character: (columnOf(lines[line1 - 1], symbol) ?? 0) + dotShift },
      matchedLine: line1,
    };
  }

  const shown = candidates.slice(0, 5).join(", ");
  const extra = candidates.length - 5;
  const more = extra > 0 ? `, and ${extra} more` : "";
  return {
    ok: false,
    error: `Symbol "${symbol}" appears on multiple lines (${shown}${more}); pass \`line\` to disambiguate.`,
  };
}

/** Compact human labels for LSP SymbolKind (1..26). */
const SYMBOL_KIND_LABELS: Record<number, string> = {
  1: "file",
  2: "mod",
  3: "ns",
  4: "pkg",
  5: "class",
  6: "method",
  7: "prop",
  8: "field",
  9: "ctor",
  10: "enum",
  11: "iface",
  12: "fn",
  13: "var",
  14: "const",
  15: "str",
  16: "num",
  17: "bool",
  18: "arr",
  19: "obj",
  20: "key",
  21: "null",
  22: "enumVal",
  23: "struct",
  24: "event",
  25: "op",
  26: "typeParam",
};

export function symbolKindLabel(kind: number): string {
  return SYMBOL_KIND_LABELS[kind] ?? "sym";
}

function isDocumentSymbol(sym: DocumentSymbol | SymbolInformation): sym is DocumentSymbol {
  return "selectionRange" in sym && !!sym.selectionRange;
}

/**
 * SymbolKinds that act as containers whose direct children are worth showing
 * in an outline: module (2), namespace (3), class (5), enum (10), interface
 * (11), object (19), struct (23). Children of function/method/constructor
 * symbols are local bodies — skipped to keep the outline structural.
 */
const CONTAINER_KINDS = new Set([2, 3, 5, 10, 11, 19, 23]);

/**
 * Outline for `textDocument/documentSymbol` results. Hierarchical
 * `DocumentSymbol[]` emits top-level symbols at depth 0 and their direct
 * children at depth 1 only when the parent is a container kind (class, iface,
 * enum, mod, ns, struct, obj). Function/method/constructor bodies and depth >= 2
 * are skipped. Flat `SymbolInformation[]` is sorted by position. Output is
 * capped at `maxSymbols`; the truncation count reflects only eligible
 * structural symbols.
 */
export function formatOutline(
  symbols: Array<DocumentSymbol | SymbolInformation>,
  filePath: string,
  maxSymbols: number = MAX_OUTLINE_SYMBOLS,
): string {
  if (!Array.isArray(symbols) || symbols.length === 0) return `No symbols found in ${filePath}`;

  const hierarchical: DocumentSymbol[] = [];
  const flat: SymbolInformation[] = [];
  for (const sym of symbols) {
    if (isDocumentSymbol(sym)) hierarchical.push(sym);
    else flat.push(sym);
  }

  /** Count only structural symbols eligible for emission. */
  const countEligible = (list: DocumentSymbol[]): number => {
    let count = 0;
    for (const sym of list) {
      count += 1;
      if (CONTAINER_KINDS.has(sym.kind) && sym.children) {
        count += sym.children.length;
      }
    }
    return count;
  };

  const lines: string[] = [];
  const formatLine = (sym: DocumentSymbol, depth: number): string => {
    const startLine = (sym.range?.start?.line ?? 0) + 1;
    const endLine = (sym.range?.end?.line ?? sym.range?.start?.line ?? 0) + 1;
    const span = startLine === endLine ? `[${startLine}]` : `[${startLine}-${endLine}]`;
    const detail = sym.detail ? ` (${sanitize(sym.detail)})` : "";
    return `${"  ".repeat(depth)}${symbolKindLabel(sym.kind)} ${sanitize(sym.name)}${detail} ${span}`;
  };

  if (hierarchical.length > 0) {
    for (const sym of hierarchical) {
      if (lines.length >= maxSymbols) break;
      lines.push(formatLine(sym, 0));
      // Emit direct children only when the parent is a container kind.
      if (CONTAINER_KINDS.has(sym.kind) && sym.children) {
        for (const child of sym.children) {
          if (lines.length >= maxSymbols) break;
          lines.push(formatLine(child, 1));
          // Do NOT descend into children of children (depth >= 2).
        }
      }
    }
    const total = countEligible(hierarchical);
    const remaining = total - lines.length;
    if (remaining > 0) lines.push(`... and ${remaining} more symbols`);
    return lines.join("\n");
  }

  // Flat SymbolInformation path.
  flat.sort(
    (a, b) =>
      (a.location?.range?.start?.line ?? 0) - (b.location?.range?.start?.line ?? 0) ||
      (a.location?.range?.start?.character ?? 0) - (b.location?.range?.start?.character ?? 0),
  );
  for (const sym of flat) {
    if (lines.length >= maxSymbols) break;
    const line1 = (sym.location?.range?.start?.line ?? 0) + 1;
    lines.push(`${symbolKindLabel(sym.kind)} ${sanitize(sym.name)} [${line1}]`);
  }
  const remaining = flat.length - lines.length;
  if (remaining > 0) lines.push(`... and ${remaining} more symbols`);
  return lines.join("\n");
}

/**
 * Normalize the heterogeneous `definition` response (single `Location`,
 * `Location[]`, or `LocationLink[]`) into a flat `Location[]`.
 */
export function normalizeLocations(
  raw: Location | Location[] | LocationLink[] | null | undefined,
): Location[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    const out: Location[] = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== "object") continue;
      if ("targetUri" in entry) {
        const link = entry as LocationLink;
        out.push({ uri: link.targetUri, range: link.targetSelectionRange ?? link.targetRange });
      } else if ("uri" in entry && "range" in entry) {
        out.push(entry as Location);
      }
    }
    return out;
  }
  const single = raw as Location;
  if (!single || typeof single !== "object" || !("uri" in single) || !("range" in single)) {
    return [];
  }
  return [single];
}

function displayPath(absPath: string, cwd: string): string {
  const rel = relative(cwd, absPath);
  if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return rel;
  return shortPath(absPath);
}

/**
 * Format definition/reference locations: deduplicated, sorted, path relative
 * to `cwd` when inside it, optional one-line preview per location.
 */
export function formatLocations(
  raw: Location | Location[] | LocationLink[] | null | undefined,
  cwd: string,
  options?: { maxLocations?: number; readLine?: (absPath: string, line0: number) => string | undefined },
): string {
  const maxLocations = options?.maxLocations ?? MAX_NAV_LOCATIONS;
  const locations = normalizeLocations(raw);
  if (locations.length === 0) return "No locations found.";

  const seen = new Set<string>();
  const unique: Array<{ absPath: string; location: Location }> = [];
  for (const location of locations) {
    let absPath: string;
    try {
      absPath = fileURLToPath(location.uri);
    } catch {
      continue;
    }
    const line0 = location.range?.start?.line ?? 0;
    const character = location.range?.start?.character ?? 0;
    const key = `${absPath}\u0000${line0}\u0000${character}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ absPath, location });
  }

  if (unique.length === 0) return "No locations found.";

  unique.sort((a, b) => {
    const pathOrder = displayPath(a.absPath, cwd).localeCompare(displayPath(b.absPath, cwd));
    if (pathOrder !== 0) return pathOrder;
    return (
      (a.location.range.start.line - b.location.range.start.line) ||
      (a.location.range.start.character - b.location.range.start.character)
    );
  });

  const lines: string[] = [];
  for (const entry of unique.slice(0, maxLocations)) {
    const line1 = entry.location.range.start.line + 1;
    const col1 = entry.location.range.start.character + 1;
    const prefix = `${displayPath(entry.absPath, cwd)}:${line1}:${col1}`;
    const preview = options?.readLine
      ? options.readLine(entry.absPath, entry.location.range.start.line)
      : undefined;
    const clean = preview ? sanitize(preview).slice(0, 140) : "";
    lines.push(clean ? `${prefix}  ${clean}` : prefix);
  }

  const remaining = unique.length - lines.length;
  if (remaining > 0) lines.push(`... and ${remaining} more`);
  return lines.join("\n");
}

function markedStringToText(entry: MarkupContent | MarkedString): string {
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object") {
    if ("value" in entry && typeof entry.value === "string") return entry.value;
  }
  return "";
}

/**
 * Render a `textDocument/hover` response as bounded plain text. Markdown
 * blocks and code fragments are joined with blank lines, excess newlines
 * collapsed, and the result truncated cleanly at `maxChars`.
 */
export function formatHover(hover: HoverResult | null | undefined, maxChars: number = MAX_HOVER_CHARS): string {
  if (!hover || typeof hover !== "object") return "No hover info available.";
  const contents = hover.contents;
  const parts: string[] = [];
  const push = (entry: MarkupContent | MarkedString): void => {
    const text = markedStringToText(entry);
    if (text) parts.push(text);
  };
  if (Array.isArray(contents)) {
    for (const entry of contents) push(entry);
  } else if (contents !== undefined && contents !== null) {
    push(contents as MarkupContent | MarkedString);
  }

  const joined = parts
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!joined) return "No hover info available.";
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}