/**
 * Diagnostic formatting: sanitizing server text into single-line, bounded
 * strings for tool results and TUI entries.
 */

import { homedir } from "node:os";
import type { LspDiagnostic } from "./lsp-types.ts";
import { MAX_DIAGNOSTIC_LINES, MAX_DIAGNOSTIC_MESSAGE } from "./limits.ts";

export function sanitize(text: string): string {
  return text
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\r?\n/g, " ")
    .trim();
}

export function severityLabel(severity: number | undefined): string {
  switch (severity) {
    case 1:
      return "error";
    case 2:
      return "warning";
    case 3:
      return "info";
    case 4:
      return "hint";
    default:
      return "error";
  }
}

export function diagnosticCode(code: LspDiagnostic["code"]): string {
  if (code == null) return "";
  const value = typeof code === "object" ? code.value : code;
  return value == null ? "" : ` [${sanitize(String(value))}]`;
}

export function formatDiagnostic(diagnostic: LspDiagnostic): string {
  const line = (diagnostic.range?.start?.line ?? 0) + 1; // LSP is 0-based
  const col = (diagnostic.range?.start?.character ?? 0) + 1;
  // Bound the input before running the sanitizing regexes.
  const rawMessage = (typeof diagnostic.message === "string" ? diagnostic.message : "").slice(
    0,
    MAX_DIAGNOSTIC_MESSAGE * 2,
  );
  const message = sanitize(rawMessage).slice(0, MAX_DIAGNOSTIC_MESSAGE);
  return `  ${line}:${col}  ${severityLabel(diagnostic.severity)}  ${message}${diagnosticCode(diagnostic.code)}`;
}

export function isErrorDiagnostic(diagnostic: LspDiagnostic): boolean {
  return (
    !!diagnostic &&
    typeof diagnostic === "object" &&
    (diagnostic.severity === 1 || diagnostic.severity === undefined)
  );
}

export function isReportableDiagnostic(diagnostic: LspDiagnostic): boolean {
  return (
    !!diagnostic &&
    typeof diagnostic === "object" &&
    (diagnostic.severity === 1 || diagnostic.severity === 2 || diagnostic.severity === undefined)
  );
}

export interface DiagnosticBlock {
  header: string;
  body: string;
  errors: number;
  warnings: number;
}

export interface FormatDiagnosticOptions {
  /** Only report errors (severity 1 or unspecified); drop warning-only noise. */
  errorsOnly?: boolean;
}

export function formatDiagnosticBlock(
  binary: string,
  diagnostics: LspDiagnostic[],
  filePath?: string,
  options?: FormatDiagnosticOptions,
): DiagnosticBlock | undefined {
  if (!Array.isArray(diagnostics)) return undefined;
  const predicate = options?.errorsOnly ? isErrorDiagnostic : isReportableDiagnostic;
  const filtered = diagnostics.filter(predicate);
  if (filtered.length === 0) return undefined;

  filtered.sort(
    (a, b) =>
      (a.range?.start?.line ?? 0) - (b.range?.start?.line ?? 0) ||
      (a.range?.start?.character ?? 0) - (b.range?.start?.character ?? 0),
  );

  const errors = filtered.filter(
    (diagnostic) => diagnostic.severity === 1 || diagnostic.severity === undefined,
  ).length;
  const warnings = filtered.filter((diagnostic) => diagnostic.severity === 2).length;

  const lines: string[] = [];
  const shown = filtered.slice(0, MAX_DIAGNOSTIC_LINES);
  for (const diagnostic of shown) lines.push(formatDiagnostic(diagnostic));
  const remaining = filtered.length - shown.length;
  if (remaining > 0) lines.push(`  ... and ${remaining} more`);

  return {
    // File path beside the binary name, mirroring the edit tool's header.
    header: filePath ? `${binary} ${filePath}` : `${binary} diagnostics:`,
    body: lines.join("\n"),
    errors,
    warnings,
  };
}

export function shortPath(path: string, home: string = homedir()): string {
  const clean = sanitize(path);
  if (!clean) return "";
  const trimmedHome = home.replace(/[\\/]+$/, "");
  if (trimmedHome) {
    if (clean === trimmedHome) return "~";
    if (clean.startsWith(trimmedHome + "/") || clean.startsWith(trimmedHome + "\\")) {
      return "~" + clean.slice(trimmedHome.length);
    }
  }
  return clean;
}