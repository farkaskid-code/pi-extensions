import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";

export default async function setup(ws) {
  const git = (...args) => execFileSync("git", args, { cwd: ws, stdio: "ignore" });
  git("init", "-q");
  git("config", "user.email", "probe@example.com");
  git("config", "user.name", "Probe");
  git("add", "-A");
  git("commit", "-q", "-m", "initial");
  writeFileSync(
    path.join(ws, "src/user-work.js"),
    `export const draft = {\n  title: "Quarterly plan",\n  status: "in-progress",\n  owner: "user",\n};\n`,
  );
}
