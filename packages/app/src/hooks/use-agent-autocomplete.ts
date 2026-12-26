import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { AutocompleteOption, AutocompleteStatus } from "@/components/ui/autocomplete";
import { findHighlightRanges } from "@/components/ui/highlighted-text-segments";
import { shortenPath } from "@/utils/shorten-path";
import {
  useAutocompleteCommands,
  type AgentSlashCommand,
  type DraftCommandConfig,
  type DraftCommandTarget,
} from "@/agent-commands";
import { orderAutocompleteOptions } from "@/components/ui/autocomplete-utils";
import { useAutocomplete } from "./use-autocomplete";
import { useSessionStore } from "@/stores/session-store";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useKeyedState } from "@/hooks/use-keyed-state";
import { fileMentionOption } from "@/composer/file-mention-option";
import { pluginDisplayName, usePluginList } from "@/plugins/plugin-list";
import { resolveProviderLabel } from "@/utils/provider-definitions";
import type { ClientSlashCommand } from "@/client-slash-commands";
import { useHostFeature } from "@/runtime/host-features";
import type { PluginClientSlashCommand } from "@/plugins/client-slash-commands";
import { buildComposerTargetKey } from "@/composer/target-key";
import {
  availableCommandsOf,
  promptCommandsOf,
  type AvailableCommand,
} from "@/composer/available-commands";
import {
  applySlashArgumentReplacement,
  filterAndRankCommandAutocompleteEntries,
  filterSlashArgumentChoices,
  findActiveSlashArgument,
  findActiveSlashCommand,
  type SlashArgumentRange,
  type SlashCommandRange,
} from "@/utils/agent-command-autocomplete";
import { findActiveFileMention, type FileMentionRange } from "@/utils/file-mention-autocomplete";
import {
  createPromptTokenizer,
  formatFileMention,
  insertPickedToken,
  NO_PROMPT_COMMANDS,
  type PromptCommands,
} from "@/composer/prompt-tokens";
import type { PromptSelection, PromptTokenizer } from "@/rich-text";

interface UseAgentAutocompleteInput {
  userInput: string;
  cursorIndex: number;
  setUserInput: (nextValue: string, selection?: PromptSelection) => void;
  serverId: string;
  agentId: string;
  draft?: DraftCommandTarget;
  onAutocompleteApplied?: () => void;
  onClientSlashCommand?: (command: ClientSlashCommand) => void;
  canExecuteClientSlashCommand?: boolean;
  pluginClientSlashCommands?: readonly PluginClientSlashCommand[];
}

interface AgentAutocompleteKeyPressEvent {
  key: string;
  preventDefault: () => void;
  input: AgentAutocompleteInputSnapshot;
}

interface AgentAutocompleteInputSnapshot {
  text: string;
  selection: { start: number; end: number };
}

type AgentAutocompleteOption =
  | (AutocompleteOption & { type: "client_command"; command: ClientSlashCommand })
  | (AutocompleteOption & {
      type: "plugin_command";
      command: PluginClientSlashCommand;
    })
  | (AutocompleteOption & { type: "provider_command" })
  | (AutocompleteOption & { type: "argument_choice"; value: string })
  | (AutocompleteOption & {
      type: "workspace_entry";
      entryPath: string;
      mention: FileMentionRange;
    });

interface AgentAutocompleteResult {
  isVisible: boolean;
  options: AutocompleteOption[];
  selectedIndex: number;
  /** Shown in place of options; set exactly when `options` is empty. */
  status: AutocompleteStatus | null;
  onSelectOption: (option: AutocompleteOption, input?: AgentAutocompleteInputSnapshot) => void;
  onKeyPress: (event: AgentAutocompleteKeyPressEvent) => boolean;
  /** Closes the list; false when none is open. The key that calls it then does nothing else. */
  dismiss: () => boolean;
}

interface AgentAutocompleteSnapshot {
  text: string;
  slashCommand: SlashCommandRange | null;
  fileMention: FileMentionRange | null;
}

function resolveAgentAutocompleteSnapshot(input: {
  input?: AgentAutocompleteInputSnapshot;
  userInput: string;
  cursorIndex: number;
  activeSlashCommand: SlashCommandRange | null;
  activeFileMention: FileMentionRange | null;
}): AgentAutocompleteSnapshot {
  if (!input.input) {
    return {
      text: input.userInput,
      slashCommand: input.activeSlashCommand,
      fileMention: input.activeFileMention,
    };
  }

  const text = input.input.text;
  const cursorIndex = input.input.selection.start;
  return {
    text,
    slashCommand: findActiveSlashCommand({ text, cursorIndex }),
    fileMention: findActiveFileMention({ text, cursorIndex }),
  };
}

function isSameSlashCommand(a: SlashCommandRange | null, b: SlashCommandRange | null): boolean {
  return a?.start === b?.start && a?.query === b?.query;
}

function isSameSlashArgument(a: SlashArgumentRange | null, b: SlashArgumentRange | null): boolean {
  return a?.commandName === b?.commandName && a?.start === b?.start && a?.query === b?.query;
}

interface DirectorySuggestionEntry {
  path: string;
  kind: "file" | "directory";
}

function resolveDraftQueryConfig(draft?: DraftCommandTarget): DraftCommandConfig | undefined {
  if (draft?.status !== "ready") {
    return undefined;
  }

  const draftConfig = draft.config;
  const cwd = draftConfig.cwd.trim();
  const modeId = draftConfig.modeId?.trim() ?? "";
  const model = draftConfig.model?.trim() ?? "";
  const thinkingOptionId = draftConfig.thinkingOptionId?.trim() ?? "";
  const providerOptions = draftConfig.providerOptions;
  return {
    provider: draftConfig.provider,
    cwd,
    ...(modeId ? { modeId } : {}),
    ...(model ? { model } : {}),
    ...(thinkingOptionId ? { thinkingOptionId } : {}),
    ...(providerOptions && Object.keys(providerOptions).length > 0 ? { providerOptions } : {}),
  };
}

function mapDirectorySuggestionsToEntries(payload: {
  entries?: Array<{ path: string; kind: string }>;
  directories?: string[];
}): DirectorySuggestionEntry[] {
  if (Array.isArray(payload.entries) && payload.entries.length > 0) {
    return payload.entries.flatMap((entry) => {
      if (
        !entry ||
        typeof entry.path !== "string" ||
        (entry.kind !== "file" && entry.kind !== "directory")
      ) {
        return [];
      }
      return [{ path: entry.path, kind: entry.kind }];
    });
  }

  return (payload.directories ?? []).map((path) => ({
    path,
    kind: "directory" as const,
  }));
}

const CLIENT_COMMAND_ICONS = {
  "archive-agent": "archive",
  "replace-agent-with-draft": "new-draft",
  "fork-agent": "fork",
  "side-topic": "side-topic",
} as const satisfies Record<ClientSlashCommand["kind"], AutocompleteOption["icon"]>;

interface CommandOptionContext {
  query: string;
  pluginNames: ReadonlyMap<string, string>;
  t: TFunction;
}

function mapCommandToOption(
  entry: AvailableCommand,
  context: CommandOptionContext,
): AgentAutocompleteOption {
  const command = entry.command;
  const base = {
    id: command.name,
    label: `/${command.name}`,
    // The label carries a leading slash the query does not.
    labelMatches: findHighlightRanges(context.query, command.name).map((range) => ({
      start: range.start + 1,
      length: range.length,
    })),
    argumentHint: command.argumentHint || undefined,
  };
  if (entry.source === "client") {
    return {
      ...base,
      type: "client_command",
      command: entry.command,
      icon: CLIENT_COMMAND_ICONS[entry.command.kind],
      description: context.t(entry.command.descriptionKey),
      tag: "Paseo",
    };
  }
  if (entry.source === "plugin") {
    return {
      ...base,
      type: "plugin_command",
      command: entry.command,
      icon: "plugin",
      description: entry.command.description,
      tag: context.pluginNames.get(entry.command.pluginId) ?? entry.command.pluginId,
    };
  }
  const isSkill = entry.command.kind === "skill";
  return {
    ...base,
    type: "provider_command",
    icon: isSkill ? "skill" : "command",
    description: entry.command.description,
    tag: isSkill ? context.t("agentAutocomplete.skillTag") : undefined,
    ...(entry.command.sourcePath ? { sourcePath: shortenPath(entry.command.sourcePath) } : {}),
  };
}

type AutocompleteMode = "command" | "argument" | "file" | null;

interface RootCommandsInput {
  commands: AgentSlashCommand[];
  pluginCommands: readonly PluginClientSlashCommand[];
  isDraftContext: boolean;
  supportsAgentFork: boolean;
}

function rootCommandsSource(input: RootCommandsInput) {
  return {
    commands: input.commands,
    pluginCommands: input.pluginCommands,
    isDraftContext: input.isDraftContext,
    supportsAgentFork: input.supportsAgentFork,
    onPluginCollision(command: PluginClientSlashCommand, winner: "built-in" | "plugin") {
      console.warn(
        `[Plugins] Client slash command /${command.name} from ${command.pluginId} ignored; ${winner} command wins`,
      );
    },
  };
}

function resolveRootCommands(input: RootCommandsInput): AvailableCommand[] {
  return availableCommandsOf(rootCommandsSource(input)).atStart;
}

interface BuildAutocompleteOptionsInput extends RootCommandsInput {
  mode: AutocompleteMode;
  pluginNames: ReadonlyMap<string, string>;
  commandFilterQuery: string;
  activeSlashCommand: SlashCommandRange | null;
  activeFileMention: FileMentionRange | null;
  fileSuggestions: DirectorySuggestionEntry[];
  t: TFunction;
}

function buildAutocompleteOptions(input: BuildAutocompleteOptionsInput): AgentAutocompleteOption[] {
  if (input.mode === "command") {
    const availableCommands: AvailableCommand[] =
      input.activeSlashCommand?.position === "inline"
        ? availableCommandsOf(rootCommandsSource(input)).inline
        : resolveRootCommands(input);
    const matches = filterAndRankCommandAutocompleteEntries(
      availableCommands,
      input.commandFilterQuery,
    );
    const context = {
      query: input.commandFilterQuery,
      pluginNames: input.pluginNames,
      t: input.t,
    };
    return orderAutocompleteOptions(matches).map((entry) => mapCommandToOption(entry, context));
  }

  const activeFileMention = input.activeFileMention;
  if (input.mode === "file" && activeFileMention) {
    const orderedEntries = orderAutocompleteOptions(input.fileSuggestions);
    return orderedEntries.map((entry) =>
      Object.assign(fileMentionOption(entry), {
        type: "workspace_entry" as const,
        entryPath: entry.path,
        mention: activeFileMention,
      }),
    );
  }

  return [];
}

interface ArgumentAutocomplete {
  /** Choices for the first argument, from the command's subcommands. */
  options: AgentAutocompleteOption[];
  /** Shown as a row nobody can select when the command has no choices. */
  hint: string | null;
  /**
   * Enter picks a choice only when sending the text as typed would be wrong: a partial
   * choice, or a bare command whose argument is required. Otherwise Enter sends and
   * Tab or the arrow keys pick. Menus without choices keep Enter selecting.
   */
  enterSelects: boolean;
}

const NO_ARGUMENT_AUTOCOMPLETE: ArgumentAutocomplete = {
  options: [],
  hint: null,
  enterSelects: true,
};

function buildArgumentAutocomplete(
  input: RootCommandsInput & { argument: SlashArgumentRange | null },
): ArgumentAutocomplete {
  const argument = input.argument;
  if (!argument) {
    return NO_ARGUMENT_AUTOCOMPLETE;
  }
  const entry = resolveRootCommands(input).find(
    (candidate) =>
      candidate.command.name === argument.commandName ||
      (candidate.source !== "plugin" &&
        (candidate.command.aliases ?? []).includes(argument.commandName)),
  );
  if (!entry) {
    return NO_ARGUMENT_AUTOCOMPLETE;
  }
  const subcommands = entry.source === "provider" ? (entry.command.subcommands ?? []) : [];
  if (subcommands.length === 0) {
    const hint = entry.command.argumentHint.trim();
    return hint && argument.start === argument.end
      ? { ...NO_ARGUMENT_AUTOCOMPLETE, hint: `/${entry.command.name} ${hint}` }
      : NO_ARGUMENT_AUTOCOMPLETE;
  }
  const choices = filterSlashArgumentChoices(subcommands, argument.query);
  const query = argument.query.toLowerCase();
  const isExactChoice = choices.some((choice) => choice.name.toLowerCase() === query);
  return {
    options: orderAutocompleteOptions(choices).map((choice) => ({
      type: "argument_choice" as const,
      id: `argument:${choice.name}`,
      label: choice.name,
      labelMatches: findHighlightRanges(argument.query, choice.name),
      icon: "command" as const,
      argumentHint: choice.usage,
      description: choice.description,
      value: choice.name,
    })),
    hint: null,
    enterSelects: query ? !isExactChoice : entry.command.argumentHint.trim().startsWith("<"),
  };
}

function resolveAutocompleteMode(args: {
  showFileAutocomplete: boolean;
  showCommandAutocomplete: boolean;
  showArgumentAutocomplete: boolean;
}): AutocompleteMode {
  if (args.showFileAutocomplete) {
    return "file";
  }
  if (args.showCommandAutocomplete) {
    return "command";
  }
  if (args.showArgumentAutocomplete) {
    return "argument";
  }
  return null;
}

function resolveAutocompleteQuery(args: {
  mode: AutocompleteMode;
  commandFilterQuery: string;
  fileFilterQuery: string;
  argument: SlashArgumentRange | null;
}): string {
  if (args.mode === "command") {
    return args.commandFilterQuery;
  }
  if (args.mode === "argument") {
    return args.argument?.query ?? "";
  }
  return args.fileFilterQuery;
}

function resolveAutocompleteIsVisible(args: {
  mode: AutocompleteMode;
  canLoadCommands: boolean;
  serverId: string;
  autocompleteCwd: string;
}): boolean {
  if (args.mode === "command" || args.mode === "argument") {
    return args.canLoadCommands;
  }
  if (args.mode === "file") {
    return Boolean(args.serverId) && args.autocompleteCwd.length > 0;
  }
  return false;
}

function resolveCanLoadCommands(args: {
  serverId: string;
  agentId: string;
  isDraftContext: boolean;
}): boolean {
  if (!args.serverId) {
    return false;
  }
  return Boolean(args.agentId) || args.isDraftContext;
}

type CommandsState = "ready" | "loading" | "error";

function resolveCommandsState(input: {
  canListCommands: boolean;
  isLoading: boolean;
  isError: boolean;
}): CommandsState {
  if (!input.canListCommands) return "ready";
  if (input.isError) return "error";
  if (input.isLoading) return "loading";
  return "ready";
}

interface AutocompleteMenu {
  options: AgentAutocompleteOption[];
  status: AutocompleteStatus | null;
}

/**
 * One state for the open menu, so options and a loading or error row cannot both claim it:
 * while a status row shows there are no options for Enter or Tab to pick.
 */
function resolveCommandMenu(input: {
  commandsState: CommandsState;
  /** A refetch is running; with nothing to list it reads as loading, not as "no commands". */
  isFetching: boolean;
  options: () => AgentAutocompleteOption[];
  providerLabel: string | null;
  error: Error | null;
  onRetry: () => void;
  emptyText: string;
  t: TFunction;
}): AutocompleteMenu {
  const { t } = input;
  const loadingStatus: AutocompleteStatus = {
    kind: "loading",
    message: input.providerLabel
      ? t("agentAutocomplete.loadingProviderCommands", { provider: input.providerLabel })
      : t("agentAutocomplete.loadingCommands"),
  };
  if (input.commandsState === "loading") {
    return { options: [], status: loadingStatus };
  }
  if (input.commandsState === "error") {
    const title = input.providerLabel
      ? t("agentAutocomplete.providerCommandsFailed", { provider: input.providerLabel })
      : t("agentAutocomplete.commandsFailed");
    return {
      options: [],
      status: { kind: "error", title, reason: input.error?.message, onRetry: input.onRetry },
    };
  }
  const options = input.options();
  if (options.length === 0 && input.isFetching) {
    return { options, status: loadingStatus };
  }
  return withEmptyStatus(options, input.emptyText);
}

function resolveFileMenu(input: {
  options: () => AgentAutocompleteOption[];
  isPending: boolean;
  isLoading: boolean;
  error: unknown;
  t: TFunction;
}): AutocompleteMenu {
  const options = input.options();
  if (input.isPending || (input.isLoading && options.length === 0)) {
    return {
      options: [],
      status: { kind: "loading", message: input.t("agentAutocomplete.searchingWorkspace") },
    };
  }
  if (input.error instanceof Error) {
    return {
      options: [],
      status: {
        kind: "error",
        title: input.t("agentAutocomplete.filesFailed"),
        reason: input.error.message,
      },
    };
  }
  return withEmptyStatus(options, input.t("agentAutocomplete.noFiles"));
}

function withEmptyStatus(options: AgentAutocompleteOption[], emptyText: string): AutocompleteMenu {
  return options.length > 0
    ? { options, status: null }
    : { options, status: { kind: "empty", message: emptyText } };
}

/** How long a command menu waits for commands before it opens on a loading row. */
const COMMANDS_LOADING_REVEAL_MS = 300;

/**
 * Whether the open command menu has waited long enough to show a loading row. Commands that
 * arrive sooner paint the list as the first frame; once the wait is over, loading (a retry)
 * shows at once so the open menu never closes on itself.
 */
function useLoadingRevealed(isMenuOpen: boolean): boolean {
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (!isMenuOpen) {
      setRevealed(false);
      return undefined;
    }
    const timer = setTimeout(() => setRevealed(true), COMMANDS_LOADING_REVEAL_MS);
    return () => clearTimeout(timer);
  }, [isMenuOpen]);
  return revealed;
}

function countMarks(text: string, mark: string): number {
  return text.split(mark).length - 1;
}

/**
 * Closes the list and keeps it closed for the `/` or `@` that opened it, also after the cursor was
 * elsewhere; a new one opens a list again. A message that is only a half command goes with its
 * list.
 */
function useListDismissal(input: {
  targetKey: string;
  mode: AutocompleteMode;
  text: string;
  range: { start: number; end: number } | null;
  clear: () => void;
}) {
  const { targetKey, mode, text, range } = input;
  const mark = mode === "file" ? "@" : "/";
  // Which of the marks in the text it is: its place moves when he fixes a word before it.
  const before = range ? countMarks(text.slice(0, range.start), mark) : 0;
  const nth = mode === "argument" ? before - 1 : before;
  // One that starts the message is new: he put it in place of the words that were there.
  const place = range?.start === 0 ? "first" : `${nth}`;
  const opener = range && (mode === "argument" ? `argument:${range.start}` : `${mark}:${place}`);
  const holdsOnlyCommand = mode === "command" && range?.start === 0 && range.end === text.length;
  const [dismissed, setDismissed] = useKeyedState<{
    opener: string;
    mark: string;
    nth: number;
  } | null>(targetKey, null);
  const isGone = dismissed !== null && countMarks(text, dismissed.mark) <= dismissed.nth;
  const isOther = dismissed !== null && opener !== null && dismissed.opener !== opener;
  useEffect(() => {
    if (isGone || isOther) setDismissed(null);
  }, [isGone, isOther, setDismissed]);
  return {
    isDismissed: opener !== null && dismissed?.opener === opener,
    closeList: () => {
      if (holdsOnlyCommand) input.clear();
      else if (opener !== null) setDismissed({ opener, mark, nth });
    },
  };
}

/** The names command rows and status rows show: the provider's label and each plugin's name. */
function useCommandSourceNames(input: {
  serverId: string;
  agentId: string;
  draftConfig: DraftCommandConfig | undefined;
  cwd: string;
  isCommandMenuOpen: boolean;
  commandsState: CommandsState;
  pluginCommandCount: number;
}): { providerLabel: string | null; pluginNames: ReadonlyMap<string, string> } {
  const agentProvider = useSessionStore(
    (state) => state.sessions[input.serverId]?.agents?.get(input.agentId)?.provider,
  );
  const provider = input.draftConfig?.provider ?? agentProvider;
  // Only a loading or error row names the provider; only plugin rows need plugin names.
  const { entries: providerEntries } = useProvidersSnapshot(input.serverId, {
    cwd: input.cwd,
    enabled: input.isCommandMenuOpen && input.commandsState !== "ready",
  });
  const pluginList = usePluginList(input.serverId, {
    enabled: input.isCommandMenuOpen && input.pluginCommandCount > 0,
  });
  const pluginNames = useMemo(
    () => new Map((pluginList.data ?? []).map((plugin) => [plugin.id, pluginDisplayName(plugin)])),
    [pluginList.data],
  );
  return {
    providerLabel: provider ? resolveProviderLabel(provider, providerEntries) : null,
    pluginNames,
  };
}

function applyArgumentChoice(input: {
  value: string;
  snapshot: AgentAutocompleteInputSnapshot | undefined;
  userInput: string;
  activeSlashArgument: SlashArgumentRange | null;
}): string | null {
  const text = input.snapshot?.text ?? input.userInput;
  const argument = input.snapshot
    ? findActiveSlashArgument({ text, cursorIndex: input.snapshot.selection.start })
    : input.activeSlashArgument;
  return argument ? applySlashArgumentReplacement({ text, argument, value: input.value }) : null;
}

function useArgumentAutocomplete(
  input: RootCommandsInput & {
    mode: AutocompleteMode;
    isVisible: boolean;
    argument: SlashArgumentRange | null;
  },
): { argumentAutocomplete: ArgumentAutocomplete; isMenuVisible: boolean } {
  const { mode, argument, commands, pluginCommands, isDraftContext, supportsAgentFork } = input;
  const argumentAutocomplete = useMemo(
    () =>
      mode === "argument"
        ? buildArgumentAutocomplete({
            argument,
            commands,
            pluginCommands,
            isDraftContext,
            supportsAgentFork,
          })
        : NO_ARGUMENT_AUTOCOMPLETE,
    [argument, commands, isDraftContext, mode, pluginCommands, supportsAgentFork],
  );
  // The argument menu shows only when it has choices or a hint for this command.
  const hasArgumentContent =
    argumentAutocomplete.options.length > 0 || argumentAutocomplete.hint !== null;
  return {
    argumentAutocomplete,
    isMenuVisible: input.isVisible && (mode !== "argument" || hasArgumentContent),
  };
}

// One refetch per menu session when the typed query matches nothing: the command the user is
// looking for may have been installed after the cached list was fetched.
function useRevalidateCommandsOnMiss(args: {
  mode: AutocompleteMode;
  isMenuVisible: boolean;
  commandsState: CommandsState;
  query: string;
  optionCount: number;
  revalidateForMiss: () => void;
}) {
  const { mode, revalidateForMiss } = args;
  const hasMiss =
    mode === "command" &&
    args.isMenuVisible &&
    args.commandsState === "ready" &&
    args.query.length > 0 &&
    args.optionCount === 0;
  const revalidatedRef = useRef(false);
  useEffect(() => {
    if (mode !== "command") {
      revalidatedRef.current = false;
      return;
    }
    if (!hasMiss || revalidatedRef.current) {
      return;
    }
    revalidatedRef.current = true;
    revalidateForMiss();
  }, [mode, hasMiss, revalidateForMiss]);
}

// A draft's agentId is a draft key the daemon does not know, so a draft lists
// commands by its config only, and not at all until that config is complete.
function resolveDraftCommandContext(draft: DraftCommandTarget | undefined) {
  const queryDraftConfig = resolveDraftQueryConfig(draft);
  const isDraftContext = draft !== undefined;
  return {
    isDraftContext,
    queryDraftConfig,
    canListCommands: !isDraftContext || queryDraftConfig !== undefined,
  };
}

function resolveCommandsEmptyText(args: {
  draft: DraftCommandTarget | undefined;
  t: TFunction;
}): string {
  if (args.draft?.status === "needs-project") {
    return args.t("agentAutocomplete.chooseProjectForCommands");
  }
  if (args.draft?.status === "needs-provider") {
    return args.t("agentAutocomplete.chooseModelForCommands");
  }
  return args.t("agentAutocomplete.noCommands");
}

interface CommandCatalogInput {
  serverId: string;
  agentId: string;
  draft: DraftCommandTarget | undefined;
  /** Whether the caller needs the list now. A caller that cannot ask for it keeps the query off. */
  load: boolean;
}

/**
 * The agent's commands, for the menu and for the pills. Who may list commands, and for which
 * agent or draft, is decided here once; each caller decides only when it needs the list.
 */
function useCommandCatalog(input: CommandCatalogInput) {
  const { serverId, agentId, draft, load } = input;
  const { isDraftContext, queryDraftConfig, canListCommands } = useMemo(
    () => resolveDraftCommandContext(draft),
    [draft],
  );
  const canLoadCommands = resolveCanLoadCommands({ serverId, agentId, isDraftContext });
  const commandsQuery = useAutocompleteCommands({
    serverId,
    agentId,
    enabled: load && canLoadCommands && canListCommands,
    draftConfig: queryDraftConfig,
  });
  return { isDraftContext, queryDraftConfig, canListCommands, canLoadCommands, commandsQuery };
}

export function useAgentAutocomplete(input: UseAgentAutocompleteInput): AgentAutocompleteResult {
  const { t } = useTranslation();
  const {
    userInput,
    cursorIndex,
    setUserInput,
    serverId,
    agentId,
    draft,
    onAutocompleteApplied,
    onClientSlashCommand,
    canExecuteClientSlashCommand,
    pluginClientSlashCommands = [],
  } = input;

  const activeSlashCommand = useMemo(
    () =>
      findActiveSlashCommand({
        text: userInput,
        cursorIndex,
      }),
    [cursorIndex, userInput],
  );
  const activeSlashArgument = useMemo(
    () => findActiveSlashArgument({ text: userInput, cursorIndex }),
    [cursorIndex, userInput],
  );
  const showCommandAutocomplete = activeSlashCommand !== null;
  const commandFilterQuery = activeSlashCommand?.query ?? "";

  const activeFileMention = useMemo(
    () =>
      findActiveFileMention({
        text: userInput,
        cursorIndex,
      }),
    [cursorIndex, userInput],
  );
  const showFileAutocomplete = activeFileMention !== null;
  const fileFilterQuery = activeFileMention?.query ?? "";
  // A composer can move to another agent while mounted: the delayed query and the highlighted
  // choice belong to the agent they were made for.
  const targetKey = buildComposerTargetKey(serverId, agentId);
  const [debouncedFileFilterQuery, setDebouncedFileFilterQuery] = useKeyedState(
    targetKey,
    fileFilterQuery,
  );

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedFileFilterQuery(fileFilterQuery), 180);
    return () => clearTimeout(timer);
  }, [fileFilterQuery, setDebouncedFileFilterQuery]);

  const mode = resolveAutocompleteMode({
    showFileAutocomplete,
    showCommandAutocomplete,
    showArgumentAutocomplete: activeSlashArgument !== null,
  });
  const { isDraftContext, queryDraftConfig, canListCommands, canLoadCommands, commandsQuery } =
    useCommandCatalog({
      serverId,
      agentId,
      draft,
      load: mode === "command" || mode === "argument",
    });

  const agentCwd = useSessionStore(
    (state) => state.sessions[serverId]?.agents?.get(agentId)?.cwd ?? "",
  );
  const autocompleteCwd = useMemo(() => {
    if (isDraftContext) {
      return queryDraftConfig?.cwd ?? "";
    }
    return agentCwd.trim();
  }, [agentCwd, isDraftContext, queryDraftConfig]);

  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supportsAgentFork = useHostFeature(serverId, "agentFork");

  const { isDismissed, closeList } = useListDismissal({
    targetKey,
    mode,
    text: userInput,
    range: activeFileMention ?? activeSlashCommand ?? activeSlashArgument,
    clear: () => setUserInput(""),
  });
  const canShowAutocomplete =
    !isDismissed &&
    resolveAutocompleteIsVisible({
      mode,
      canLoadCommands,
      serverId,
      autocompleteCwd,
    });

  const commandsState = resolveCommandsState({
    canListCommands,
    isLoading: commandsQuery.isLoading,
    isError: commandsQuery.isError,
  });
  const isCommandMenuOpen = mode === "command" && canShowAutocomplete;
  const isLoadingRevealed = useLoadingRevealed(isCommandMenuOpen);
  const isVisible =
    canShowAutocomplete &&
    !(isCommandMenuOpen && commandsState === "loading" && !isLoadingRevealed);
  const { providerLabel, pluginNames } = useCommandSourceNames({
    serverId,
    agentId,
    draftConfig: queryDraftConfig,
    cwd: autocompleteCwd,
    isCommandMenuOpen,
    commandsState,
    pluginCommandCount: pluginClientSlashCommands.length,
  });
  const { argumentAutocomplete, isMenuVisible } = useArgumentAutocomplete({
    mode,
    isVisible,
    argument: activeSlashArgument,
    commands: commandsQuery.commands,
    pluginCommands: pluginClientSlashCommands,
    isDraftContext,
    supportsAgentFork,
  });

  const fileSuggestionsQuery = useQuery({
    queryKey: [
      "directorySuggestions",
      serverId,
      autocompleteCwd,
      debouncedFileFilterQuery,
      true,
      true,
    ],
    queryFn: async (): Promise<DirectorySuggestionEntry[]> => {
      if (!client) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      const response = await client.getDirectorySuggestions({
        cwd: autocompleteCwd,
        query: debouncedFileFilterQuery,
        limit: 50,
        includeFiles: true,
        includeDirectories: true,
      });
      if (response.error) {
        throw new Error(response.error);
      }
      return mapDirectorySuggestionsToEntries(response);
    },
    enabled:
      mode === "file" &&
      Boolean(serverId) &&
      autocompleteCwd.length > 0 &&
      Boolean(client) &&
      isConnected,
    retry: false,
    staleTime: 15_000,
    // The last results stand in while the next ones load, only for the same directory.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === serverId && previousQuery.queryKey[2] === autocompleteCwd
        ? previous
        : undefined,
  });

  const commandsEmptyText = resolveCommandsEmptyText({ draft, t });
  const retryCommandsQuery = commandsQuery.retry;
  const retryCommands = useCallback(() => {
    retryCommandsQuery();
    // Pressing Retry takes focus on web; hand it back so the user keeps typing the command.
    onAutocompleteApplied?.();
  }, [onAutocompleteApplied, retryCommandsQuery]);
  const { options, status } = useMemo<AutocompleteMenu>(() => {
    if (!isMenuVisible) return { options: [], status: null };
    if (mode === "argument") {
      return withEmptyStatus(argumentAutocomplete.options, argumentAutocomplete.hint ?? "");
    }
    const buildOptions = () =>
      buildAutocompleteOptions({
        activeFileMention,
        commandFilterQuery,
        commands: commandsQuery.commands,
        pluginCommands: pluginClientSlashCommands,
        pluginNames,
        activeSlashCommand,
        fileSuggestions: fileSuggestionsQuery.data ?? [],
        isDraftContext,
        supportsAgentFork,
        mode,
        t,
      });
    if (mode === "file") {
      return resolveFileMenu({
        options: buildOptions,
        isPending: fileSuggestionsQuery.isPending,
        isLoading: fileSuggestionsQuery.isLoading,
        error: fileSuggestionsQuery.error,
        t,
      });
    }
    return resolveCommandMenu({
      commandsState,
      isFetching: commandsQuery.isFetching,
      options: buildOptions,
      providerLabel,
      error: commandsQuery.error,
      onRetry: retryCommands,
      emptyText: commandsEmptyText,
      t,
    });
  }, [
    activeFileMention,
    activeSlashCommand,
    argumentAutocomplete,
    commandFilterQuery,
    commandsEmptyText,
    commandsQuery.commands,
    commandsQuery.error,
    commandsQuery.isFetching,
    commandsState,
    fileSuggestionsQuery.data,
    fileSuggestionsQuery.error,
    fileSuggestionsQuery.isLoading,
    fileSuggestionsQuery.isPending,
    isDraftContext,
    isMenuVisible,
    mode,
    pluginClientSlashCommands,
    pluginNames,
    providerLabel,
    retryCommands,
    supportsAgentFork,
    t,
  ]);

  useRevalidateCommandsOnMiss({
    mode,
    isMenuVisible,
    commandsState,
    query: commandFilterQuery,
    optionCount: options.length,
    revalidateForMiss: commandsQuery.revalidateForMiss,
  });

  const onSelectOption = useCallback(
    (option: AutocompleteOption, snapshot?: AgentAutocompleteInputSnapshot) => {
      const selected = option as AgentAutocompleteOption;
      if (selected.type === "argument_choice") {
        const nextInput = applyArgumentChoice({
          value: selected.value,
          snapshot,
          userInput,
          activeSlashArgument,
        });
        if (nextInput !== null) {
          setUserInput(nextInput);
          onAutocompleteApplied?.();
        }
        return;
      }
      const current = resolveAgentAutocompleteSnapshot({
        input: snapshot,
        userInput,
        cursorIndex,
        activeSlashCommand,
        activeFileMention,
      });
      const selectedIsCommand =
        selected.type === "client_command" ||
        selected.type === "plugin_command" ||
        selected.type === "provider_command";
      if (snapshot && selectedIsCommand && !current.slashCommand) return;
      if (
        selected.type === "client_command" &&
        selected.command.execution === "immediate" &&
        canExecuteClientSlashCommand &&
        onClientSlashCommand
      ) {
        onClientSlashCommand(selected.command);
        return;
      }

      if (selectedIsCommand) {
        const command = `/${selected.id}`;
        if (!current.slashCommand) {
          setUserInput(`${command} `);
          onAutocompleteApplied?.();
          return;
        }

        const next = insertPickedToken({
          text: current.text,
          range: current.slashCommand,
          token: command,
        });
        setUserInput(next.text, next.selection);
        onAutocompleteApplied?.();
        return;
      }

      if (!current.fileMention) return;
      const mention = formatFileMention(selected.entryPath);
      const next = insertPickedToken({
        text: current.text,
        range: current.fileMention,
        token: mention,
      });
      setUserInput(next.text, next.selection);
      onAutocompleteApplied?.();
    },
    [
      canExecuteClientSlashCommand,
      onAutocompleteApplied,
      onClientSlashCommand,
      setUserInput,
      userInput,
      cursorIndex,
      activeFileMention,
      activeSlashArgument,
      activeSlashCommand,
    ],
  );

  const selectOptionFromKeyPress = useCallback(
    (option: AutocompleteOption, event?: AgentAutocompleteKeyPressEvent) => {
      // The cursor reaches the menu after paint, so a key can land while the options still
      // belong to an older query. Never pick from that list. A click picks what the user sees.
      if (event) {
        const at = { text: event.input.text, cursorIndex: event.input.selection.start };
        const isOlder =
          (mode === "command" &&
            !isSameSlashCommand(findActiveSlashCommand(at), activeSlashCommand)) ||
          (mode === "argument" &&
            !isSameSlashArgument(findActiveSlashArgument(at), activeSlashArgument));
        if (isOlder) return;
      }
      onSelectOption(option, event?.input);
    },
    [activeSlashArgument, activeSlashCommand, mode, onSelectOption],
  );

  const { selectedIndex, onKeyPress: onMenuKeyPress } = useAutocomplete({
    isVisible: isMenuVisible,
    options,
    query: resolveAutocompleteQuery({
      mode,
      commandFilterQuery,
      fileFilterQuery,
      argument: activeSlashArgument,
    }),
    scope: targetKey,
    onSelectOption: selectOptionFromKeyPress,
    enterSelects: argumentAutocomplete.enterSelects,
  });
  const onKeyPress = useCallback(
    (event: AgentAutocompleteKeyPressEvent) => {
      // The menu can still be up for a word that is finished, as it follows the cursor after paint.
      // The key is the message's then: Enter sends it.
      const { text, selection } = event.input;
      const at = { text, cursorIndex: selection.start };
      const argument = findActiveSlashArgument(at);
      const choices = buildArgumentAutocomplete({
        argument,
        commands: commandsQuery.commands,
        pluginCommands: pluginClientSlashCommands,
        isDraftContext,
        supportsAgentFork,
      });
      const takesArgument =
        choices.options.length > 0 &&
        (isSameSlashArgument(argument, activeSlashArgument) ||
          choices.enterSelects ||
          event.key !== "Enter");
      const isWordOpen =
        findActiveFileMention(at) !== null || findActiveSlashCommand(at) !== null || takesArgument;
      return isWordOpen && onMenuKeyPress(event);
    },
    [
      activeSlashArgument,
      commandsQuery.commands,
      isDraftContext,
      onMenuKeyPress,
      pluginClientSlashCommands,
      supportsAgentFork,
    ],
  );

  // The command list counts as open from the `/` on, also while its commands still load.
  const isOpen = isMenuVisible || isCommandMenuOpen;
  const dismiss = () => {
    if (isOpen) closeList();
    return isOpen;
  };

  return {
    isVisible: isMenuVisible,
    options,
    selectedIndex,
    status,
    onSelectOption,
    onKeyPress,
    dismiss,
  };
}

// `/` at the start of the text or after whitespace, with a name begun after it.
const COMMAND_CANDIDATE = /(?:^|\s)\/[^\s/"']/;

const NO_PLUGIN_COMMANDS: readonly PluginClientSlashCommand[] = [];

/** Whether `text` holds something that could be a command or skill once the list is known. */
export function hasCommandCandidate(text: string): boolean {
  return COMMAND_CANDIDATE.test(text);
}

export interface UsePromptTokenizerInput {
  serverId: string;
  agentId: string;
  draft?: DraftCommandTarget;
  pluginClientSlashCommands?: readonly PluginClientSlashCommand[];
  listCommands: boolean;
}

/**
 * The tokenizer that shows the agent's files, commands and skills as pills. It lists the agent's
 * commands only while `listCommands` is set, such as while the prompt holds a `/` that could be a
 * command, and changes identity only when the set of names changes.
 */
export function usePromptTokenizer(input: UsePromptTokenizerInput): PromptTokenizer {
  const {
    serverId,
    agentId,
    draft,
    pluginClientSlashCommands = NO_PLUGIN_COMMANDS,
    listCommands,
  } = input;
  const { isDraftContext, canListCommands, canLoadCommands, commandsQuery } = useCommandCatalog({
    serverId,
    agentId,
    draft,
    load: listCommands,
  });
  const supportsAgentFork = useHostFeature(serverId, "agentFork");
  const hasCommands = canLoadCommands && canListCommands;
  const commands = commandsQuery.commands;
  const promptCommands = useMemo(
    () =>
      hasCommands
        ? promptCommandsOf(
            availableCommandsOf({
              commands,
              pluginCommands: pluginClientSlashCommands,
              isDraftContext,
              supportsAgentFork,
            }),
          )
        : NO_PROMPT_COMMANDS,
    [commands, hasCommands, isDraftContext, pluginClientSlashCommands, supportsAgentFork],
  );
  return useTokenizerFor(promptCommands);
}

/**
 * One tokenizer per distinct command list. A new list can hold the same names, so it is compared by
 * value: a new tokenizer makes the editor read its pills again.
 */
function useTokenizerFor(commands: PromptCommands): PromptTokenizer {
  const key = JSON.stringify(commands);
  const [built, setBuilt] = useState(() => ({ key, tokenizer: createPromptTokenizer(commands) }));
  if (built.key === key) return built.tokenizer;
  const next = { key, tokenizer: createPromptTokenizer(commands) };
  setBuilt(next);
  return next.tokenizer;
}
