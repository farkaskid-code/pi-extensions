export function wrapEnvelope<T extends { auditId: string }>(inner: T, version: number) {
  const { auditId, ...body } = inner;
  return {
    auditId,
    version,
    checksum: `${auditId}:${version}`,
    payload: body,
  };
}
