import { readFileSync } from "node:fs";
import { parseArgs } from "./args.js";
import { formatItems } from "./format.js";

const { positional } = parseArgs(process.argv.slice(2));
const file = positional[0];
if (!file) {
  console.error("usage: cli.js <file>");
  process.exit(1);
}
const items = JSON.parse(readFileSync(file, "utf8"));
process.stdout.write(formatItems(items));
