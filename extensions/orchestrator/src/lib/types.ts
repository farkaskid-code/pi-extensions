/**
 * Shared orchestrator types for worker processes, manager events, and tool
 * result formatting.
 */

export type WorkerStatus =
  | "running"
  | "waiting_for_answer"
  | "completed"
  | "failed"
  | "timeout"
  | "cancelled";

export interface WorkerQuestion {
  id: string;
  question: string;
  context?: string;
  options?: string[];
}

export interface WorkerResult {
  workerId: string;
  title?: string;
  status: WorkerStatus;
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

export interface WorkerSummary {
  workerId: string;
  title?: string;
  status: WorkerStatus;
  elapsedMs: number;
  turns: number;
  toolCalls: number;
  lastTool?: string;
  pendingQuestion?: string;
  pid?: number;
}

export type WorkerEvent =
  | {
      type: "question";
      workerId: string;
      title?: string;
      question: WorkerQuestion;
    }
  | {
      type: "completed" | "failed" | "timeout" | "cancelled";
      workerId: string;
      title?: string;
      result: WorkerResult;
    };

export type ManagerEvent =
  | WorkerEvent
  | {
      type: "spawned";
      workerId: string;
      title?: string;
    }
  | {
      type: "needs_answer";
      workers: WorkerSummary[];
    }
  | {
      type: "timeout_wait";
      active: WorkerSummary[];
    }
  | {
      type: "idle";
    };
