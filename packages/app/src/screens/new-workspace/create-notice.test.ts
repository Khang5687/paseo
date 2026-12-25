import type { AgentModelDefinition, ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import {
  assert as assertProperty,
  boolean,
  constantFrom,
  option,
  property,
  record,
  subarray,
} from "fast-check";
import { expect, it } from "vitest";
import { resolveCreateNotice, type CreateNoticeInput } from "./create-notice";

const MODELS = ["opus", "sonnet", "haiku"];

function model(id: string): AgentModelDefinition {
  return { provider: "claude", id, label: `Claude ${id}`, isDefault: id === "opus" };
}

function form(input: Partial<CreateNoticeInput> & { offered?: readonly string[] }) {
  const { offered = MODELS, ...rest } = input;
  const entry: ProviderSnapshotEntry = {
    provider: "claude",
    label: "Claude Code",
    status: "ready",
    enabled: true,
  };
  return resolveCreateNotice({
    isPending: false,
    isConnected: true,
    provider: "claude",
    entries: [entry],
    models: offered.map(model),
    usedModelId: offered[0] ?? "",
    lastModelId: null,
    ...rest,
  });
}

const connections = record({ isPending: boolean(), isConnected: boolean() });

it("rule: Create pressed while the host is away says the chat waits for it", () => {
  assertProperty(
    property(connections, option(constantFrom(...MODELS)), ({ isPending, isConnected }, last) => {
      const notice = form({ isPending, isConnected, lastModelId: last });
      expect(notice?.kind === "waitsForHost").toBe(isPending && !isConnected);
    }),
  );
});

const statuses = constantFrom<ProviderSnapshotEntry["status"] | "gone">(
  "ready",
  "loading",
  "error",
  "unavailable",
  "gone",
);

it("rule: a model or a program that is gone says so before Create", () => {
  assertProperty(
    property(
      subarray(MODELS, { minLength: 1 }),
      constantFrom(...MODELS),
      statuses,
      (offered, lastModelId, status) => {
        // The form takes his last model while it is offered, else the first one that is.
        const usedModelId = offered.includes(lastModelId) ? lastModelId : offered[0]!;
        const others = { provider: "codex", status: "ready", enabled: true } as const;
        const claude = { provider: "claude", label: "Claude Code", enabled: true } as const;
        const entries = status === "gone" ? [others] : [others, { ...claude, status }];
        const notice = form({ offered, lastModelId, usedModelId, entries });
        if (status === "gone" || status === "unavailable") {
          expect(notice?.kind).toBe("providerGone");
        } else if (offered.includes(lastModelId)) {
          expect(notice).toBeNull();
        } else {
          const used = `Claude ${usedModelId}`;
          expect(notice).toEqual({ kind: "modelGone", model: lastModelId, used });
        }
      },
    ),
  );
});

it("names the model that is gone and the one that takes its place", () => {
  expect(form({ lastModelId: "opus-4", usedModelId: "opus" })).toEqual({
    kind: "modelGone",
    model: "opus-4",
    used: "Claude opus",
  });
  expect(form({ entries: [] })).toBeNull();
  expect(form({ lastModelId: "default" })).toBeNull();
});
