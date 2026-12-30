import { describe, expect, it } from "vitest";
import {
  availableComparison,
  resolveWorkingDiffComparisonFromState,
  selectWorkingDiffComparisonInState,
  type WorkingDiffComparisonState,
  workingDiffComparisonKey,
} from "./state";

const checkout = { serverId: "server-1", workspaceId: "workspace-1", cwd: "/repo" };

function emptyState(): WorkingDiffComparisonState {
  return { overrides: {} };
}

describe("working diff comparison", () => {
  it("scopes selection to the workspace checkout rather than a panel", () => {
    expect(workingDiffComparisonKey(checkout)).toBe(
      "working-diff:server=server-1:workspace=workspace-1",
    );
    expect(workingDiffComparisonKey({ ...checkout, workspaceId: "workspace-2" })).not.toBe(
      workingDiffComparisonKey(checkout),
    );
    expect(workingDiffComparisonKey({ ...checkout, workspaceId: null, cwd: "/repo/" })).toBe(
      "working-diff:server=server-1:cwd=%2Frepo",
    );
    expect(workingDiffComparisonKey({ ...checkout, workspaceId: null, cwd: "f:\\repo" })).toBe(
      workingDiffComparisonKey({ ...checkout, workspaceId: null, cwd: "F:/repo/" }),
    );
    expect(workingDiffComparisonKey({ ...checkout, workspaceId: null, cwd: "c:\\" })).toBe(
      "working-diff:server=server-1:cwd=C%3A%2F",
    );
  });

  it.each([true, false])("defaults to All changes when checkout dirtiness is %s", (isDirty) => {
    const status = { ...checkout, isDirty };
    expect(resolveWorkingDiffComparisonFromState(emptyState(), status)).toBe("all");
  });

  it("shows uncommitted changes where All changes has no base to compare with", () => {
    const noCommits = { isGit: true, baseRef: undefined };
    expect(availableComparison("all", noCommits)).toBe("uncommitted");
    expect(availableComparison("all", { isGit: true, baseRef: "main" })).toBe("all");
    expect(availableComparison("all", { isGit: false, baseRef: undefined })).toBe("all");
  });

  it.each(["all", "base", "uncommitted"] as const)(
    "keeps the selected %s comparison",
    (comparison) => {
      const selected = selectWorkingDiffComparisonInState(emptyState(), {
        ...checkout,
        comparison,
      });
      expect(resolveWorkingDiffComparisonFromState(selected, checkout)).toBe(comparison);
      expect(
        resolveWorkingDiffComparisonFromState(selected, { ...checkout, workspaceId: "other" }),
      ).toBe("all");
    },
  );
});
