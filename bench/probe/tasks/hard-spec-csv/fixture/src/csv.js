export function parseCsv(text) {
  if (text === "") return [];
  return text.replace(/\r\n/g, "\n").split("\n").map((line) => line.split(","));
}
