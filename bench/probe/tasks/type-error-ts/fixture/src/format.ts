export function firstWord(input: string): string {
  const words = input.trim().split(/\s+/);
  return words[0];
}
