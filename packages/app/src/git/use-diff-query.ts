import { shareCheckoutDiff } from "./diff-sharing";
import { useSessionStore } from "@/stores/session-store";
import { useMemo } from "react";
import { useRetainedPanelActive, useRetainedPanelOpensNext } from "@/components/retained-panel";
import { useReplicaQuery } from "@/data/query";
import { useFirstScreenAhead } from "./first-screen-ahead";
import { checkoutDiffPushRoute } from "@/data/push-router";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import {
  checkoutDiffComparisonError,
  deriveCheckoutDiffResult,
  type CheckoutDiffSnapshot,
} from "./diff-snapshot";
export { deriveCheckoutDiffResult } from "./diff-snapshot";
import type { ParsedDiffFile } from "@getpaseo/protocol/messages";
import { checkoutDiffQueryKey } from "@/git/query-keys";

interface UseCheckoutDiffQueryOptions {
  serverId: string;
  cwd: string;
  mode: "uncommitted" | "base" | "all";
  baseRef?: string;
  ignoreWhitespace?: boolean;
  enabled?: boolean;
  queryScope?: string;
  /** Keeps the first screen of files ready while the panel is hidden and opens next. */
  readsAhead?: boolean;
}

type CheckoutDiffQueryPayload = CheckoutDiffSnapshot;

// Re-export the canonical protocol type so all consumers share one definition.
export type { ParsedDiffFile };
export type DiffHunk = ParsedDiffFile["hunks"][number];
export type DiffLine = DiffHunk["lines"][number];
export type HighlightToken = NonNullable<DiffLine["tokens"]>[number];

function normalizeCheckoutDiffCompare(compare: {
  mode: "uncommitted" | "base" | "all";
  baseRef?: string;
  ignoreWhitespace?: boolean;
}): { mode: "uncommitted" | "base" | "all"; baseRef?: string; ignoreWhitespace?: boolean } {
  const ignoreWhitespace = compare.ignoreWhitespace === true;
  if (compare.mode === "uncommitted") {
    return { mode: "uncommitted", ignoreWhitespace };
  }
  const trimmedBaseRef = compare.baseRef?.trim();
  return trimmedBaseRef
    ? { mode: compare.mode, baseRef: trimmedBaseRef, ignoreWhitespace }
    : { mode: compare.mode, ignoreWhitespace };
}

export function useCheckoutDiffQuery({
  serverId,
  cwd,
  mode,
  baseRef,
  ignoreWhitespace,
  enabled = true,
  queryScope,
  readsAhead = false,
}: UseCheckoutDiffQueryOptions) {
  // COMPAT(checkoutDiffAll): added in v0.12.0, remove after 2027-04-21 once host floor includes All changes.
  const allSupported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.checkoutDiffAll === true,
  );
  const requiresUpdate = mode === "all" && !allSupported;
  const retainedPanelActive = useRetainedPanelActive();
  const isShown = enabled && retainedPanelActive;
  const isConnected = useHostRuntimeIsConnected(serverId);
  const normalizedCompare = useMemo(
    () => normalizeCheckoutDiffCompare({ mode, baseRef, ignoreWhitespace }),
    [mode, baseRef, ignoreWhitespace],
  );
  const compareMode = normalizedCompare.mode;
  const compareBaseRef = normalizedCompare.baseRef;
  const compareIgnoreWhitespace = normalizedCompare.ignoreWhitespace;
  const queryKey = useMemo(() => {
    const comparisonKey = checkoutDiffQueryKey(
      serverId,
      cwd,
      compareMode,
      compareBaseRef,
      compareIgnoreWhitespace,
    );
    const normalizedScope = queryScope?.trim();
    return normalizedScope ? [...comparisonKey, "scope", normalizedScope] : comparisonKey;
  }, [serverId, cwd, compareMode, compareBaseRef, compareIgnoreWhitespace, queryScope]);
  const subscriptionId = useMemo(() => `checkoutDiff:${JSON.stringify(queryKey)}`, [queryKey]);
  const canReadFirstFile = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.diffFirstScreenOnly === true,
  );
  const opensNext = useRetainedPanelOpensNext();
  const isAhead = useFirstScreenAhead(readsAhead && enabled && opensNext && canReadFirstFile);
  const queryEnabled = isShown || isAhead;
  const comparisonError =
    queryEnabled && isConnected ? checkoutDiffComparisonError(normalizedCompare) : null;
  const routeEnabled = Boolean(
    queryEnabled && isConnected && cwd && !requiresUpdate && !comparisonError,
  );

  const query = useReplicaQuery<CheckoutDiffQueryPayload>({
    queryKey,
    structuralSharing: shareCheckoutDiff,
    enabled: routeEnabled,
    pushEvent: "checkout_diff_update",
    meta: checkoutDiffPushRoute({
      enabled: routeEnabled,
      serverId,
      subscriptionId,
      cwd,
      compare: {
        mode: compareMode,
        ...(compareBaseRef ? { baseRef: compareBaseRef } : {}),
        ignoreWhitespace: compareIgnoreWhitespace,
      },
      firstScreenOnly: isAhead,
    }),
  });

  const boundaryError =
    requiresUpdate && isConnected
      ? { code: "UNKNOWN" as const, message: "Update the host to view All changes" }
      : comparisonError;
  return deriveCheckoutDiffResult(
    boundaryError
      ? { requestId: "unavailable", cwd, files: [], error: boundaryError }
      : (query.data ?? null),
  );
}
