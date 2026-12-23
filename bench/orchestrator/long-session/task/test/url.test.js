import test from "node:test";
import assert from "node:assert/strict";
import { parseUrl, normalizeUrl } from "../src/url.js";

test("parseUrl and normalizeUrl handle a simple URL", () => {
  const url = parseUrl("https://example.com/path");
  assert.equal(url.hostname, "example.com");
  assert.equal(normalizeUrl("https://example.com/path"), "https://example.com/path");
});
