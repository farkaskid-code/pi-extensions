#!/usr/bin/env node
import { runCli } from "../src/cli/commands.js";

try {
  runCli(process.argv.slice(2));
} catch (error) {
  console.error(`Error: ${error.message}`);
  process.exit(1);
}
