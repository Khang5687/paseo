import { array, assert as assertProperty, asyncProperty, constantFrom } from "fast-check";
import { act } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";
import { seedHosts, type SeededHost } from "@/test/seed-hosts";
import { SpendScreen } from "./spend-screen";

const NOTHING_SPENT = { chats: [], unknownToday: 0, unknownWeek: 0, error: null };
const SPENT = {
  ...NOTHING_SPENT,
  chats: [
    {
      agentId: "agent-1",
      title: "Fix the build",
      workspaceId: null,
      projectId: "paseo",
      projectName: "paseo",
      archived: false,
      todayUsd: 3,
      weekUsd: 3,
    },
  ],
};

/** The ways a computer he knows can stand with its spend. */
const COMPUTER = {
  "not connected": null,
  "too old to count": { client: {}, features: {} },
  "answers with an error": {
    client: { getSpendReport: () => Promise.reject(new Error("no")) },
    features: { spend: true },
  },
  "counted nothing": {
    client: { getSpendReport: async () => ({ requestId: "r", ...NOTHING_SPENT }) },
    features: { spend: true },
  },
  "counted some": {
    client: { getSpendReport: async () => ({ requestId: "r", ...SPENT }) },
    features: { spend: true },
  },
} as const satisfies Record<string, SeededHost["online"]>;
type Computer = keyof typeof COMPUTER;

beforeEach(() => page.viewport(390, 844));
afterEach(() => {
  unmountFromApp();
  seedHosts([]);
});

async function openSpend(computers: readonly Computer[]): Promise<string> {
  seedHosts(
    computers.map((state, index) => ({
      serverId: `srv-${index}`,
      label: `computer-${index}`,
      online: COMPUTER[state],
    })),
  );
  const queryClient = await mountInApp(<SpendScreen />);
  await expect.poll(() => queryClient.isFetching()).toBe(0);
  // The page draws an answer one task after it arrives.
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
  return find("spend-screen")?.textContent ?? "";
}

it("rule: Spend says nothing was spent only when a computer counted, and names the ones it cannot reach", async () => {
  await assertProperty(
    asyncProperty(
      array(constantFrom(...(Object.keys(COMPUTER) as Computer[])), { maxLength: 4 }),
      async (computers) => {
        const text = await openSpend(computers);
        const counted = computers.some((state) => state.startsWith("counted"));
        const spent = computers.includes("counted some");
        expect(text.includes("Nothing spent today")).toBe(counted && !spent);
        expect(text.includes("$0")).toBe(counted && !spent);
        expect(text.includes("what you spent is not known")).toBe(!counted);
        computers.forEach((state, index) => {
          if (state.startsWith("counted")) return;
          expect(text).toContain(`computer-${index}`);
        });
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("does not say nothing was spent while the only computer is not connected", async () => {
  const text = await openSpend(["not connected"]);
  expect(text).toContain("No computer has answered yet, so what you spent is not known.");
  expect(text).toContain("Not connected, so not counted: computer-0");
  expect(text).not.toContain("Nothing spent today");
});
