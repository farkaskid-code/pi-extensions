import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export default async function setup(ws) {
  const dir = path.join(ws, "src/features");
  await mkdir(dir, { recursive: true });
  for (let i = 0; i < 60; i++) {
    const n = String(i).padStart(2, "0");
    let content;
    if (i % 3 === 0) {
      content = `import { fmt } from "../index.js";\n\nexport function price${n}(cents) {\n  return fmt(cents);\n}\n`;
    } else if (i % 3 === 1) {
      content = `import { formatMoney } from "../core/money.js";\n\nexport function price${n}(cents) {\n  return formatMoney(cents);\n}\n`;
    } else {
      content = `import { formatMoney as format } from "../core/money.js";\n\nexport function price${n}(cents) {\n  return format(cents);\n}\n`;
    }
    await writeFile(path.join(dir, `feature${n}.js`), content);
  }
}
