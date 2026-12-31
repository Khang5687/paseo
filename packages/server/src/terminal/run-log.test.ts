import { readdir, readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTempDir, removeTempDir } from "../test-utils/temp-dir.js";
import { extractRunOutput, MAX_RUN_LOGS, saveRunLog } from "./run-log.js";

const NONCE = "paseo-run-abc123";

describe("extractRunOutput", () => {
  it("returns only this run's lines, between its start and exit lines", () => {
    const lines = [
      "$ : paseo-run-old; setopt interactive_comments 2>/dev/null",
      "[start 100] paseo-run-old",
      "old output",
      "[exit 0 101] paseo-run-old",
      `$ : ${NONCE}; setopt interactive_comments 2>/dev/null`,
      `> { printf '[start %s] %s\\n' "$(date +%s)" ${NONCE}`,
      `[start 200] ${NONCE}`,
      "first",
      "second",
      "",
      `[exit 3 205] ${NONCE}`,
      "$ ",
    ];
    expect(extractRunOutput(lines, NONCE)).toEqual(["first", "second"]);
  });

  it("keeps the lines from the top when the start line scrolled away", () => {
    expect(extractRunOutput(["a", "b", `[exit 0 1] ${NONCE}`], NONCE)).toEqual(["a", "b"]);
  });
});

describe("saveRunLog", () => {
  let dir: string | null = null;
  afterEach(async () => {
    if (dir) await removeTempDir(dir);
    dir = null;
  });

  it("writes a .log file with a safe name and keeps only the newest logs", async () => {
    dir = await createTempDir("run-log-");
    for (let index = 0; index < MAX_RUN_LOGS; index += 1) {
      const path = join(dir, `old-${index}.log`);
      await writeFile(path, "old");
      await utimes(path, 1000 + index, 1000 + index);
    }
    const path = await saveRunLog({ dir, name: "C4/../1", nonce: NONCE, lines: ["out"] });
    expect(path).toBe(join(dir, `C4_1-${NONCE}.log`));
    expect(await readFile(path, "utf8")).toBe("out\n");
    const names = await readdir(dir);
    expect(names).toHaveLength(MAX_RUN_LOGS);
    expect(names).not.toContain("old-0.log");
    expect(names).toContain("old-1.log");
  });
});
