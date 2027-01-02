import type { AgentModelDefinition } from "@getpaseo/protocol/agent-types";
import { describe, expect, it } from "vitest";
import {
  findModelByReference,
  formatModelIdAsName,
  formatShortModelLabel,
  isSameModel,
} from "./model-catalog";

describe("findModelByReference", () => {
  it("prefers an exact model id over another model's alias", () => {
    const models: AgentModelDefinition[] = [
      {
        provider: "claude",
        id: "canonical-model",
        label: "Canonical model",
        aliases: ["gateway-model"],
      },
      {
        provider: "claude",
        id: "gateway-model",
        label: "Exact gateway model",
      },
    ];

    expect(findModelByReference(models, "gateway-model")?.label).toBe("Exact gateway model");
  });
});

describe("isSameModel", () => {
  const models: AgentModelDefinition[] = [
    { provider: "claude", id: "claude-opus-5-6", label: "Opus 5.6", aliases: ["gateway-opus"] },
    { provider: "claude", id: "claude-opus-5-5", label: "Opus 5.5" },
  ];

  it.each([
    ["the same id", "claude-opus-5-6", "claude-opus-5-6"],
    ["an alias in the list", "claude-opus-5-6", "gateway-opus"],
    ["a release date", "claude-opus-5-6", "claude-opus-5-6-20261101"],
    ["a context window", "claude-opus-5-6[1m]", "claude-opus-5-6"],
    ["a thinking level", "anthropic/claude-opus-5-6:high", "anthropic/claude-opus-5-6"],
    ["the provider in front", "claude-opus-5-6", "anthropic/claude-opus-5-6"],
    ["a family name", "opus", "claude-opus-5-6"],
  ])("sees through %s", (_name, chosen, running) => {
    expect(isSameModel(models, chosen, running)).toBe(true);
  });

  it.each([
    ["another model", "claude-opus-5-6", "mistral/devstral-medium-latest"],
    ["another version", "claude-opus-5-6", "claude-opus-5-5"],
    ["another version the list lacks", "claude-opus-5-6", "claude-opus-5-4"],
    ["another family", "opus", "claude-sonnet-5-5"],
    ["the same name from another provider", "openrouter/kimi-k3.1", "moonshot/kimi-k3.1"],
  ])("tells %s apart", (_name, chosen, running) => {
    expect(isSameModel(models, chosen, running)).toBe(false);
  });
});

describe("formatModelIdAsName", () => {
  it.each([
    ["mistral/devstral-medium-latest", "Devstral Medium"],
    ["anthropic/claude-opus-5-6", "Opus 5.6"],
    ["claude-sonnet-4-6-20260101", "Sonnet 4.6"],
    ["claude-opus-5-6[1m]", "Opus 5.6 [1m]"],
    ["gpt-6.1-sol", "GPT-6.1 Sol"],
    ["openrouter/moonshotai/kimi-k3.1-pro", "Kimi K3.1 Pro"],
    ["opus", "Opus"],
    ["My own model", "My own model"],
  ])("names %s as %s", (modelId, name) => {
    expect(formatModelIdAsName(modelId)).toBe(name);
  });
});

describe("formatShortModelLabel", () => {
  it("keeps plain model names intact with no prefix", () => {
    expect(formatShortModelLabel("Claude Opus 4.6")).toEqual({
      prefix: null,
      name: "Claude Opus 4.6",
    });
  });

  it("splits slash-qualified router model ids into prefix and short name", () => {
    expect(formatShortModelLabel("openrouter/moonshotai/kimi-k3.1-pro")).toEqual({
      prefix: "openrouter/moonshotai/",
      name: "kimi-k3.1-pro",
    });
  });

  it("ignores leading or trailing slashes", () => {
    expect(formatShortModelLabel("/leading")).toEqual({ prefix: null, name: "/leading" });
    expect(formatShortModelLabel("trailing/")).toEqual({ prefix: null, name: "trailing/" });
  });
});
