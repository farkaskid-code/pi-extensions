export interface RawAuditInput {
  id: string;
  actor: string;
  latencyMs: number;
  retries: number;
}

export function normalizeRecord<T extends RawAuditInput>(input: T) {
  return {
    auditId: input.id.trim(),
    actor: input.actor.toLowerCase(),
    latencyMs: Math.max(0, input.latencyMs),
    retries: Math.max(0, input.retries),
    normalizedAt: "2026-01-01T00:00:00Z",
  };
}
