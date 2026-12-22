import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

function extractFinalAssistantText(jsonlText) {
  let finalText = "";
  for (const line of jsonlText.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let ev;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (ev.type !== "message_end" || ev.message?.role !== "assistant") continue;
    const texts = [];
    for (const block of ev.message.content ?? []) {
      if (block?.type === "text" && typeof block.text === "string") texts.push(block.text);
    }
    if (texts.length > 0) finalText = texts.join("\n\n");
  }
  return finalText;
}

function extractJsonReport(text) {
  const blocks = [...text.matchAll(/```json\s*([\s\S]*?)```/gi)];
  for (let i = blocks.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(blocks[i][1]);
    } catch {
      // try earlier block
    }
  }
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) {
    try {
      return JSON.parse(text.slice(first, last + 1));
    } catch {
      // fall through
    }
  }
  return undefined;
}

function normalizeFile(file, workDir) {
  if (typeof file !== "string") return "";
  let normalized = file.trim().replace(/\\/g, "/");
  normalized = normalized.replace(/:\d+(?::\d+)?$/, "");
  const work = workDir.replace(/\\/g, "/").replace(/\/$/, "");
  if (normalized.startsWith(work + "/")) normalized = normalized.slice(work.length + 1);
  normalized = normalized.replace(/^\.\//, "").replace(/^\/+/, "");
  return normalized;
}

function fileMatches(findingFile, expectedFile) {
  if (!findingFile) return false;
  const expected = expectedFile.replace(/\\/g, "/");
  if (findingFile === expected || findingFile.endsWith(`/${expected}`)) return true;
  return path.posix.basename(findingFile) === path.posix.basename(expected);
}

function flattenFindings(report) {
  const findings = [];
  if (!report || typeof report !== "object") return findings;
  const extensions = report.extensions && typeof report.extensions === "object"
    ? report.extensions
    : {};
  for (const [extension, value] of Object.entries(extensions)) {
    if (!value || typeof value !== "object") continue;
    for (const finding of Array.isArray(value.findings) ? value.findings : []) {
      if (finding && typeof finding === "object") findings.push({ extension, ...finding });
    }
  }
  const root = report.root;
  if (root && typeof root === "object") {
    for (const finding of Array.isArray(root.findings) ? root.findings : []) {
      if (finding && typeof finding === "object") findings.push({ extension: "root", ...finding });
    }
  }
  return findings;
}

export async function gradeReview({ runDir, workDir, rubricPath }) {
  const rubric = JSON.parse(await readFile(rubricPath, "utf8"));
  const topText = await readFile(path.join(runDir, "top.jsonl"), "utf8").catch(() => "");
  const finalText = extractFinalAssistantText(topText);
  const report = extractJsonReport(finalText);
  const findings = flattenFindings(report).map((finding) => ({
    ...finding,
    normalizedFile: normalizeFile(finding.file, workDir),
  }));

  const requiredExtensions = Array.isArray(rubric.extensions) ? rubric.extensions : [];
  const reportExtensions = report?.extensions && typeof report.extensions === "object"
    ? report.extensions
    : {};
  const coveredExtensions = requiredExtensions.filter((ext) => {
    const entry = reportExtensions[ext];
    return entry && typeof entry === "object" && typeof entry.summary === "string" && Array.isArray(entry.findings);
  });
  const rootCovered = !!(
    report?.root &&
    typeof report.root === "object" &&
    typeof report.root.summary === "string" &&
    Array.isArray(report.root.findings)
  );

  const matchedIssues = [];
  const missedIssues = [];
  for (const issue of rubric.issues ?? []) {
    const expectedFiles = Array.isArray(issue.files) ? issue.files : [];
    const keywords = (issue.keywords ?? []).map((k) => String(k).toLowerCase());
    const minKeywords = Number(issue.minKeywords) || 1;
    const matched = findings.some((finding) => {
      const fileOk = expectedFiles.some((expected) => fileMatches(finding.normalizedFile, expected));
      if (!fileOk) return false;
      const haystack = [
        finding.title,
        finding.evidence,
        finding.fix,
        finding.normalizedFile,
      ]
        .filter((v) => typeof v === "string")
        .join(" ")
        .toLowerCase();
      const hits = keywords.filter((keyword) => haystack.includes(keyword)).length;
      return hits >= minKeywords;
    });
    if (matched) matchedIssues.push(issue.id);
    else missedIssues.push(issue.id);
  }

  let validEvidence = 0;
  for (const finding of findings) {
    const hasFields =
      typeof finding.title === "string" &&
      finding.title.trim() &&
      typeof finding.evidence === "string" &&
      finding.evidence.trim() &&
      typeof finding.fix === "string" &&
      finding.fix.trim() &&
      typeof finding.line === "number" &&
      Number.isFinite(finding.line) &&
      finding.line > 0;
    const filePath = finding.normalizedFile
      ? path.join(workDir, finding.normalizedFile)
      : "";
    if (hasFields && filePath && existsSync(filePath)) validEvidence++;
  }

  const totalIssues = (rubric.issues ?? []).length;
  const recall = totalIssues > 0 ? matchedIssues.length / totalIssues : 0;
  const coverage = requiredExtensions.length > 0
    ? coveredExtensions.length / requiredExtensions.length
    : 0;
  const evidenceScore = findings.length > 0 ? validEvidence / findings.length : 0;
  const precisionProxy = findings.length > 0 ? validEvidence / findings.length : 0;
  const overall = 0.6 * recall + 0.2 * coverage + 0.2 * evidenceScore;

  const bySeverity = { high: { matched: 0, total: 0 }, medium: { matched: 0, total: 0 }, low: { matched: 0, total: 0 } };
  for (const issue of rubric.issues ?? []) {
    const bucket = bySeverity[issue.severity] ?? bySeverity.low;
    bucket.total++;
    if (matchedIssues.includes(issue.id)) bucket.matched++;
  }

  return {
    reportFound: !!report,
    finalTextChars: finalText.length,
    findingsCount: findings.length,
    coverage: {
      coveredExtensions,
      missingExtensions: requiredExtensions.filter((ext) => !coveredExtensions.includes(ext)),
      rootCovered,
      score: coverage,
    },
    recall: {
      matched: matchedIssues.length,
      total: totalIssues,
      score: recall,
      matchedIssues,
      missedIssues,
      bySeverity,
    },
    evidence: {
      valid: validEvidence,
      total: findings.length,
      score: evidenceScore,
      precisionProxy,
    },
    overall,
  };
}
