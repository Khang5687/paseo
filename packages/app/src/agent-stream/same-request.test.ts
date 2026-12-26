import { expect, it } from "vitest";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import { isSameRequest } from "./same-request";

function request(input?: AgentPermissionRequest["input"]): AgentPermissionRequest {
  return {
    id: "permission-1",
    provider: "claude",
    name: "tool",
    kind: "tool",
    title: "Run",
    input,
  };
}

it("knows its request again when the host left the empty objects out", () => {
  expect(isSameRequest(request({}), request())).toBe(true);
  expect(isSameRequest(request({ tool: "shot", arguments: {} }), request({ tool: "shot" }))).toBe(
    true,
  );
  expect(
    isSameRequest(
      request({ steps: [{ run: "ls", env: {} }, {}] }),
      request({ steps: [{ run: "ls" }] }),
    ),
  ).toBe(true);
});

it("tells another command under the same id apart", () => {
  expect(isSameRequest(request({ command: "ls" }), request({ command: "rm" }))).toBe(false);
  expect(isSameRequest(request({ command: "ls" }), request())).toBe(false);
  expect(isSameRequest(request({ files: [] }), request({ files: ["a"] }))).toBe(false);
});
