import { beforeEach, expect, it, vi } from "vitest";
import { createHostFindOperations } from "./host-operations";

const questions = vi.hoisted((): unknown[] => []);
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => ({
      searchAgentTimeline: async (question: unknown) => questions.push(question),
    }),
  }),
}));
beforeEach(() => {
  questions.length = 0;
});

it("asks the host for accented words only when the search takes them", async () => {
  const { search } = createHostFindOperations("host", "agent");
  await search({ text: "duoc", anyAccent: true }, 7);
  await search({ text: "duoc", anyAccent: false });
  expect(questions).toEqual([
    { agentId: "agent", query: "duoc", cursor: 7, anyAccent: true },
    { agentId: "agent", query: "duoc", cursor: undefined },
  ]);
});
