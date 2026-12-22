import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readImportFile } from "../src/import.js";

test("reads an import file inside the data directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "bookmarks-import-"));
  const file = join(dir, "import.json");
  writeFileSync(
    file,
    JSON.stringify({
      version: 2,
      bookmarks: [{ id: "b1", title: "Imported", url: "https://imported.example", tags: [], status: "active" }],
    }),
    "utf8",
  );
  const bookmarks = readImportFile(dir, "import.json");
  assert.equal(bookmarks.length, 1);
  assert.equal(bookmarks[0].title, "Imported");
});
