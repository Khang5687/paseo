import type { AgentModelDefinition } from "@getpaseo/protocol/agent-types";
import { i18n } from "@/i18n/i18next";
import { formatThinkingOptionLabel } from "@/agent-controls/labels";
import {
  DEFAULT_MODEL_ID,
  findModelByReference,
  formatModelIdAsName,
  isSameModel,
} from "@/provider-selection/model-catalog";
import {
  FAST_MODE_FEATURE_ID,
  PLAN_MODE_FEATURE_ID,
  SPEED_FEATURE_ID,
} from "@/agent-controls/policy";

export type ExplainedAgentControl = "mode" | "model" | "thinking";
export type FeatureHighlightColor = "blue" | "default" | "green" | "signature" | "yellow";
export type AgentControlHintKey =
  | "agentControls.hints.thinking"
  | "agentControls.hints.model"
  | "agentControls.hints.mode";

export function getAgentControlHintKey(selector: ExplainedAgentControl): AgentControlHintKey {
  switch (selector) {
    case "thinking":
      return "agentControls.hints.thinking";
    case "model":
      return "agentControls.hints.model";
    case "mode":
      return "agentControls.hints.mode";
    default:
      throw new Error("unreachable");
  }
}

export function normalizeModelId(modelId: string | null | undefined): string | null {
  const normalized = typeof modelId === "string" ? modelId.trim() : "";
  if (!normalized) {
    return null;
  }
  return normalized;
}

// Drops a provider namespace ("openrouter/gpt-5.5" -> "gpt-5.5") for the compact trigger, and the
// maker's name of a Claude model ("Claude Opus 5" -> "Opus 5"): beside voice and Stop a phone has
// room for one word and a number, and the number tells the models apart.
// A namespace segment has no spaces, so slashes inside a display name ("52/56") survive.
export function shortModelLabel(label: string): string {
  return label.replace(/^(?:[^\s/]+\/)+(?=\S)/, "").replace(/^Claude (?=\S)/, "");
}

export function getFeatureHighlightColor(featureId: string): FeatureHighlightColor {
  switch (featureId) {
    case FAST_MODE_FEATURE_ID:
    case SPEED_FEATURE_ID:
      return "yellow";
    case "auto_accept":
      return "green";
    case "ultracode":
      return "signature";
    case PLAN_MODE_FEATURE_ID:
      return "blue";
    default:
      return "default";
  }
}

function findModelById(
  models: AgentModelDefinition[] | null,
  modelId: string | null,
): AgentModelDefinition | null {
  return modelId ? findModelByReference(models, modelId) : null;
}

function getFallbackModel(models: AgentModelDefinition[] | null): AgentModelDefinition | null {
  return models?.find((model) => model.isDefault) ?? models?.[0] ?? null;
}

interface ResolvedModel {
  selectedModel: AgentModelDefinition | null;
  activeModelId: string | null;
  displayModel: string;
  /** The model the user chose, while the agent runs on another one. */
  standingInFor: string | null;
}

function resolveConfiguredModel(
  models: AgentModelDefinition[] | null,
  configuredModelId: string | null,
): ResolvedModel {
  const selectedModel = configuredModelId
    ? findModelById(models, configuredModelId)
    : getFallbackModel(models);
  return {
    selectedModel,
    activeModelId: selectedModel?.id ?? configuredModelId,
    displayModel:
      selectedModel?.label ??
      (configuredModelId
        ? formatModelIdAsName(configuredModelId)
        : i18n.t("agentControls.model.unknown")),
    standingInFor: null,
  };
}

/** The model that answers wins over the chosen one, also when the provider does not list it. */
function resolveRunningModel(
  models: AgentModelDefinition[] | null,
  runtimeModelId: string,
  configuredModelId: string | null,
): ResolvedModel {
  const listedModel = findModelById(models, runtimeModelId);
  const followsDefault = configuredModelId === DEFAULT_MODEL_ID;
  const runsChosenModel =
    configuredModelId === null ||
    followsDefault ||
    isSameModel(models, configuredModelId, runtimeModelId);
  const chosenModel = findModelById(models, configuredModelId);
  const selectedModel = listedModel ?? (runsChosenModel ? chosenModel : null);
  // "Default" does not say which model answers, so its row stays selected under the real name.
  const labelledModel = followsDefault ? listedModel : selectedModel;
  const displayModel = labelledModel?.label ?? formatModelIdAsName(runtimeModelId);
  // Unlisted, the chosen model keeps the id it was chosen by, which is its row in the picker.
  const unlistedModelId =
    configuredModelId !== null && runsChosenModel && !followsDefault
      ? configuredModelId
      : runtimeModelId;
  let standingInFor: string | null = null;
  if (configuredModelId !== null && !runsChosenModel) {
    const chosenLabel = chosenModel?.label ?? formatModelIdAsName(configuredModelId);
    // The same model from two providers has one label; the ids tell them apart.
    standingInFor = chosenLabel === displayModel ? configuredModelId : chosenLabel;
  }
  return {
    selectedModel,
    activeModelId: selectedModel?.id ?? unlistedModelId,
    displayModel,
    standingInFor,
  };
}

function resolveThinkingId(
  runtimeThinkingOptionId: string | null | undefined,
  explicitThinkingOptionId: string | null | undefined,
  selectedModel: AgentModelDefinition | null,
): string | null {
  if (!selectedModel && runtimeThinkingOptionId) {
    return runtimeThinkingOptionId;
  }
  const runtimeThinkingOption = selectedModel?.thinkingOptions?.find(
    (option) => option.id === runtimeThinkingOptionId,
  );
  if (runtimeThinkingOption) {
    return runtimeThinkingOption.id;
  }
  if (explicitThinkingOptionId && explicitThinkingOptionId !== "default") {
    return explicitThinkingOptionId;
  }
  return selectedModel?.defaultThinkingOptionId ?? null;
}

type ThinkingOption = NonNullable<AgentModelDefinition["thinkingOptions"]>[number];

function resolveEffectiveThinking(
  thinkingOptions: ThinkingOption[] | null,
  resolvedThinkingId: string | null,
): ThinkingOption | null {
  const selectedThinking =
    thinkingOptions?.find((option) => option.id === resolvedThinkingId) ?? null;
  return selectedThinking ?? thinkingOptions?.[0] ?? null;
}

// The agent runs on its level even when the model's list leaves it out. The level joins the
// list, so the controls show and check it and none of them falls back to the first option.
function includeResolvedThinkingOption(
  thinkingOptions: ThinkingOption[] | null,
  resolvedThinkingId: string | null,
): ThinkingOption[] | null {
  if (!thinkingOptions || thinkingOptions.length === 0 || !resolvedThinkingId) {
    return thinkingOptions;
  }
  if (thinkingOptions.some((option) => option.id === resolvedThinkingId)) {
    return thinkingOptions;
  }
  return [...thinkingOptions, { id: resolvedThinkingId, label: resolvedThinkingId }];
}

function resolveThinkingDisplay(
  effectiveThinking: ThinkingOption | null,
  selectedThinkingId: string | null,
  unknownThinkingLabel: string,
): string {
  if (effectiveThinking) {
    return formatThinkingOptionLabel(effectiveThinking);
  }

  if (selectedThinkingId) {
    return formatThinkingOptionLabel({ id: selectedThinkingId });
  }

  return unknownThinkingLabel;
}

export function resolveAgentModelSelection(input: {
  models: AgentModelDefinition[] | null;
  runtimeModelId: string | null | undefined;
  configuredModelId: string | null | undefined;
  runtimeThinkingOptionId: string | null | undefined;
  explicitThinkingOptionId: string | null | undefined;
}) {
  const {
    models,
    runtimeModelId,
    configuredModelId,
    runtimeThinkingOptionId,
    explicitThinkingOptionId,
  } = input;
  const normalizedRuntimeModelId = normalizeModelId(runtimeModelId);
  const normalizedConfiguredModelId = normalizeModelId(configuredModelId);

  const { selectedModel, activeModelId, displayModel, standingInFor } = normalizedRuntimeModelId
    ? resolveRunningModel(models, normalizedRuntimeModelId, normalizedConfiguredModelId)
    : resolveConfiguredModel(models, normalizedConfiguredModelId);

  const resolvedThinkingId = resolveThinkingId(
    runtimeThinkingOptionId,
    explicitThinkingOptionId,
    selectedModel,
  );
  const thinkingOptions = includeResolvedThinkingOption(
    selectedModel?.thinkingOptions ?? null,
    resolvedThinkingId,
  );
  const effectiveThinking = resolveEffectiveThinking(thinkingOptions, resolvedThinkingId);
  const selectedThinkingId = effectiveThinking?.id ?? resolvedThinkingId;
  const displayThinking = resolveThinkingDisplay(
    effectiveThinking,
    selectedThinkingId,
    i18n.t("agentControls.thinking.unknown"),
  );

  return {
    selectedModel,
    activeModelId,
    displayModel,
    standingInFor,
    thinkingOptions,
    selectedThinkingId,
    displayThinking,
  };
}
