// Lab only. Makes every spec look for painted patches while it runs.
import { readFileSync, writeFileSync } from "node:fs";
const file = "packages/app/e2e/support/fixtures.ts";
let code = readFileSync(file, "utf8");
code = `import { audit } from "./audit";\n${code}`;
const before = "  await provide();\n\n  if (entries.length > 0";
if (!code.includes(before)) throw new Error("fixtures.ts changed");
code = code.replace(before, "  const stopAudit = audit(page, testInfo);\n  await provide().finally(stopAudit);\n\n  if (entries.length > 0");
writeFileSync(file, code);
