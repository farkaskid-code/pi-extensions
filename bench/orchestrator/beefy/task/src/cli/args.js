export function parseArgs(argv) {
  const args = [...argv];
  let dataPath;
  const rest = [];
  while (args.length > 0) {
    const arg = args.shift();
    if (arg === "--data") dataPath = args.shift();
    else rest.push(arg);
  }
  return { dataPath, rest };
}

export function parseFlags(args, valueFlags) {
  const flags = {};
  const positional = [];
  const valueSet = new Set(valueFlags);
  while (args.length > 0) {
    const arg = args.shift();
    if (valueSet.has(arg)) flags[arg.slice(2)] = args.shift() ?? "";
    else positional.push(arg);
  }
  return { flags, positional };
}
