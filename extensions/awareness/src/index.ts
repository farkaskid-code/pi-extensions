/**
 * awareness extension — per-turn status footer and line-numbered reads
 *
 * Registers zero LLM tools and adds nothing to the system prompt. Two small
 * observability nudges (facts only, no behavioral rules):
 *
 * 1. `tool_result` (read): prefixes each line of `read` output with its
 *    absolute line number (`12│ ...`) so the model does not have to count
 *    lines or shell out to `nl`/`grep -n`.
 * 2. `tool_result` (all tools): appends a one-line `[status]` footer once per
 *    turn with the turn number, context usage, cumulative tokens/cost, and
 *    elapsed time.
 *
 * Module layout: this file is wiring only. Pure logic lives in `src/lib/`.
 */

import { isReadToolResult, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { addLineNumbers, formatStatusLine, type TurnMetrics } from "./lib/format.ts";

export default function (pi: ExtensionAPI) {
  let turn = 0;
  let footerTurn = 0;
  let sessionStart = Date.now();
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;

  pi.on("session_start", () => {
    turn = 0;
    footerTurn = 0;
    sessionStart = Date.now();
    inputTokens = 0;
    cacheReadTokens = 0;
    outputTokens = 0;
    costUsd = 0;
  });

  pi.on("turn_start", () => {
    turn += 1;
  });

  pi.on("message_end", (event) => {
    const message = event.message;
    if (message.role !== "assistant") return;
    const usage = message.usage;
    if (!usage) return;
    inputTokens += (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
    cacheReadTokens += usage.cacheRead ?? 0;
    outputTokens += usage.output ?? 0;
    costUsd += usage.cost?.total ?? 0;
  });

  pi.on("tool_result", (event, ctx) => {
    let content = event.content;
    let structuredContent = event.structuredContent;

    if (!event.isError && isReadToolResult(event)) {
      const offset = typeof event.input.offset === "number" ? event.input.offset : 1;
      const hasImage = content.some((block) => block.type === "image");
      const textBlock = content.find((block) => block.type === "text");
      if (
        !hasImage &&
        textBlock &&
        textBlock.type === "text" &&
        !textBlock.text.startsWith("Read image file")
      ) {
        const numbered = addLineNumbers(textBlock.text, offset);
        content = content.map((block) =>
          block === textBlock ? { ...block, text: numbered } : block,
        );
        if (typeof structuredContent === "string") {
          structuredContent = numbered;
        } else if (
          structuredContent &&
          typeof structuredContent === "object" &&
          "note" in structuredContent
        ) {
          structuredContent = { ...structuredContent, note: numbered };
        }
      }
    }

    if (turn !== footerTurn) {
      footerTurn = turn;
      const usage = ctx.getContextUsage();
      const metrics: TurnMetrics = {
        turn,
        contextTokens: usage?.tokens ?? null,
        contextWindow: usage?.contextWindow ?? 0,
        contextPercent: usage?.percent ?? null,
        inputTokens,
        cacheReadTokens,
        outputTokens,
        costUsd,
        elapsedMs: Date.now() - sessionStart,
      };
      content = [...content, { type: "text", text: formatStatusLine(metrics) }];
    }

    if (content !== event.content || structuredContent !== event.structuredContent) {
      return { content, structuredContent };
    }
  });
}
