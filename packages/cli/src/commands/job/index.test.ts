import { afterEach, describe, expect, it, vi } from "vitest";
import { createJobCommand } from "./index.js";

class ExitCalled extends Error {}

afterEach(() => {
  vi.restoreAllMocks();
});

async function runJob(argv: string[]): Promise<string> {
  const written: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    written.push(String(chunk));
    return true;
  });
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new ExitCalled();
  });
  await expect(createJobCommand().parseAsync(argv, { from: "user" })).rejects.toBeInstanceOf(
    ExitCalled,
  );
  return written.join("");
}

describe("job command errors", () => {
  it("prints a bad --status once, with no stack trace", async () => {
    const stderr = await runJob(["end", "job-1", "--status", "nope"]);

    expect(stderr.match(/--status must be ok or failed/g)).toHaveLength(1);
    expect(stderr).not.toMatch(/\n\s+at /);
  });
});
