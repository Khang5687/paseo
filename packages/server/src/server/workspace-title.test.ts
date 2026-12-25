import {
  array,
  assert as assertProperty,
  boolean,
  constantFrom,
  property,
  record,
} from "fast-check";
import { expect, test } from "vitest";
import { createPersistedWorkspaceRecord } from "./workspace-registry.js";
import { withWorkspaceTitle } from "./workspace-title.js";

interface Rename {
  /** "Rename chat" on the row's one chat; else "Rename workspace". */
  chat: boolean;
  name: string;
}

/** The name on the row after the renames, for a row that starts with a generated name. */
function rowNameAfter(renames: readonly Rename[]): string | null {
  const start = createPersistedWorkspaceRecord({
    workspaceId: "ws",
    projectId: "prj",
    cwd: "/repo",
    kind: "local_checkout",
    displayName: "main",
    title: "Fix the login page",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
  return renames.reduce(
    (row, { chat, name }) =>
      withWorkspaceTitle(row, {
        title: name,
        followsChat: chat,
        updatedAt: "2026-12-25T00:00:00.000Z",
      }),
    start,
  ).title;
}

const renames = array(
  record({ chat: boolean(), name: constantFrom("Taxes", "Trip", "Pay invoices") }),
  { minLength: 1, maxLength: 6 },
);

test("rule: a name he gives a row stays when he renames its chat, and a row he never named follows the chat", () => {
  assertProperty(
    property(renames, (steps) => {
      const own = steps.findLast(({ chat }) => !chat);
      expect(rowNameAfter(steps)).toBe((own ?? steps.at(-1)!).name);
    }),
  );
});

test("keeps Taxes, and follows the chat again once he clears that name", () => {
  const taxes = { chat: false, name: "Taxes" };
  const chat = { chat: true, name: "Pay invoices" };
  expect(rowNameAfter([taxes, chat])).toBe("Taxes");
  expect(rowNameAfter([taxes, { chat: false, name: " " }])).toBeNull();
  expect(rowNameAfter([taxes, { chat: false, name: " " }, chat])).toBe("Pay invoices");
});
