/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useChatFindTitleAction } from "./reach";

const target = vi.hoisted(() => ({ supportsHeaderTitleAction: true }));

vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => true,
}));
vi.mock("@/constants/presentation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/presentation")>()),
  get supportsHeaderTitleAction() {
    return target.supportsHeaderTitleAction;
  },
}));

const CHAT = { serverId: "host", agentId: "agent" };

it.each([
  { app: "a browser", supportsHeaderTitleAction: true },
  { app: "GPUI", supportsHeaderTitleAction: false },
])("in a narrow window of $app, find from the title: $supportsHeaderTitleAction", (input) => {
  target.supportsHeaderTitleAction = input.supportsHeaderTitleAction;
  const { result } = renderHook(() => useChatFindTitleAction(CHAT));
  expect(result.current !== null).toBe(input.supportsHeaderTitleAction);
});
