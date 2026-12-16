import { symlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export default async function setup(ws) {
  const repo = path.resolve(here, "../../../..");
  await symlink(path.join(repo, "node_modules"), path.join(ws, "node_modules"), "dir");
}
