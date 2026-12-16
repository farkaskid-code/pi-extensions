import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export default async function setup(ws) {
  const dir = path.join(ws, "src/features");
  await mkdir(dir, { recursive: true });
  for (let i = 0; i < 120; i++) {
    const n = String(i).padStart(3, "0");
    let content;
    if (i % 3 === 0) {
      content = `import { fmt } from "../index.js";\n\nexport function price${n}(cents) {\n  return fmt(cents);\n}\n`;
    } else if (i % 3 === 1) {
      content = `import { formatPrice } from "../core/format.js";\n\nexport function price${n}(cents) {\n  return formatPrice(cents);\n}\n`;
    } else {
      content = `import { formatPrice as format } from "../core/format.js";\n\nexport function price${n}(cents) {\n  return format(cents);\n}\n`;
    }
    await writeFile(path.join(dir, `feature${n}.js`), content);
  }
}
