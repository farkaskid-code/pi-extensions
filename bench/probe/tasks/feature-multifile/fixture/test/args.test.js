import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../src/args.js";

test("parses flags and positional", () => {
  const { flags, positional } = parseArgs(["--json", "file.json"]);
  assert.equal(flags.has("json"), true);
  assert.deepEqual(positional, ["file.json"]);
});
