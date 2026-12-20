export class JsonRenderer {
  render(input: string): string {
    return JSON.stringify({ text: input });
  }
}
