import type { ProviderSnapshotEntry } from "./agent-sdk-types.js";

/**
 * What a person or an agent can tell apart in a catalogue, as a comparable string. Models, modes and
 * options are sorted, so their order does not count, except that without a marked default the first
 * model is the one preselected.
 */
export function visibleCatalog(entry: ProviderSnapshotEntry): string {
  const models = entry.models ?? [];
  const defaultModel = models.find((model) => model.isDefault) ?? models[0];
  return JSON.stringify({
    defaultModel: defaultModel?.id,
    defaultMode: entry.defaultModeId,
    modes: (entry.modes ?? []).map(({ id, label }) => JSON.stringify([id, label])).sort(),
    models: models
      .map((model) =>
        JSON.stringify([
          model.id,
          model.label,
          model.description,
          model.aliases?.toSorted(),
          model.isSelectable,
          model.legacy,
          model.contextWindowMaxTokens,
          model.defaultThinkingOptionId,
          model.thinkingOptions?.map(({ id, label }) => JSON.stringify([id, label])).sort(),
        ]),
      )
      .sort(),
  });
}
