/**
 * Shared orchestrator types for child processes, manager events, and tool
 * result formatting.
 */

export type ChildStatus =
  | "running"
  | "waiting_for_answer"
  | "completed"
  | "failed"
  | "timeout"
  | "cancelled";

export interface ChildQuestion {
  id: string;
  question: string;
  context?: string;
  options?: string[];
}

export interface ChildResult {
  childId: string;
  title?: string;
  status: ChildStatus;
  text: string;
  error?: string;
  model?: string;
  modelDisplayName?: string;
  profile?: string;
  thinking?: string;
  exitCode?: number | null;
  turns: number;
  toolCalls: number;
  touchedFiles: string[];
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  contextTokens: number;
  compactions: number;
  lastCompaction?: {
    reason?: string;
    tokensBefore?: number;
    tokensAfter?: number;
  };
  elapsedMs: number;
}

export interface ChildSummary {
  childId: string;
  title?: string;
  status: ChildStatus;
  elapsedMs: number;
  turns: number;
  toolCalls: number;
  lastTool?: string;
  pendingQuestion?: string;
  pid?: number;
}

export type ChildEvent =
  | {
      type: "question";
      childId: string;
      title?: string;
      question: ChildQuestion;
    }
  | {
      type: "completed" | "failed" | "timeout" | "cancelled";
      childId: string;
      title?: string;
      result: ChildResult;
    };

export type ManagerEvent =
  | ChildEvent
  | {
      type: "spawned";
      childId: string;
      title?: string;
    }
  | {
      type: "needs_answer";
      children: ChildSummary[];
    }
  | {
      type: "timeout_wait";
      active: ChildSummary[];
    }
  | {
      type: "idle";
    };
