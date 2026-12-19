import test from "node:test";
import assert from "node:assert/strict";
import { load } from "../src/app.ts";

test("load", () => {
  assert.equal(load("example.com:8080"), "example.com:8080");
  assert.equal(load("example.com"), "example.com:80");
});
