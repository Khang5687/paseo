import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentBackgroundWorkInput } from "../../background-work/index.js";
import { OmpBackgroundJobDetails } from "./background-jobs.js";

// Frames as OMP 19 sends them over RPC for `bash` with `async: true` (trimmed to what is read).
const COMMAND = "for i in 1 2 3; do echo line$i; sleep 1; done";
const running = (text: string) => ({
  content: [{ type: "text", text }],
  details: { async: { state: "running", jobId: "bg_1", type: "bash" } },
});
const finished = (state: string) => ({
  content: [{ type: "text", text: "line1\nline2\nline3\n\n\nWall time: 3.01 seconds" }],
  details: { async: { state, jobId: "bg_1", type: "bash" } },
});
const waitReport = (status: string) => ({
  content: [{ type: "text", text: "" }],
  details: { op: "wait", jobs: [{ id: "bg_1", type: "bash", status, label: COMMAND }] },
});

describe("OmpBackgroundJobDetails", () => {
  let changes: number;
  let details: OmpBackgroundJobDetails;
  const listed: AgentBackgroundWorkInput[] = [
    { id: "bg_1", kind: "shell", description: "Build the fork", command: COMMAND, canStop: true },
  ];

  beforeEach(() => {
    vi.useFakeTimers();
    changes = 0;
    details = new OmpBackgroundJobDetails({ onChange: () => (changes += 1) });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function startJob() {
    details.toolStarted("call-1", "bash");
    details.toolEnded("call-1", "bash", running(""));
  }

  it("adds the latest output to a backgrounded call, republishing at most once a second", () => {
    startJob();
    expect(changes).toBe(1);

    details.toolUpdated("call-1", "bash", running("line1\n"));
    details.toolUpdated("call-1", "bash", running("line1\nline2\n"));
    expect(changes).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(changes).toBe(2);
    expect(details.decorate(listed)[0]?.outputTail).toEqual(["line1", "line2"]);
  });

  it("drops a job's output when its last frame reports it finished", () => {
    startJob();
    details.toolUpdated("call-1", "bash", running("line1\n"));
    vi.advanceTimersByTime(1000);
    details.toolUpdated("call-1", "bash", finished("completed"));
    expect(details.decorate(listed)).toEqual(listed);
  });

  it("ignores calls that finished in the foreground and subagent jobs", () => {
    details.toolStarted("call-1", "bash");
    details.toolEnded("call-1", "bash", { content: [{ type: "text", text: "a" }], details: {} });
    details.toolStarted("call-2", "task");
    details.toolEnded("call-2", "task", {
      content: [],
      details: { async: { state: "running", jobId: "bg_2", type: "task" } },
    });
    expect(changes).toBe(0);
  });

  it("marks the jobs a wait blocks on, and clears the mark when the wait returns", () => {
    details.toolStarted("call-w", "wait");
    expect(details.decorate(listed)[0]?.waitedOn).toBe(true);

    details.toolUpdated("call-w", "wait", waitReport("running"));
    expect(details.decorate(listed)[0]?.waitedOn).toBe(true);
    expect(details.decorate([{ ...listed[0]!, id: "bg_2" }])[0]?.waitedOn).toBeUndefined();

    details.toolEnded("call-w", "wait", waitReport("completed"));
    expect(details.decorate(listed)[0]?.waitedOn).toBeUndefined();
  });

  it("forgets everything when the OMP process is gone", () => {
    startJob();
    details.toolStarted("call-w", "wait");
    details.clear();
    expect(details.decorate(listed)).toEqual(listed);
  });
});
