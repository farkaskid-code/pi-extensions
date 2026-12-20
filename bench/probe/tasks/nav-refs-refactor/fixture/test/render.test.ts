import test from "node:test";
import assert from "node:assert/strict";
import { renderHome } from "../src/pages/home.ts";
import { renderAbout } from "../src/pages/about.ts";
import { renderBlog } from "../src/pages/blog.ts";
import { renderDocs } from "../src/pages/docs.ts";

test("pages render", () => {
  assert.equal(renderHome("x"), '<p>x</p>{"text":"x"}');
  assert.equal(renderAbout("x"), '<p>x</p>{"text":"x"}');
  assert.equal(renderBlog("x"), "<p>x</p>x");
  assert.equal(renderDocs("x"), "<p>x</p>**x**<doc>x</doc>");
});
