// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useCreationIdentity } from "./use-creation-identity";

describe("useCreationIdentity", () => {
  it("gives the screen new ids after a refusal, so Send again is a fresh try", () => {
    const { result } = renderHook(() => useCreationIdentity(undefined));
    const first = result.current.identity;

    act(() => result.current.renew());

    expect(result.current.identity.draftId).not.toBe(first.draftId);
    expect(result.current.identity.worktreeSlug).not.toBe(first.worktreeSlug);
  });

  it("keeps the draft id a forked draft came with, which also finds its setup", () => {
    const { result } = renderHook(() => useCreationIdentity("draft_forked"));
    const first = result.current.identity;

    act(() => result.current.renew());

    expect(result.current.identity.draftId).toBe("draft_forked");
    expect(result.current.identity.worktreeSlug).not.toBe(first.worktreeSlug);
  });
});
