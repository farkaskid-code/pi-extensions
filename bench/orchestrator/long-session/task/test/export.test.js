import test from "node:test";
import assert from "node:assert/strict";
import { toCsv } from "../src/export.js";

test("toCsv writes a simple header and row", () => {
  const csv = toCsv([
    { id: "a", title: "Alpha", url: "https://alpha.example", tags: ["work"], status: "active" },
  ]);
  assert.equal(csv, "id,title,url,tags,status\na,Alpha,https://alpha.example,work,active\n");
});
