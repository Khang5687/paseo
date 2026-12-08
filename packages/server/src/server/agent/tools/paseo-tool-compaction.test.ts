import { describe, expect, it } from "vitest";

import { TOOL_COMPACTORS, omitEmpty } from "./paseo-tool-compaction.js";

function compact(tool: string, structured: Record<string, unknown>, input: unknown = {}) {
  const compactor = TOOL_COMPACTORS[tool];
  if (!compactor) throw new Error(`no compactor for ${tool}`);
  return compactor(structured, input);
}

describe("omitEmpty", () => {
  it("drops null, undefined, empty and false values but keeps zero", () => {
    expect(
      omitEmpty({ a: null, b: undefined, c: "", d: [], e: {}, f: false, g: 0, h: "x", i: true }),
    ).toEqual({ g: 0, h: "x", i: true });
  });
});

describe("tool compactors", () => {
  it("keeps unrelated top-level keys such as serverId", () => {
    const result = compact("get_agent_status", {
      serverId: "remote",
      snapshot: { id: "a", title: "T", status: "idle", labels: {} },
    });
    expect(result).toEqual({
      serverId: "remote",
      snapshot: { id: "a", title: "T", status: "idle", labelCount: 0 },
    });
  });

  it("lists models as id and distinct label, but returns a requested model untouched", () => {
    const models = [
      {
        provider: "codex",
        id: "gpt-5.4",
        label: "GPT 5.4",
        isDefault: true,
        thinkingOptions: [{ id: "high", label: "High" }],
      },
      { provider: "codex", id: "same", label: "same", metadata: { big: true } },
    ];
    expect(compact("list_models", { provider: "codex", models })).toEqual({
      provider: "codex",
      models: [{ id: "gpt-5.4", label: "GPT 5.4", isDefault: true }, { id: "same" }],
    });
    expect(compact("list_models", { provider: "codex", models }, { model: "gpt-5.4" })).toEqual({
      provider: "codex",
      models,
    });
  });

  it("hoists a shared terminal cwd only when scoped to one directory", () => {
    const terminals = [
      { id: "t1", name: "dev", cwd: "/repo" },
      { id: "t2", name: "", cwd: "/repo" },
    ];
    expect(compact("list_terminals", { terminals })).toEqual({
      cwd: "/repo",
      terminals: [{ id: "t1", name: "dev" }, { id: "t2" }],
    });
    expect(compact("list_terminals", { terminals }, { all: true })).toEqual({
      terminals: [
        { id: "t1", name: "dev", cwd: "/repo" },
        { id: "t2", cwd: "/repo" },
      ],
    });
  });

  it("previews long schedule prompts and drops null schedule fields", () => {
    const result = compact("list_schedules", {
      schedules: [
        {
          id: "s1",
          name: null,
          status: "active",
          prompt: "x".repeat(300),
          cadence: { type: "every", everyMs: 60000 },
          target: { type: "new-agent", config: { provider: "codex", cwd: "/repo", title: "t" } },
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          nextRunAt: "2026-01-02T00:00:00.000Z",
          lastRunAt: null,
          pausedAt: null,
          expiresAt: null,
          maxRuns: null,
        },
      ],
    });
    expect(result).toEqual({
      schedules: [
        {
          id: "s1",
          status: "active",
          cadence: { type: "every", everyMs: 60000 },
          promptPreview: `${"x".repeat(100)}…`,
          provider: "codex",
          cwd: "/repo",
          nextRunAt: "2026-01-02T00:00:00.000Z",
        },
      ],
    });
  });
});
