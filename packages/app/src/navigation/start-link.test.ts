import { expect, it } from "vitest";
import { createStartLink } from "./start-link";

const ROOT = "paseo:///";
const LINK = "paseo://h/server-1/agent/agent-1";

it("starts with the link he tapped when Android had shut the app", () => {
  expect(createStartLink(() => LINK)(ROOT)).toBe(LINK);
});

it("starts as asked when no link was tapped", () => {
  expect(createStartLink(() => null)(ROOT)).toBe(ROOT);
});

it("does not open an old link again when Back closed the app and he opens it from his home screen", () => {
  let latest: string | null = null;
  const startLink = createStartLink(() => latest);
  startLink(ROOT);
  latest = LINK;
  expect(startLink(ROOT)).toBe(ROOT);
});
