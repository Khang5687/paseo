import type { AgentModelDefinition, ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";

/** The id some providers list for "whatever model I default to". */
export const DEFAULT_MODEL_ID = "default";

export function resolveProviderSnapshotEntry(
  entries: readonly ProviderSnapshotEntry[] | null | undefined,
  provider: string | null | undefined,
): ProviderSnapshotEntry | null {
  if (!entries || !provider) return null;
  return entries.find((entry) => entry.provider === provider) ?? null;
}

export function findModelByReference(
  models: AgentModelDefinition[] | null,
  modelId: string,
): AgentModelDefinition | null {
  if (!models || models.length === 0) return null;
  const normalizedModelId = modelId.trim();
  if (!normalizedModelId) return null;
  return (
    models.find((model) => model.id === normalizedModelId) ??
    models.find((model) => model.aliases?.includes(normalizedModelId)) ??
    null
  );
}

export function filterSelectableModels(
  models: AgentModelDefinition[] | null,
): AgentModelDefinition[] | null {
  return models?.filter((model) => model.isSelectable !== false) ?? null;
}

const RELEASE_SUFFIX = /[-@](?:latest|20\d{6}|20\d{2}-\d{2}-\d{2})$/i;
const CONTEXT_SUFFIX = /\[[^\]]+\]$/;
const EFFORT_SUFFIX = /:(?:off|minimal|low|medium|high|xhigh|max)$/i;
const INITIALISM = /^(?:ai|glm|gpt|oss)$/i;

function parseModelId(modelId: string): { namespace: string | null; name: string } {
  const bare = modelId
    .trim()
    .toLowerCase()
    .replace(EFFORT_SUFFIX, "")
    .replace(CONTEXT_SUFFIX, "")
    .replace(RELEASE_SUFFIX, "");
  const slash = bare.lastIndexOf("/");
  return {
    namespace: slash > 0 ? bare.slice(0, slash) : null,
    name: bare.slice(slash + 1),
  };
}

/**
 * Whether an agent set to `chosenId` is running that model when it reports `runningId`. Providers
 * report a more exact id than the one they were given: with a release date, a context window or
 * the provider in front, or the full id behind a family name such as `opus`.
 */
export function isSameModel(
  models: AgentModelDefinition[] | null,
  chosenId: string,
  runningId: string,
): boolean {
  const chosenModel = findModelByReference(models, chosenId);
  const runningModel = findModelByReference(models, runningId);
  if (chosenModel && runningModel) return chosenModel.id === runningModel.id;

  const chosen = parseModelId(chosenModel?.id ?? chosenId);
  const running = parseModelId(runningModel?.id ?? runningId);
  if (chosen.namespace && running.namespace && chosen.namespace !== running.namespace) return false;
  if (chosen.name === running.name) return true;
  if (chosen.namespace || /\d/.test(chosen.name)) return false;
  const runningWords = new Set(running.name.split(/[-_.]/));
  return chosen.name.split(/[-_.]/).every((word) => runningWords.has(word));
}

/**
 * Names a model its provider does not list, from the id alone:
 * `mistral/devstral-medium-latest` reads "Devstral Medium".
 */
export function formatModelIdAsName(modelId: string): string {
  const trimmed = modelId.trim();
  if (/\s/.test(trimmed)) return trimmed;
  const name = formatShortModelLabel(trimmed).name;
  const context = CONTEXT_SUFFIX.exec(name)?.[0] ?? "";
  const words: string[] = [];
  for (const part of name
    .slice(0, name.length - context.length)
    .replace(RELEASE_SUFFIX, "")
    .split(/[-_]/)) {
    const previous = words.at(-1);
    if (!part) continue;
    // `opus-5-6` is version 5.6.
    if (/^\d{1,2}$/.test(part) && previous && /^\d{1,2}$/.test(previous)) {
      words[words.length - 1] = `${previous}.${part}`;
    } else if (INITIALISM.test(part)) {
      words.push(part.toUpperCase());
    } else {
      words.push(part.charAt(0).toUpperCase() + part.slice(1));
    }
  }
  // Claude's models go by their family: "Opus 5.6".
  if (words.length > 1 && words[0] === "Claude" && !/^\d/.test(words[1])) words.shift();
  const label = words.join(" ").replace(/^(GPT|GLM) (?=\d)/, "$1-");
  if (!label) return trimmed;
  return context ? `${label} ${context}` : label;
}

export interface ShortModelLabel {
  prefix: string | null;
  name: string;
}

/**
 * Splits slash-qualified routing IDs (e.g. `openrouter/moonshotai/kimi-k3.1-pro`)
 * into a quiet prefix and the model's short name so dense rows stay readable.
 */
export function formatShortModelLabel(modelIdOrLabel: string): ShortModelLabel {
  const trimmed = modelIdOrLabel.trim();
  const lastSlash = trimmed.lastIndexOf("/");
  if (lastSlash <= 0 || lastSlash >= trimmed.length - 1) {
    return { prefix: null, name: trimmed };
  }
  return {
    prefix: trimmed.slice(0, lastSlash + 1),
    name: trimmed.slice(lastSlash + 1),
  };
}
