export async function withRetry(
  fn,
  { retries = 3, baseDelayMs = 10, shouldRetry = () => true } = {},
) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (attempt < retries) continue;
      throw error;
    }
  }
  throw lastError;
}
