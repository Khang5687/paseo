import { describe, expect, it } from "vitest";
import {
  getFeatureHighlightColor,
  getAgentControlHintKey,
  normalizeModelId,
  resolveAgentModelSelection,
  shortModelLabel,
} from "./utils";

describe("getAgentControlHintKey", () => {
  it("returns translation keys for each editable agent control hint", () => {
    expect(getAgentControlHintKey("thinking")).toBe("agentControls.hints.thinking");
    expect(getAgentControlHintKey("model")).toBe("agentControls.hints.model");
    expect(getAgentControlHintKey("mode")).toBe("agentControls.hints.mode");
  });
});

describe("feature metadata helpers", () => {
  it("maps feature highlight colors by feature id", () => {
    expect(getFeatureHighlightColor("fast_mode")).toBe("yellow");
    expect(getFeatureHighlightColor("service_tier")).toBe("yellow");
    expect(getFeatureHighlightColor("plan_mode")).toBe("blue");
    expect(getFeatureHighlightColor("ultracode")).toBe("signature");
    expect(getFeatureHighlightColor("other")).toBe("default");
  });
});

describe("normalizeModelId", () => {
  it("treats empty values as unset", () => {
    expect(normalizeModelId("")).toBeNull();
    expect(normalizeModelId(undefined)).toBeNull();
  });

  it("returns trimmed model ids", () => {
    expect(normalizeModelId(" gpt-5.1-codex ")).toBe("gpt-5.1-codex");
    expect(normalizeModelId(" default ")).toBe("default");
  });
});

describe("resolveAgentModelSelection", () => {
  it("resolves a configured model alias to its canonical catalog model", () => {
    const selection = resolveAgentModelSelection({
      models: [
        {
          provider: "claude",
          id: "claude-fable-5",
          aliases: ["claude-fable-5[1m]"],
          label: "Fable 5",
          thinkingOptions: [{ id: "high", label: "High" }],
          defaultThinkingOptionId: "high",
        },
      ],
      runtimeModelId: null,
      configuredModelId: "claude-fable-5[1m]",
      runtimeThinkingOptionId: null,
      explicitThinkingOptionId: null,
    });

    expect(selection.activeModelId).toBe("claude-fable-5");
    expect(selection.displayModel).toBe("Fable 5");
    expect(selection.selectedThinkingId).toBe("high");
  });

  it("prefers runtime model over configured model", () => {
    const selection = resolveAgentModelSelection({
      models: [
        {
          id: "a",
          provider: "codex",
          label: "Model A",
          thinkingOptions: [{ id: "low", label: "Low" }],
          defaultThinkingOptionId: "low",
        },
      ],
      runtimeModelId: "a",
      configuredModelId: "b",
      runtimeThinkingOptionId: null,
      explicitThinkingOptionId: null,
    });

    expect(selection.activeModelId).toBe("a");
    expect(selection.displayModel).toBe("Model A");
    expect(selection.selectedThinkingId).toBe("low");
  });

  it("uses explicit thinking option when provided", () => {
    const selection = resolveAgentModelSelection({
      models: [
        {
          id: "a",
          provider: "codex",
          label: "Model A",
          thinkingOptions: [
            { id: "low", label: "Low" },
            { id: "high", label: "High" },
          ],
          defaultThinkingOptionId: "low",
        },
      ],
      runtimeModelId: "a",
      configuredModelId: null,
      runtimeThinkingOptionId: null,
      explicitThinkingOptionId: "high",
    });

    expect(selection.selectedThinkingId).toBe("high");
    expect(selection.displayThinking).toBe("High");
  });

  it("shows the thinking level the agent runs on when none was chosen", () => {
    const selection = resolveAgentModelSelection({
      models: [
        {
          id: "openrouter/google/gemini-3.6-flash",
          provider: "pi",
          label: "Gemini 3.6 Flash",
          thinkingOptions: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium", isDefault: true },
            { id: "high", label: "High" },
          ],
          defaultThinkingOptionId: "medium",
        },
      ],
      runtimeModelId: "openrouter/google/gemini-3.6-flash",
      configuredModelId: null,
      runtimeThinkingOptionId: "high",
      explicitThinkingOptionId: null,
    });

    expect(selection.selectedThinkingId).toBe("high");
    expect(selection.displayThinking).toBe("High");
  });

  it("falls back to the chosen thinking level when the runtime level is not a model option", () => {
    const selection = resolveAgentModelSelection({
      models: [
        {
          id: "a",
          provider: "codex",
          label: "Model A",
          thinkingOptions: [
            { id: "low", label: "Low" },
            { id: "high", label: "High" },
          ],
          defaultThinkingOptionId: "low",
        },
      ],
      runtimeModelId: "a",
      configuredModelId: null,
      runtimeThinkingOptionId: "xhigh",
      explicitThinkingOptionId: "high",
    });

    expect(selection.selectedThinkingId).toBe("high");
  });

  it("lists and selects the agent's thinking level when the model does not list it", () => {
    const selection = resolveAgentModelSelection({
      models: [
        {
          id: "opus",
          provider: "claude",
          label: "opus",
          thinkingOptions: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High", isDefault: true },
            { id: "max", label: "Max" },
          ],
          defaultThinkingOptionId: "high",
        },
      ],
      runtimeModelId: "opus",
      configuredModelId: "opus",
      runtimeThinkingOptionId: null,
      explicitThinkingOptionId: "xhigh",
    });

    expect(selection.selectedThinkingId).toBe("xhigh");
    expect(selection.displayThinking).toBe("Extra high");
    expect(selection.thinkingOptions?.map((option) => option.id)).toEqual([
      "low",
      "medium",
      "high",
      "max",
      "xhigh",
    ]);
  });

  it("formats raw thinking labels in the selected model display", () => {
    const selection = resolveAgentModelSelection({
      models: [
        {
          id: "a",
          provider: "claude",
          label: "Model A",
          thinkingOptions: [
            { id: "none", label: "none" },
            { id: "xhigh", label: "xhigh" },
          ],
        },
      ],
      runtimeModelId: "a",
      configuredModelId: null,
      runtimeThinkingOptionId: null,
      explicitThinkingOptionId: "xhigh",
    });

    expect(selection.selectedThinkingId).toBe("xhigh");
    expect(selection.displayThinking).toBe("Extra high");
  });

  it("falls back to the provider default model label instead of Auto", () => {
    const selection = resolveAgentModelSelection({
      models: [
        {
          id: "a",
          provider: "codex",
          label: "Model A",
          isDefault: true,
          thinkingOptions: [{ id: "low", label: "Low" }],
          defaultThinkingOptionId: "low",
        },
      ],
      runtimeModelId: null,
      configuredModelId: null,
      runtimeThinkingOptionId: null,
      explicitThinkingOptionId: null,
    });

    expect(selection.displayModel).toBe("Model A");
    expect(selection.displayThinking).toBe("Low");
  });

  const ompModels = [
    {
      id: "anthropic/claude-opus-5-6",
      provider: "omp",
      label: "Opus 5.6",
      isDefault: true,
      thinkingOptions: [{ id: "high", label: "High" }],
    },
    { id: "openai/gpt-6.1", provider: "omp", label: "GPT-6.1" },
  ];

  function ompSelection(input: {
    running: string | null;
    chosen: string | null;
    models?: typeof ompModels | null;
  }) {
    const { activeModelId, displayModel, standingInFor } = resolveAgentModelSelection({
      models: input.models === undefined ? ompModels : input.models,
      runtimeModelId: input.running,
      configuredModelId: input.chosen,
      runtimeThinkingOptionId: null,
      explicitThinkingOptionId: null,
    });
    return { activeModelId, displayModel, standingInFor };
  }

  it("shows the running model when the provider does not list it", () => {
    expect(
      ompSelection({
        running: "mistral/devstral-medium-latest",
        chosen: "anthropic/claude-opus-5-6",
      }),
    ).toEqual({
      activeModelId: "mistral/devstral-medium-latest",
      displayModel: "Devstral Medium",
      standingInFor: "Opus 5.6",
    });
  });

  it("says which chosen model a listed one stands in for", () => {
    expect(
      ompSelection({ running: "openai/gpt-6.1", chosen: "anthropic/claude-opus-5-6" }),
    ).toEqual({
      activeModelId: "openai/gpt-6.1",
      displayModel: "GPT-6.1",
      standingInFor: "Opus 5.6",
    });
  });

  it("names both models from their ids while the list is loading or failed", () => {
    expect(
      ompSelection({
        running: "mistral/devstral-medium-latest",
        chosen: "anthropic/claude-opus-5-6",
        models: null,
      }),
    ).toEqual({
      activeModelId: "mistral/devstral-medium-latest",
      displayModel: "Devstral Medium",
      standingInFor: "Opus 5.6",
    });
  });

  it("tells two providers of one model apart by id", () => {
    expect(
      ompSelection({
        running: "openrouter/claude-opus-5-6",
        chosen: "anthropic/claude-opus-5-6",
        models: null,
      }),
    ).toMatchObject({ displayModel: "Opus 5.6", standingInFor: "anthropic/claude-opus-5-6" });
  });

  it.each([
    ["the chosen model runs", "anthropic/claude-opus-5-6", "anthropic/claude-opus-5-6"],
    ["it runs under a dated id", "anthropic/claude-opus-5-6-20261101", "anthropic/claude-opus-5-6"],
    ["nothing was chosen", "anthropic/claude-opus-5-6", null],
    ["no model has answered yet", null, "anthropic/claude-opus-5-6"],
  ])("has no stand-in when %s", (_name, running, chosen) => {
    expect(ompSelection({ running, chosen })).toEqual({
      activeModelId: "anthropic/claude-opus-5-6",
      displayModel: "Opus 5.6",
      standingInFor: null,
    });
  });

  it("keeps the chosen id active while that unlisted model answers under a dated id", () => {
    expect(ompSelection({ running: "acme/house-1-20261101", chosen: "acme/house-1" })).toEqual({
      activeModelId: "acme/house-1",
      displayModel: "House 1",
      standingInFor: null,
    });
  });

  it("names the real model behind the provider's default and keeps that row selected", () => {
    const selection = resolveAgentModelSelection({
      models: [
        {
          id: "default",
          provider: "claude",
          label: "Default (Sonnet 4.6)",
          isDefault: true,
          thinkingOptions: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
          ],
        },
      ],
      runtimeModelId: "claude-sonnet-4-6-20260101",
      configuredModelId: "default",
      runtimeThinkingOptionId: null,
      explicitThinkingOptionId: null,
    });

    expect(selection.activeModelId).toBe("default");
    expect(selection.displayModel).toBe("Sonnet 4.6");
    expect(selection.standingInFor).toBeNull();
    expect(selection.selectedThinkingId).toBe("low");
    expect(selection.displayThinking).toBe("Low");
  });

  it("shows the agent's own model when the catalog does not list it", () => {
    const selection = resolveAgentModelSelection({
      models: [
        {
          id: "gpt-6-sol",
          provider: "codex",
          label: "GPT-6-Sol",
          isDefault: true,
          thinkingOptions: [
            { id: "medium", label: "medium" },
            { id: "max", label: "max" },
          ],
          defaultThinkingOptionId: "medium",
        },
      ],
      runtimeModelId: "gpt-6.1-sol",
      configuredModelId: "gpt-6.1-sol",
      runtimeThinkingOptionId: null,
      explicitThinkingOptionId: "max",
    });

    expect(selection.selectedModel).toBeNull();
    expect(selection.activeModelId).toBe("gpt-6.1-sol");
    expect(selection.displayModel).toBe("GPT-6.1 Sol");
    expect(selection.displayThinking).toBe("Max");
  });
});

describe("shortModelLabel", () => {
  it("drops the maker's name of a Claude model", () => {
    expect(shortModelLabel("Claude Opus 5.6")).toBe("Opus 5.6");
    expect(shortModelLabel("anthropic/Claude Haiku 4")).toBe("Haiku 4");
    expect(shortModelLabel("Claude")).toBe("Claude");
  });

  it("drops a provider namespace", () => {
    expect(shortModelLabel("openrouter/gpt-5.5")).toBe("gpt-5.5");
    expect(shortModelLabel("openrouter/google/gemini-2.5-flash")).toBe("gemini-2.5-flash");
  });

  it("keeps slashes inside a display name", () => {
    expect(shortModelLabel("DeepSeek V4.1 Flash (~6-7 tok/s, 56/56)")).toBe(
      "DeepSeek V4.1 Flash (~6-7 tok/s, 56/56)",
    );
    expect(shortModelLabel("llama-swap/DeepSeek V4.1 Flash (56/56)")).toBe(
      "DeepSeek V4.1 Flash (56/56)",
    );
  });
});
