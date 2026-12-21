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
  depth: number;
  status: ChildStatus;
  text: string;
  error?: string;
  model?: string;
  thinking?: string;
  exitCode?: number | null;
  turns: number;
  toolCalls: number;
  touchedFiles: string[];
  inputTokens: number;
  outputTokens: number;
  elapsedMs: number;
  delegation?: ChildSummary[];
}

export interface ChildSummary {
  childId: string;
  title?: string;
  depth: number;
  status: ChildStatus;
  elapsedMs: number;
  turns: number;
  toolCalls: number;
  lastTool?: string;
  pendingQuestion?: string;
  pid?: number;
  delegation?: ChildSummary[];
}

export type ChildEvent =
  | {
      type: "question";
      childId: string;
      title?: string;
      depth: number;
      question: ChildQuestion;
    }
  | {
      type: "completed" | "failed" | "timeout" | "cancelled";
      childId: string;
      title?: string;
      depth: number;
      result: ChildResult;
    };

export type ManagerEvent =
  | ChildEvent
  | {
      type: "spawned";
      childId: string;
      title?: string;
      depth: number;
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
