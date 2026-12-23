import test from "node:test";
import assert from "node:assert/strict";
import { renderTemplate } from "../src/templates.js";

test("renderTemplate replaces placeholders", () => {
  assert.equal(renderTemplate("Hello {{name}}", { name: "Ada" }), "Hello Ada");
});
