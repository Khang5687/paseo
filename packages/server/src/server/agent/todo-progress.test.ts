import { describe, expect, it } from "vitest";
import { todoProgressOf } from "./todo-progress.js";

describe("todoProgressOf", () => {
  it("counts done items of the agent's to-do list", () => {
    const items = [
      { text: "Read the brief", completed: true },
      { text: "Protocol", completed: false, status: "completed" as const },
      { text: "Server", completed: true },
      { text: "App", completed: false, status: "in_progress" as const },
      { text: "Tests", completed: false },
      { text: "Docs", completed: false, status: "pending" as const },
      { text: "PR", completed: false },
    ];
    expect(todoProgressOf(items)).toEqual({ completed: 3, total: 7 });
  });

  it("is absent for an empty list", () => {
    expect(todoProgressOf([])).toBeUndefined();
  });
});
