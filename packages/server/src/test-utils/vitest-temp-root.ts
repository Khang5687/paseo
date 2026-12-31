import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// Tests, test daemons and fake providers leave homes and repos in the temp folder. A whole run
// gets one folder of its own, removed when the run ends.
export default function setup(): () => void {
  // Short: daemon socket paths sit below it.
  const runTmp = mkdtempSync(path.join(os.tmpdir(), "pvt-"));
  // Test processes start after this and inherit it. POSIX reads TMPDIR, Windows TEMP and TMP.
  process.env.TMPDIR = runTmp;
  process.env.TEMP = runTmp;
  process.env.TMP = runTmp;
  return () => rmSync(runTmp, { recursive: true, force: true, maxRetries: 10 });
}
