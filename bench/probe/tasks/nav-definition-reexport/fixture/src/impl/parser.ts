export interface Config {
  host: string;
  port: number;
}

export function parseConfig(input: string): Config {
  const [host, port] = input.split(":");
  return { host: host ?? "localhost", port: Number(port ?? 80) };
}
