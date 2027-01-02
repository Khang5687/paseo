import { useCallback, useMemo } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useLocalQuery } from "@/data/query";
import { useTranslation } from "react-i18next";
import { useStableEvent } from "@/hooks/use-stable-event";
import type { OpenFileDisposition } from "@/workspace/file-open";
import { shouldRouteWorkspaceUrlToProxiedBrowser } from "@/desktop/browser/proxy";
import { openExternalUrl } from "@/utils/open-external-url";
import { formatFileLinkTooltipPath } from "./tooltip-path";
import { normalizeInlinePathTarget, type InlinePathTarget } from "./parse";
import { resolveInlinePathDestination } from "./path-open";
import { chooseFileFrom } from "./file-link-choice";
import {
  FileLinkPickCancelledError,
  lookupFileCandidatesOnDaemon,
  matchKnownFileTargets,
  resolveFileLinkCandidates,
  type FileLinkLadderInput,
} from "./ladder";
import {
  useAssistantFileLinkResolverContext,
  type AssistantFileLinkResolverConfig,
  type AssistantFileLinkResolverContextValue,
} from "./provider";
import {
  classifyForResolution,
  getAssistantFileLinkToken,
  UnresolvedFileLinkError,
  type AssistantFileLinkResolution,
  type AssistantFileLinkSource,
  type AssistantFileLinkContext,
} from "./resolver";

export interface UseFileLinkResult {
  target: InlinePathTarget | null;
  /**
   * The file this link names before any daemon lookup, or null when it is not a local file.
   * An ambiguous token's real path is only known after `resolveFile`.
   */
  fileCandidate: InlinePathTarget | null;
  tooltipPath: string | null;
  onHoverIn: () => void;
  onPress: () => void;
  open: (source: AssistantFileLinkSource, disposition: OpenFileDisposition) => void;
  /**
   * The link's file, looked up through the ladder when the token is ambiguous. Asks which file
   * the link means when several match, and rejects with `FileLinkPickCancelledError` when the
   * user dismisses the question.
   */
  resolveFile: () => Promise<InlinePathTarget>;
}

export interface AssistantFileLinkActions {
  open(source: AssistantFileLinkSource, disposition: OpenFileDisposition): void;
  canOpen(source: AssistantFileLinkSource): boolean;
  canResolveFile(source: AssistantFileLinkSource): boolean;
  /** What a link names, for offering actions on it. Null when Paseo does nothing with it. */
  inspect(source: AssistantFileLinkSource): AssistantFileLinkInspection | null;
}

export interface AssistantFileLinkPath {
  /** Workspace-relative inside the workspace, absolute or `~/` outside it. */
  path: string;
  kind: "file" | "directory";
}

export type AssistantFileLinkInspection =
  | { kind: "url"; url: string }
  | {
      kind: "path";
      /** What the link says, before the host has been asked. */
      written: AssistantFileLinkPath;
      /** Where it actually leads, or null when nothing matches. */
      lookup(): Promise<AssistantFileLinkPath | null>;
      /** Tells the user `lookup` found nothing. */
      reportNotFound(): void;
    };

interface AssistantFileLinkLookupKey {
  query: string;
  path: string;
  lineStart: number | null;
  lineEnd: number | null;
  /** The extra roots the lookup searches, joined. */
  roots: string;
  /** Whether the lookup also searches Git-ignored files. */
  ignored: boolean;
}

type AssistantFileLinkQueryKey = readonly [
  "assistantFileLink",
  string | null,
  string | null,
  AssistantFileLinkLookupKey | null,
];

type NeedsLookupResolution = Extract<AssistantFileLinkResolution, { kind: "needsLookup" }>;

const DISABLED_QUERY_KEY = ["assistantFileLink", null, null, null] as const;

function useOpenAssistantFileLink(
  context: AssistantFileLinkResolverContextValue,
  queryClient: ReturnType<typeof useQueryClient>,
  t: ReturnType<typeof useTranslation>["t"],
) {
  return useStableEvent((nextSource: AssistantFileLinkSource, disposition: OpenFileDisposition) => {
    openAssistantFileLink({
      source: nextSource,
      disposition,
      context,
      queryClient,
      formatNoFileFoundMessage: (token) => t("common.errors.noFileFound", { token }),
      openFailedMessage: t("workspace.linkActions.openFailed"),
    });
  });
}

export function useFileLink(source: AssistantFileLinkSource): UseFileLinkResult {
  const { t } = useTranslation();
  const context = useAssistantFileLinkResolverContext();
  const queryClient = useQueryClient();
  const stableSource = useStableSource(source);
  const activeConfig = context.configRef.current;
  const workspaceRoot = activeConfig.workspaceRoot;
  const relativePathBase = activeConfig.relativePathBase;
  const serverId = activeConfig.serverId;
  const searchRoots = activeConfig.searchRoots;
  const searchIgnored = context.supportsIgnoredLookup();
  const resolution = useMemo(
    () =>
      classifyForResolution(stableSource, {
        workspaceRoot,
        relativePathBase,
      }),
    [stableSource, workspaceRoot, relativePathBase],
  );
  const queryKey = useMemo(
    () =>
      resolution.kind === "needsLookup"
        ? assistantFileLinkQueryKey({
            serverId,
            workspaceRoot,
            searchRoots,
            searchIgnored,
            resolution,
          })
        : DISABLED_QUERY_KEY,
    [resolution, searchIgnored, searchRoots, serverId, workspaceRoot],
  );

  const fetchLookup = useStableEvent(() => {
    if (resolution.kind !== "needsLookup") {
      throw new Error("Assistant file link lookup requested for a sync link.");
    }
    return fetchDaemonCandidates(
      buildLadderInput({ resolution, config: context.configRef.current, context }),
      resolution.token,
    );
  });

  const query = useLocalQuery({
    queryKey,
    queryFn: fetchLookup,
    enabled: false,
    dataShape: "value",
    staleTimeMs: "untilInvalidated",
    refetchOnMount: false,
    retry: 0,
  });

  const open = useOpenAssistantFileLink(context, queryClient, t);

  const onHoverIn = useStableEvent(() => {
    if (resolution.kind !== "needsLookup") {
      return;
    }

    void queryClient.prefetchQuery({
      queryKey,
      queryFn: fetchLookup,
      retry: 0,
      staleTime: Infinity,
    });
  });

  const onPress = useStableEvent(() => {
    open(stableSource, "preferred");
  });

  const knownTargets = useMemo(
    () =>
      resolution.kind === "needsLookup"
        ? matchKnownFileTargets(
            buildLadderInput({ resolution, config: context.configRef.current, context }),
          )
        : [],
    [context, resolution],
  );

  const target = useMemo(() => {
    if (resolution.kind === "resolved") {
      return resolution.value.kind === "file" ? resolution.value.target : null;
    }
    // Several matches leave the link ambiguous until the user picks one.
    const candidates = knownTargets.length > 0 ? knownTargets : (query.data ?? []);
    return candidates.length === 1 ? candidates[0] : null;
  }, [knownTargets, query.data, resolution]);

  const fileCandidate = useMemo(() => {
    if (resolution.kind === "needsLookup") {
      return resolution.target;
    }
    return resolution.value.kind === "file" ? resolution.value.target : null;
  }, [resolution]);

  const resolveFile = useStableEvent(async (): Promise<InlinePathTarget> => {
    if (resolution.kind === "needsLookup") {
      return resolveFileLinkLookup({
        resolution,
        config: context.configRef.current,
        context,
        queryClient,
      });
    }
    if (resolution.value.kind === "file") {
      return resolution.value.target;
    }
    throw new UnresolvedFileLinkError(getAssistantFileLinkToken(stableSource));
  });

  const tooltipPath = target ? formatFileLinkTooltipPath({ target, workspaceRoot }) : null;
  return useMemo(
    () => ({ target, fileCandidate, tooltipPath, onHoverIn, onPress, open, resolveFile }),
    [target, fileCandidate, tooltipPath, onHoverIn, onPress, open, resolveFile],
  );
}

export function useAssistantFileLinkActions(): AssistantFileLinkActions {
  const context = useAssistantFileLinkResolverContext();
  const queryClient = useQueryClient();
  const { t } = useTranslation();

  const open = useOpenAssistantFileLink(context, queryClient, t);
  const canOpen = useCallback(
    (source: AssistantFileLinkSource) =>
      canOpenAssistantFileLink(source, context.configRef.current),
    [context.configRef],
  );
  const canResolveFile = useCallback(
    (source: AssistantFileLinkSource) =>
      canResolveAssistantFileLinkToFile(source, context.configRef.current),
    [context.configRef],
  );
  const inspect = useStableEvent((source: AssistantFileLinkSource) =>
    inspectAssistantFileLink({
      source,
      context,
      queryClient,
      formatNoFileFoundMessage: (token) => t("common.errors.noFileFound", { token }),
    }),
  );

  return useMemo(
    () => ({ open, canOpen, canResolveFile, inspect }),
    [open, canOpen, canResolveFile, inspect],
  );
}

function inspectAssistantFileLink(input: {
  source: AssistantFileLinkSource;
  context: AssistantFileLinkResolverContextValue;
  queryClient: ReturnType<typeof useQueryClient>;
  formatNoFileFoundMessage: (token: string) => string;
}): AssistantFileLinkInspection | null {
  const { serverId, workspaceRoot, relativePathBase, client } = input.context.configRef.current;
  const resolution = classifyForResolution(input.source, { workspaceRoot, relativePathBase });
  if (resolution.kind === "resolved" && resolution.value.kind !== "file") {
    return resolution.value.kind === "external" ? { kind: "url", url: resolution.value.url } : null;
  }
  const target =
    resolution.kind === "needsLookup"
      ? resolution.target
      : (resolution.value as { kind: "file"; target: InlinePathTarget }).target;
  const written = normalizeInlinePathTarget(target.path, workspaceRoot);
  if (!written) return null;

  const lookup = async (): Promise<AssistantFileLinkPath | null> => {
    try {
      const found =
        resolution.kind === "needsLookup"
          ? await resolveFileLinkLookup({
              resolution,
              config: input.context.configRef.current,
              context: input.context,
              queryClient: input.queryClient,
            })
          : target;
      const destination = await resolveInlinePathDestination({
        target: found,
        workspaceRoot: workspaceRoot ?? "",
        resolveRelativeFiles: true,
        client: client?.listDirectory
          ? {
              listDirectory: client.listDirectory.bind(client),
              getDirectorySuggestions: input.context.getDirectorySuggestions,
            }
          : null,
      });
      if (!destination) return null;
      return destination.kind === "file"
        ? { path: destination.location.path, kind: "file" }
        : { path: destination.path, kind: "directory" };
    } catch {
      return null;
    }
  };

  return {
    kind: "path",
    // Parsing drops a trailing slash from the path; the link as written still has it.
    written: {
      path: written.file ?? written.directory,
      kind: written.file && !target.raw.endsWith("/") ? "file" : "directory",
    },
    lookup,
    reportNotFound: () => {
      void dispatchUnresolvedError({
        error: null,
        noFileFoundMessage: input.formatNoFileFoundMessage(
          resolution.kind === "needsLookup" ? resolution.token : target.raw,
        ),
        capturedServerId: serverId,
        capturedWorkspaceRoot: workspaceRoot,
        context: input.context,
      });
    },
  };
}

function openAssistantFileLink(input: {
  source: AssistantFileLinkSource;
  disposition: OpenFileDisposition;
  context: AssistantFileLinkResolverContextValue;
  queryClient: QueryClient;
  formatNoFileFoundMessage: (token: string) => string;
  openFailedMessage: string;
}): void {
  const capturedConfig = input.context.configRef.current;
  const capturedResolution = classifyForResolution(input.source, {
    workspaceRoot: capturedConfig.workspaceRoot,
    relativePathBase: capturedConfig.relativePathBase,
  });

  if (capturedResolution.kind === "resolved") {
    void dispatchResolvedLink({
      resolution: capturedResolution,
      disposition: input.disposition,
      capturedServerId: capturedConfig.serverId,
      capturedWorkspaceRoot: capturedConfig.workspaceRoot,
      context: input.context,
      openFailedMessage: input.openFailedMessage,
    });
    return;
  }

  const run = async () => {
    try {
      const target = await resolveFileLinkLookup({
        resolution: capturedResolution,
        config: capturedConfig,
        context: input.context,
        queryClient: input.queryClient,
      });
      await dispatchFileTarget({
        target,
        disposition: input.disposition,
        capturedServerId: capturedConfig.serverId,
        capturedWorkspaceRoot: capturedConfig.workspaceRoot,
        context: input.context,
      });
    } catch (error) {
      if (error instanceof FileLinkPickCancelledError) return;
      await dispatchUnresolvedError({
        error,
        noFileFoundMessage: input.formatNoFileFoundMessage(capturedResolution.token),
        capturedServerId: capturedConfig.serverId,
        capturedWorkspaceRoot: capturedConfig.workspaceRoot,
        context: input.context,
      });
    }
  };

  void run();
}

function buildLadderInput(input: {
  resolution: NeedsLookupResolution;
  config: AssistantFileLinkResolverConfig;
  context: AssistantFileLinkResolverContextValue;
}): FileLinkLadderInput {
  return {
    query: input.resolution.ambiguousQuery,
    target: input.resolution.target,
    cwd: input.config.workspaceRoot?.trim() ?? "",
    extraRoots: input.config.searchRoots ?? [],
    knownPaths: input.config.getKnownFilePaths?.() ?? [],
    searchIgnored: input.context.supportsIgnoredLookup(),
    getDirectorySuggestions: input.context.getDirectorySuggestions,
  };
}

/** The daemon steps of the ladder. A miss throws so a file created later is looked up again. */
async function fetchDaemonCandidates(
  ladder: FileLinkLadderInput,
  token: string,
): Promise<InlinePathTarget[]> {
  if (!ladder.cwd) throw new UnresolvedFileLinkError(token);
  const found = await lookupFileCandidatesOnDaemon(ladder);
  if (found.length === 0) throw new UnresolvedFileLinkError(token);
  return found;
}

/**
 * Walks the ladder for a link that needs a lookup and settles on one file: the only match, or the
 * one the user picks when several match. Rejects with `UnresolvedFileLinkError` when nothing
 * matches and `FileLinkPickCancelledError` when the user dismisses the question.
 */
export async function resolveFileLinkLookup(input: {
  resolution: NeedsLookupResolution;
  config: AssistantFileLinkResolverConfig;
  context: AssistantFileLinkResolverContextValue;
  queryClient: QueryClient;
}): Promise<InlinePathTarget> {
  const { resolution, config, context, queryClient } = input;
  const ladder = buildLadderInput({ resolution, config, context });
  if (!ladder.cwd) throw new UnresolvedFileLinkError(resolution.token);
  const queryKey = assistantFileLinkQueryKey({
    serverId: config.serverId,
    workspaceRoot: config.workspaceRoot,
    searchRoots: config.searchRoots,
    searchIgnored: ladder.searchIgnored,
    resolution,
  });
  const candidates = await resolveFileLinkCandidates(ladder, async (lookupInput) => {
    try {
      return await queryClient.fetchQuery({
        queryKey,
        queryFn: () => fetchDaemonCandidates(lookupInput, resolution.token),
        retry: 0,
        staleTime: Infinity,
      });
    } catch (error) {
      if (error instanceof UnresolvedFileLinkError) return [];
      throw error;
    }
  });
  if (candidates.length === 0) throw new UnresolvedFileLinkError(resolution.token);
  if (candidates.length === 1) return candidates[0];
  const chosen = await chooseFileFrom({
    paths: candidates.map((candidate) => candidate.path),
    workspaceRoot: ladder.cwd,
  });
  const picked = candidates.find((candidate) => candidate.path === chosen);
  if (!picked) throw new FileLinkPickCancelledError();
  return picked;
}

function canOpenAssistantFileLink(
  source: AssistantFileLinkSource,
  context: AssistantFileLinkContext,
): boolean {
  const resolution = classifyForResolution(source, context);
  return resolution.kind === "needsLookup" || resolution.value.kind !== "ignored";
}

function canResolveAssistantFileLinkToFile(
  source: AssistantFileLinkSource,
  context: AssistantFileLinkContext,
): boolean {
  const resolution = classifyForResolution(source, context);
  return resolution.kind === "needsLookup" || resolution.value.kind === "file";
}

function useStableSource(source: AssistantFileLinkSource): AssistantFileLinkSource {
  const { href, text, title, markup, sourceInfo, sourceType } = source;
  return useMemo(
    () => ({ href, text, title, markup, sourceInfo, sourceType }),
    [href, text, title, markup, sourceInfo, sourceType],
  );
}

function assistantFileLinkQueryKey(input: {
  serverId?: string;
  workspaceRoot?: string;
  searchRoots?: readonly string[];
  searchIgnored: boolean;
  resolution: NeedsLookupResolution;
}): AssistantFileLinkQueryKey {
  return [
    "assistantFileLink",
    input.serverId ?? null,
    input.workspaceRoot ?? null,
    {
      query: input.resolution.ambiguousQuery,
      path: input.resolution.target.path,
      lineStart: input.resolution.target.lineStart ?? null,
      lineEnd: input.resolution.target.lineEnd ?? null,
      roots: (input.searchRoots ?? []).join("\n"),
      ignored: input.searchIgnored,
    },
  ];
}

async function dispatchResolvedLink(input: {
  resolution: Extract<AssistantFileLinkResolution, { kind: "resolved" }>;
  disposition: OpenFileDisposition;
  capturedServerId?: string;
  capturedWorkspaceRoot?: string;
  context: AssistantFileLinkResolverContextValue;
  openFailedMessage: string;
}) {
  const { value } = input.resolution;
  if (value.kind === "file") {
    await dispatchFileTarget({
      target: value.target,
      disposition: input.disposition,
      capturedServerId: input.capturedServerId,
      capturedWorkspaceRoot: input.capturedWorkspaceRoot,
      context: input.context,
    });
    return;
  }
  if (value.kind === "external") {
    await dispatchExternalUrl({
      url: value.url,
      capturedServerId: input.capturedServerId,
      capturedWorkspaceRoot: input.capturedWorkspaceRoot,
      context: input.context,
      openFailedMessage: input.openFailedMessage,
    });
  }
}

async function dispatchFileTarget(input: {
  target: InlinePathTarget;
  disposition: OpenFileDisposition;
  capturedServerId?: string;
  capturedWorkspaceRoot?: string;
  context: AssistantFileLinkResolverContextValue;
}) {
  const current = input.context.configRef.current;
  if (
    current.serverId !== input.capturedServerId ||
    current.workspaceRoot !== input.capturedWorkspaceRoot
  ) {
    return;
  }
  current.onOpenWorkspaceFile?.(input.target, input.disposition);
}

async function dispatchExternalUrl(input: {
  url: string;
  capturedServerId?: string;
  capturedWorkspaceRoot?: string;
  context: AssistantFileLinkResolverContextValue;
  openFailedMessage: string;
}) {
  const current = input.context.configRef.current;
  if (
    current.serverId !== input.capturedServerId ||
    current.workspaceRoot !== input.capturedWorkspaceRoot
  ) {
    return;
  }
  if (
    current.onOpenBrowserUrl &&
    current.serverId &&
    shouldRouteWorkspaceUrlToProxiedBrowser({ serverId: current.serverId, url: input.url })
  ) {
    current.onOpenBrowserUrl(input.url);
    return;
  }
  try {
    await openExternalUrl(input.url);
  } catch (error) {
    console.warn("[AssistantFileLink] Failed to open external URL", error);
    current.toast?.show(input.openFailedMessage, { variant: "error" });
  }
}

async function dispatchUnresolvedError(input: {
  error: unknown;
  noFileFoundMessage: string;
  capturedServerId?: string;
  capturedWorkspaceRoot?: string;
  context: AssistantFileLinkResolverContextValue;
}) {
  const current = input.context.configRef.current;
  if (
    current.serverId !== input.capturedServerId ||
    current.workspaceRoot !== input.capturedWorkspaceRoot
  ) {
    return;
  }
  current.toast?.show(input.noFileFoundMessage, {
    variant: "error",
    testID: "assistant-file-link-not-found-toast",
  });
}
