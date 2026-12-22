export function parseArgs(argv) {
  const args = [...argv];
  let dataFile;
  const dataIndex = args.indexOf("--data");
  if (dataIndex >= 0) {
    dataFile = args[dataIndex + 1];
    args.splice(dataIndex, 2);
  }
  return { dataFile, args };
}

export function takeOption(args, name) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  args.splice(index, 2);
  return value;
}

export function parseTags(value) {
  if (value === undefined) return undefined;
  return String(value)
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
}
