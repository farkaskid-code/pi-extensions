export function enrichMetrics<T extends { latencyMs: number; retries: number }>(record: T) {
  const penalty = record.retries * 15;
  const score = Math.max(0, 100 - Math.floor(record.latencyMs / 50) - penalty);
  const { latencyMs: _l, retries: _r, ...rest } = record;
  return {
    ...rest,
    score,
    grade: score >= 80 ? ("A" as const) : ("B" as const),
  };
}
