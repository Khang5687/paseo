import type { DiffState, OwnedSubscription, SubscriptionObserver } from "@getpaseo/client";
import { QueryClient, QueryObserver, skipToken } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MutableDaemonConfig, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { deriveCheckoutDiffResult, type CheckoutDiffSnapshot } from "@/git/diff-snapshot";
import { shareCheckoutDiff } from "@/git/diff-sharing";
import { checkoutDiffQueryKey } from "@/git/query-keys";
import { buildTerminalsQueryKey } from "@/screens/workspace/terminals/state";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import { daemonPairingOfferQueryKey } from "@/data/daemon-pairing";
import { providersSnapshotQuery, providersSnapshotQueryKey } from "@/data/providers-snapshot";
import { withFreshness } from "@/data/query";
import { createProviderSnapshotCache } from "@/data/provider-snapshot-cache";
import { draftAgentCommandsQueryKey } from "@/agent-commands/cache";
import {
  applyProvidersSnapshotUpdate,
  checkoutDiffPushRoute,
  invalidateServerDataQueriesAfterReconnect,
  mountServerDataPushRouter,
  workspaceTerminalsPushRoute,
} from "@/data/push-router";
import { releasable } from "@/test/releasable";

type ProvidersSnapshotUpdateMessage = Extract<
  SessionOutboundMessage,
  { type: "providers_snapshot_update" }
>;
type CheckoutDiffUpdateMessage = Extract<SessionOutboundMessage, { type: "checkout_diff_update" }>;
type SubscribeCheckoutDiffResponseMessage = Extract<
  SessionOutboundMessage,
  { type: "subscribe_checkout_diff_response" }
>;
type StatusMessage = Extract<SessionOutboundMessage, { type: "status" }>;
type TerminalsChangedMessage = Extract<SessionOutboundMessage, { type: "terminals_changed" }>;
type RouterMessage =
  | ProvidersSnapshotUpdateMessage
  | CheckoutDiffUpdateMessage
  | SubscribeCheckoutDiffResponseMessage
  | StatusMessage
  | TerminalsChangedMessage;
type RouterMessageType = RouterMessage["type"];
type RouterHandler = (message: RouterMessage) => void;
type RouterClient = Parameters<typeof mountServerDataPushRouter>[0]["client"];
type DiffFile = SubscribeCheckoutDiffResponseMessage["payload"]["files"][number];

const daemonConfig: MutableDaemonConfig = {
  relay: { enabled: false },
  mcp: { injectIntoAgents: true },
  browserTools: { enabled: false },
  providers: {},
  metadataGeneration: { providers: [] },
  autoArchiveAfterMerge: false,
  enableTerminalAgentHooks: false,
  appendSystemPrompt: "",
};

function createFakeClient(config: { rejectCheckoutDiffSubscribe?: boolean } = {}): {
  client: RouterClient;
  emit: <K extends RouterMessageType>(message: Extract<RouterMessage, { type: K }>) => void;
  subscribeCheckoutDiffCalls: Array<{
    cwd: string;
    compare: { mode: "uncommitted" | "base" | "all"; baseRef?: string; ignoreWhitespace?: boolean };
    subscriptionId: string;
  }>;
  unsubscribeCheckoutDiffCalls: string[];
  subscribeTerminalCalls: Array<{ cwd?: string; workspaceId?: string }>;
  unsubscribeTerminalCalls: Array<{ cwd?: string; workspaceId?: string }>;
} {
  const handlers: Record<RouterMessageType, RouterHandler[]> = {
    providers_snapshot_update: [],
    checkout_diff_update: [],
    subscribe_checkout_diff_response: [],
    status: [],
    terminals_changed: [],
  };
  const subscribeCheckoutDiffCalls: Array<{
    cwd: string;
    compare: { mode: "uncommitted" | "base" | "all"; baseRef?: string; ignoreWhitespace?: boolean };
    subscriptionId: string;
  }> = [];
  const unsubscribeCheckoutDiffCalls: string[] = [];
  const subscribeTerminalCalls: Array<{ cwd?: string; workspaceId?: string }> = [];
  const unsubscribeTerminalCalls: Array<{ cwd?: string; workspaceId?: string }> = [];

  function on<K extends RouterMessageType>(
    type: K,
    handler: (message: Extract<RouterMessage, { type: K }>) => void,
  ): () => void {
    const routerHandler: RouterHandler = (message) => {
      if (message.type === type) {
        handler(message as Extract<RouterMessage, { type: K }>);
      }
    };
    handlers[type].push(routerHandler);
    return () => {
      handlers[type] = handlers[type].filter((candidate) => candidate !== routerHandler);
    };
  }

  function emit<K extends RouterMessageType>(message: Extract<RouterMessage, { type: K }>): void {
    for (const handler of handlers[message.type]) {
      handler(message);
    }
  }

  function observe<T extends { subscriptionId: string }>(
    snapshot: T,
    types: RouterMessageType[],
    released: () => void,
    matches: (message: RouterMessage) => boolean = () => true,
  ): OwnedSubscription<T> {
    const observers = new Set<SubscriptionObserver<T>>();
    let active = true;
    let settleClosed!: () => void;
    const closed = new Promise<void>((resolve) => {
      settleClosed = resolve;
    });
    const cleanups = types.map((type) =>
      on(type, (message) => {
        if (!matches(message)) return;
        for (const observer of observers) {
          if (message.type === "subscribe_checkout_diff_response")
            observer.snapshot({ ...snapshot, ...message.payload });
          else observer.update(message);
        }
      }),
    );
    return {
      subscriptionId: snapshot.subscriptionId,
      ready: Promise.resolve(snapshot),
      closed,
      subscribe: (observer) => {
        observers.add(observer);
        observer.snapshot(snapshot);
        return () => {
          observers.delete(observer);
        };
      },
      release: async () => {
        if (!active) return;
        active = false;
        cleanups.forEach((cleanup) => cleanup());
        observers.clear();
        released();
        settleClosed();
      },
    };
  }

  return {
    client: {
      async getProvidersSnapshot() {
        throw new Error("Unexpected snapshot pull");
      },
      observeEvents: () =>
        observe(
          { subscriptionId: "events", requestId: "events", events: [] },
          ["status", "providers_snapshot_update"],
          () => {},
        ),
      observeDiff(input) {
        const cwd = input.cwd;
        let mode: "uncommitted" | "base" | "all" = "uncommitted";
        if (input.head.kind === "rev") mode = "base";
        else if (input.mergeBase) mode = "all";
        const compare = {
          mode,
          ...(input.base.kind === "rev" && input.base.rev !== "HEAD"
            ? { baseRef: input.base.rev }
            : {}),
          ignoreWhitespace: input.ignoreWhitespace,
        };
        const subscriptionId = `server-diff-${subscribeCheckoutDiffCalls.length + 1}`;
        subscribeCheckoutDiffCalls.push({ cwd, compare, subscriptionId });
        const handle = observe<SubscribeCheckoutDiffResponseMessage["payload"]>(
          { subscriptionId, cwd, files: [], error: null, requestId: "subscribe-checkout-diff" },
          ["checkout_diff_update", "subscribe_checkout_diff_response"],
          () => unsubscribeCheckoutDiffCalls.push(subscriptionId),
          (message) =>
            "subscriptionId" in message.payload &&
            message.payload.subscriptionId === subscriptionId,
        );
        const modern: OwnedSubscription<DiffState> = {
          ...handle,
          ready: Promise.resolve({
            phase: "ready",
            revision: 1,
            resolved: { baseSha: "", headSha: "", mergeBaseSha: "" },
            files: [],
            diffTooLarge: false,
            subscriptionId,
          }),
          subscribe: (observer) =>
            handle.subscribe({
              snapshot: (payload) =>
                observer.snapshot({
                  phase: "ready",
                  revision: 1,
                  resolved: { baseSha: "", headSha: "", mergeBaseSha: "" },
                  files: payload.files,
                  diffTooLarge: payload.diffTooLarge === true,
                  subscriptionId,
                }),
              update: (message) => {
                if (message.type === "checkout_diff_update")
                  observer.snapshot({
                    phase: "ready",
                    revision: 2,
                    resolved: { baseSha: "", headSha: "", mergeBaseSha: "" },
                    files: message.payload.files,
                    diffTooLarge: message.payload.diffTooLarge === true,
                    subscriptionId,
                  });
              },
            }),
        };
        if (!config.rejectCheckoutDiffSubscribe) return modern;
        return {
          ...modern,
          subscribe: (observer) => {
            queueMicrotask(() => observer.error?.(new Error("subscribe failed")));
            return () => {};
          },
        };
      },
      observeTerminals(input) {
        const { signal: _signal, ...query } = input;
        subscribeTerminalCalls.push(query);
        return observe(
          {
            ...query,
            subscriptionId: `terminal-${subscribeTerminalCalls.length}`,
            requestId: "terminals",
            terminals: [],
          },
          ["terminals_changed"],
          () => unsubscribeTerminalCalls.push(query),
          (message) => message.type === "terminals_changed" && message.payload.cwd === query.cwd,
        );
      },
    },
    emit,
    subscribeCheckoutDiffCalls,
    unsubscribeCheckoutDiffCalls,
    subscribeTerminalCalls,
    unsubscribeTerminalCalls,
  };
}

/** Matches the real diff observation: nothing is delivered until the stream publishes. */
type SubscribedDiffState = DiffState & { subscriptionId: string };

function createDiffStreamClient() {
  const subscriptions: Array<{
    compare: Parameters<RouterClient["observeDiff"]>[0];
    publish(state: DiffState): void;
    isReleased(): boolean;
  }> = [];
  const noSubscription = {
    subscriptionId: "none",
    ready: Promise.resolve(undefined as never),
    subscribe: () => () => {},
    ...releasable(),
  };
  const client: RouterClient = {
    async getProvidersSnapshot() {
      throw new Error("Unexpected snapshot pull");
    },
    observeEvents: () => noSubscription,
    observeTerminals: () => noSubscription,
    observeDiff(compare) {
      const observers = new Set<SubscriptionObserver<SubscribedDiffState>>();
      let released = false;
      const subscriptionId = `diff-${subscriptions.length + 1}`;
      subscriptions.push({
        compare,
        isReleased: () => released,
        publish: (state) => {
          if (released) return;
          for (const observer of observers) observer.snapshot({ ...state, subscriptionId });
        },
      });
      return {
        subscriptionId,
        ready: new Promise<never>(() => {}),
        subscribe: (observer: SubscriptionObserver<SubscribedDiffState>) => {
          observers.add(observer);
          return () => observers.delete(observer);
        },
        ...releasable(() => {
          released = true;
        }),
      };
    },
  };
  return { client, subscriptions, latest: () => subscriptions[subscriptions.length - 1]! };
}

function providerUpdate(generatedAt: string): ProvidersSnapshotUpdateMessage {
  return {
    type: "providers_snapshot_update",
    payload: {
      entries: [{ provider: "codex", status: "ready", enabled: true, models: [] }],
      generatedAt,
    },
  };
}

describe("server data push router", () => {
  it("keeps a visible diff subscribed when a hidden panel switches to the same comparison", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const cwd = "/repo";
    const options = (mode: "base" | "uncommitted", enabled: boolean) => {
      const queryKey = checkoutDiffQueryKey(
        serverId,
        cwd,
        mode,
        mode === "base" ? "main" : undefined,
      );
      return {
        queryKey,
        queryFn: skipToken as typeof skipToken,
        gcTime: Infinity,
        meta: checkoutDiffPushRoute({
          enabled,
          serverId,
          cwd,
          subscriptionId: `checkoutDiff:${JSON.stringify(queryKey)}`,
          compare: { mode, ...(mode === "base" ? { baseRef: "main" } : {}) },
        }),
      };
    };
    const visible = new QueryObserver(queryClient, options("base", true));
    const hidden = new QueryObserver(queryClient, options("base", false));
    const unsubscribeVisible = visible.subscribe(() => {});
    const unsubscribeHidden = hidden.subscribe(() => {});
    const unmount = mountServerDataPushRouter({ queryClient, client: fake.client, serverId });
    try {
      visible.setOptions(options("uncommitted", true));
      hidden.setOptions(options("uncommitted", false));
      const subscription = fake.subscribeCheckoutDiffCalls.findLast(
        (call) => call.compare.mode === "uncommitted",
      )!;
      const files = [
        {
          path: "README.md",
          isNew: false,
          isDeleted: false,
          additions: 1,
          deletions: 0,
          hunks: [],
        },
      ];
      fake.emit({
        type: "checkout_diff_update",
        payload: { subscriptionId: subscription.subscriptionId, cwd, files, error: null },
      });
      expect(queryClient.getQueryData(options("uncommitted", true).queryKey)).toMatchObject({
        files,
      });
      expect(fake.unsubscribeCheckoutDiffCalls).not.toContain(subscription.subscriptionId);

      unsubscribeVisible();
      expect(fake.unsubscribeCheckoutDiffCalls).toContain(subscription.subscriptionId);
    } finally {
      unsubscribeVisible();
      unsubscribeHidden();
      unmount();
      queryClient.clear();
    }
  });

  it("retains equal diff files without reconstructing changed file bodies", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "diff-sharing";
    const cwd = "/repo";
    const queryKey = checkoutDiffQueryKey(serverId, cwd, "uncommitted", undefined, false);
    const subscriptionId = "diff-sharing";
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: skipToken,
      meta: checkoutDiffPushRoute({
        enabled: true,
        serverId,
        cwd,
        subscriptionId,
        compare: { mode: "uncommitted" },
      }),
    });
    const unsubscribe = observer.subscribe(() => {});
    const unmount = mountServerDataPushRouter({ queryClient, client: fake.client, serverId });
    type Payload = SubscribeCheckoutDiffResponseMessage["payload"];
    const files: Payload["files"] = ["a.ts", "b.ts"].map((path) => ({
      path,
      isNew: true,
      isDeleted: false,
      additions: 2,
      deletions: 0,
      hunks: [
        {
          oldStart: 0,
          oldCount: 0,
          newStart: 1,
          newCount: 2,
          lines: [
            {
              type: "add",
              content: "const answer = 42",
              tokens: [
                { text: "const", style: "keyword" },
                { text: " answer = 42", style: null },
              ],
            },
            { type: "add", content: "answer", tokens: [{ text: "answer", style: null }] },
          ],
        },
      ],
    }));
    const publish = (incomingFiles: Payload["files"], requestId: string) => {
      fake.emit({
        type: "subscribe_checkout_diff_response",
        payload: {
          subscriptionId: fake.subscribeCheckoutDiffCalls[0]!.subscriptionId,
          cwd,
          files: incomingFiles,
          requestId,
          error: null,
        },
      });
      return queryClient.getQueryData<Payload>(queryKey)!;
    };
    try {
      const first = publish(files, "first");
      const same = publish(structuredClone(files), "reopen");
      expect(same.files).toBe(first.files);
      expect(same.requestId).toBe("diff:1:ready");
      const changed = structuredClone(files);
      changed[0]!.hunks[0]!.lines[0]!.tokens![0]!.style = "variable";
      const next = publish(changed, "edit");
      expect(next.files[1]).toBe(first.files[1]);
      expect(next.files[0]).toBe(changed[0]);
      expect(next.files[0]!.hunks[0]!.lines[0]!.tokens![0]!.style).toBe("variable");
      expect(publish([], "deleted").files).toEqual([]);
    } finally {
      unsubscribe();
      unmount();
      queryClient.clear();
    }
  });

  describe("the diff the Changes panel shows", () => {
    const serverId = "server-1";
    const cwd = "/repo";
    const queryKey = checkoutDiffQueryKey(serverId, cwd, "uncommitted", undefined, false);

    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    function diffFile(content: string, path = "README.md"): DiffFile {
      return {
        path,
        isNew: false,
        isDeleted: false,
        additions: 1,
        deletions: 0,
        hunks: [
          {
            oldStart: 1,
            oldCount: 1,
            newStart: 1,
            newCount: 1,
            lines: [{ type: "add", content, tokens: [{ text: content, style: null }] }],
          },
        ],
      };
    }

    function loadingState(
      revision: number,
      files: DiffFile[] = [],
      paths = ["README.md"],
      additions = 1,
    ): DiffState {
      return {
        phase: "loading",
        revision,
        entries: paths.map((path) => ({
          path,
          oldPath: null,
          change: "modified",
          content: "text",
          additions,
          deletions: 0,
        })),
        files,
      };
    }

    function pathsOf(files: { path: string }[]) {
      return files.map((file) => file.path);
    }

    function readyState(revision: number, files: DiffFile[]): DiffState {
      return {
        phase: "ready",
        revision,
        resolved: { baseSha: "", headSha: "", mergeBaseSha: "" },
        files,
        diffTooLarge: false,
      };
    }

    function mountChangesPanel(fake: ReturnType<typeof createDiffStreamClient>) {
      const queryClient = new QueryClient();
      const route = (enabled: boolean, firstScreenOnly = false) => ({
        queryKey,
        queryFn: skipToken as typeof skipToken,
        gcTime: Infinity,
        structuralSharing: shareCheckoutDiff,
        meta: checkoutDiffPushRoute({
          enabled,
          serverId,
          cwd,
          subscriptionId: `checkoutDiff:${JSON.stringify(queryKey)}`,
          compare: { mode: "uncommitted", ignoreWhitespace: false },
          firstScreenOnly,
        }),
      });
      const observer = new QueryObserver(queryClient, route(true));
      const unsubscribeObserver = observer.subscribe(() => {});
      const unmountRouter = mountServerDataPushRouter({
        queryClient,
        client: fake.client,
        serverId,
      });
      return {
        hide: () => observer.setOptions(route(false)),
        show: () => observer.setOptions(route(true)),
        getFirstFileReady: () => observer.setOptions(route(true, true)),
        openInAnotherPlace: () => new QueryObserver(queryClient, route(true)).subscribe(() => {}),
        writes: () => queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0,
        // What the Changes pane renders from.
        diff: () =>
          deriveCheckoutDiffResult(
            queryClient.getQueryData<CheckoutDiffSnapshot>(queryKey) ?? null,
          ),
        unmount: () => {
          unsubscribeObserver();
          unmountRouter();
          queryClient.clear();
        },
      };
    }

    it("keeps the painted diff through the reload when the daemon returns the same content", () => {
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      try {
        fake.latest().publish(readyState(1, [diffFile("same")]));
        const painted = panel.diff().files;
        expect(fake.subscriptions).toHaveLength(1);

        panel.hide();
        panel.show();
        expect(fake.subscriptions).toHaveLength(2);

        fake.latest().publish(loadingState(1));
        vi.runAllTimers();
        expect(panel.diff()).toMatchObject({ isLoading: false, entries: null });
        expect(panel.diff().files).toBe(painted);

        fake.latest().publish(readyState(1, [diffFile("same")]));
        expect(panel.diff().isLoading).toBe(false);
        expect(panel.diff().files).toBe(painted);
      } finally {
        panel.unmount();
      }
    });

    it("replaces the painted diff in one step when the daemon returns changed content", () => {
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      try {
        fake.latest().publish(readyState(1, [diffFile("before")]));
        const painted = panel.diff().files;

        panel.hide();
        panel.show();
        fake.latest().publish(loadingState(1));
        vi.runAllTimers();
        expect(panel.diff().isLoading).toBe(false);
        expect(panel.diff().files).toBe(painted);

        const changed = [diffFile("after")];
        fake.latest().publish(readyState(1, changed));
        expect(panel.diff().isLoading).toBe(false);
        expect(panel.diff().files).toEqual(changed);
      } finally {
        panel.unmount();
      }
    });

    it("reports loading with the announced entries when no content has been painted", () => {
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      try {
        expect(panel.diff().isLoading).toBe(true);

        fake.latest().publish(loadingState(1));
        vi.runAllTimers();
        expect(panel.diff()).toMatchObject({
          isLoading: true,
          files: [{ path: "README.md", additions: 1, isArriving: true }],
        });
        expect(panel.diff().entries).toHaveLength(1);

        fake.latest().publish(readyState(1, [diffFile("first")]));
        expect(panel.diff()).toMatchObject({ isLoading: false, entries: null });
        expect(panel.diff().files).toHaveLength(1);
      } finally {
        panel.unmount();
      }
    });

    it("keeps the first screen current while hidden, and on screen while the open panel loads", () => {
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      const paths = ["a.ts", "b.ts"];
      const [a, b] = [diffFile("a", "a.ts"), diffFile("b", "b.ts")];
      try {
        panel.getFirstFileReady();
        const ahead = fake.latest();
        expect(ahead.compare).toMatchObject({ firstScreenOnly: true });
        ahead.publish(loadingState(1, [], paths));
        ahead.publish(loadingState(1, [diffFile("old a", "a.ts")], paths));
        vi.runAllTimers();
        ahead.publish(loadingState(2, [a], paths));
        vi.runAllTimers();
        const ready = panel.diff().files;
        expect(ready).toEqual([a, expect.objectContaining({ path: "b.ts", isArriving: true })]);

        panel.show();
        expect(ahead.isReleased()).toBe(true);
        expect(fake.latest().compare).not.toHaveProperty("firstScreenOnly");
        fake.latest().publish(loadingState(1, [], paths));
        vi.runAllTimers();
        expect(panel.diff().files).toBe(ready);
        fake.latest().publish(readyState(1, [a, b]));
        expect(panel.diff().files[0]).toBe(ready[0]);
        expect(panel.diff()).toMatchObject({ isLoading: false, files: [a, b] });
      } finally {
        panel.unmount();
      }
    });

    it("asks for every file when an open panel reads the diff a closed one keeps ready", () => {
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      try {
        panel.getFirstFileReady();
        expect(fake.latest().compare).toMatchObject({ firstScreenOnly: true });
        const closeOther = panel.openInAnotherPlace();
        expect(fake.latest().compare).not.toHaveProperty("firstScreenOnly");
        closeOther();
        expect(fake.latest().compare).toMatchObject({ firstScreenOnly: true });
      } finally {
        panel.unmount();
      }
    });

    it.each([
      { change: "a file was added", list: { paths: ["a.ts", "b.ts", "c.ts"], additions: 1 } },
      { change: "a file was removed", list: { paths: ["a.ts"], additions: 1 } },
      { change: "a file has other counts", list: { paths: ["a.ts", "b.ts"], additions: 2 } },
    ])("drops the whole diff of an earlier visit when the list says $change", ({ list }) => {
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      const a = diffFile("a", "a.ts");
      try {
        fake.latest().publish(readyState(1, [a, diffFile("b", "b.ts")]));
        panel.hide();
        panel.getFirstFileReady();
        fake.latest().publish(loadingState(1, [a], list.paths, list.additions));
        vi.runAllTimers();
        expect(panel.diff().isLoading).toBe(true);
        expect(pathsOf(panel.diff().files)).toEqual(list.paths);
      } finally {
        panel.unmount();
      }
    });

    it("keeps the diff on an open panel until the new one is whole, also when the list differs", () => {
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      const [a, b, c] = [diffFile("a", "a.ts"), diffFile("b", "b.ts"), diffFile("c", "c.ts")];
      try {
        fake.latest().publish(readyState(1, [a, b]));
        panel.hide();
        panel.show();
        const shown = panel.diff().files;
        fake.latest().publish(loadingState(1, [diffFile("edited", "a.ts")], ["a.ts", "c.ts"]));
        vi.runAllTimers();
        expect(panel.diff().isLoading).toBe(false);
        expect(panel.diff().files).toBe(shown);
        fake.latest().publish(readyState(1, [a, c]));
        expect(panel.diff().files).toEqual([a, c]);
      } finally {
        panel.unmount();
      }
    });

    it("replaces the first screen of an earlier visit when other files fill it now", () => {
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      const [a, front] = [diffFile("a", "a.ts"), diffFile("front", "0.ts")];
      try {
        panel.getFirstFileReady();
        fake.latest().publish(loadingState(1, [a], ["a.ts", "b.ts"]));
        vi.runAllTimers();
        panel.hide();
        // He is back: a new file fills the first screen, so the host sends no lines of a.ts.
        panel.getFirstFileReady();
        fake.latest().publish(loadingState(1, [], ["0.ts", "a.ts", "b.ts"]));
        vi.runAllTimers();
        fake.latest().publish(loadingState(1, [front], ["0.ts", "a.ts", "b.ts"]));
        vi.runAllTimers();
        expect(panel.diff().files).toMatchObject([
          { path: "0.ts" },
          { path: "a.ts" },
          { path: "b.ts" },
        ]);
      } finally {
        panel.unmount();
      }
    });

    it("drops an error once the host answers, also with no changed files left", () => {
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      try {
        panel.getFirstFileReady();
        fake
          .latest()
          .publish({ phase: "error", revision: 1, error: { code: "UNKNOWN", message: "x" } });
        vi.runAllTimers();
        fake.latest().publish(loadingState(2, [], []));
        vi.runAllTimers();
        expect(panel.diff().payloadError ?? null).toBeNull();
      } finally {
        panel.unmount();
      }
    });

    it("drops the whole diff of an earlier visit once it is out of date", () => {
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      const paths = ["a.ts", "b.ts"];
      const [a, b] = [diffFile("a", "a.ts"), diffFile("b", "b.ts")];
      try {
        fake.latest().publish(readyState(1, [a, b]));
        panel.hide();
        const whole = panel.diff().files;
        panel.getFirstFileReady();
        fake.latest().publish(loadingState(1, [diffFile("a", "a.ts")], paths));
        vi.runAllTimers();
        expect(panel.diff().files).toBe(whole);

        const edited = diffFile("edited", "a.ts");
        fake.latest().publish(loadingState(2, [edited], paths));
        vi.runAllTimers();
        expect(panel.diff()).toMatchObject({
          isLoading: true,
          files: [edited, { path: "b.ts", isArriving: true }],
        });
      } finally {
        panel.unmount();
      }
    });

    it("lists every file at once and updates the screen once for all that come in one frame", () => {
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      const paths = ["a.ts", "b.ts", "c.ts"];
      const [a, b, c] = [diffFile("a", "a.ts"), diffFile("b", "b.ts"), diffFile("c", "c.ts")];
      try {
        fake.latest().publish(loadingState(1, [], paths));
        fake.latest().publish(loadingState(1, [a], paths));
        fake.latest().publish(loadingState(1, [a, b], paths));
        vi.runAllTimers();
        expect(panel.writes()).toBe(1);
        expect(panel.diff().files).toEqual([
          a,
          b,
          expect.objectContaining({ path: "c.ts", hunks: [], isArriving: true }),
        ]);

        const [shownA, shownB] = panel.diff().files;
        fake.latest().publish(readyState(1, [a, b, c]));
        expect(panel.writes()).toBe(2);
        expect(panel.diff().isLoading).toBe(false);
        expect(panel.diff().files[0]).toBe(shownA);
        expect(panel.diff().files[1]).toBe(shownB);
        vi.runAllTimers();
        expect(panel.writes()).toBe(2);
      } finally {
        panel.unmount();
      }
    });

    it("waits a moment for the first file, so the list comes on screen with it", () => {
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      const paths = ["a.ts", "b.ts"];
      const [a, b] = [diffFile("a", "a.ts"), diffFile("b", "b.ts")];
      try {
        fake.latest().publish(loadingState(1, [], paths));
        vi.advanceTimersByTime(400);
        expect(panel.writes()).toBe(0);
        fake.latest().publish(loadingState(1, [a], paths));
        vi.advanceTimersByTime(16);
        expect(panel.writes()).toBe(1);
        expect(panel.diff().files[0]).toEqual(a);

        fake.latest().publish(loadingState(1, [a, b], paths));
        vi.advanceTimersByTime(16);
        expect(panel.writes()).toBe(2);
        vi.runAllTimers();
        expect(panel.writes()).toBe(2);
      } finally {
        panel.unmount();
      }
    });

    it("lists the files alone when the first one takes long", () => {
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      try {
        fake.latest().publish(loadingState(1, [], ["a.ts", "b.ts"]));
        vi.advanceTimersByTime(500);
        expect(panel.diff().files).toHaveLength(2);
      } finally {
        panel.unmount();
      }
    });

    it("drops files that wait for the next frame when the load ends or starts over first", () => {
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      const paths = ["a.ts", "b.ts"];
      const fresh = diffFile("new", "b.ts");
      const complete = [diffFile("new", "a.ts"), fresh];
      try {
        fake.latest().publish(loadingState(1, [diffFile("old", "a.ts")], paths));
        fake.latest().publish(loadingState(2, [fresh], paths));
        vi.runAllTimers();
        expect(panel.writes()).toBe(1);
        expect(panel.diff().files).toEqual([
          expect.objectContaining({ path: "a.ts", hunks: [], isArriving: true }),
          fresh,
        ]);

        fake.latest().publish(loadingState(2, complete, paths));
        fake.latest().publish(readyState(2, complete));
        vi.runAllTimers();
        expect(panel.writes()).toBe(2);
        expect(panel.diff()).toMatchObject({ isLoading: false, files: complete });
      } finally {
        panel.unmount();
      }
    });

    it("shows files that arrive while the page is hidden and gets no frames", () => {
      vi.stubGlobal("requestAnimationFrame", vi.fn());
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      const file = diffFile("a", "a.ts");
      try {
        fake.latest().publish(loadingState(1, [file], ["a.ts", "b.ts"]));
        vi.runAllTimers();
        expect(panel.diff().files[0]).toEqual(file);
      } finally {
        panel.unmount();
        vi.unstubAllGlobals();
      }
    });

    it("keeps the files on screen when the load starts over, until it has them again", () => {
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      const paths = ["a.ts", "b.ts"];
      try {
        fake.latest().publish(loadingState(1, [diffFile("old", "a.ts")], paths));
        vi.runAllTimers();
        const shown = panel.diff().files;

        fake.latest().publish(loadingState(2, [], paths));
        vi.runAllTimers();
        expect(panel.diff().files).toBe(shown);
        fake.latest().publish(loadingState(2, [diffFile("new", "b.ts")], paths));
        vi.runAllTimers();
        expect(panel.diff().files).toBe(shown);

        const next = [diffFile("new", "a.ts"), diffFile("new", "b.ts")];
        fake.latest().publish(loadingState(2, next, paths));
        vi.runAllTimers();
        expect(panel.diff().files).toEqual(next);
        expect(panel.diff().isLoading).toBe(true);
      } finally {
        panel.unmount();
      }
    });

    it("shows the error, not files that load for ever, when the stream breaks halfway", () => {
      const fake = createDiffStreamClient();
      const panel = mountChangesPanel(fake);
      try {
        fake.latest().publish(loadingState(1, [diffFile("a", "a.ts")], ["a.ts", "b.ts"]));
        fake.latest().publish({
          phase: "error",
          revision: 1,
          error: { code: "UNKNOWN", message: "git died" },
        });
        vi.runAllTimers();
        expect(panel.diff()).toMatchObject({
          isLoading: false,
          files: [],
          payloadError: { message: "git died" },
        });
      } finally {
        panel.unmount();
      }
    });
  });

  it("routes provider snapshot and daemon config payloads until detached", async () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const connectivityKeys = [
      ["daemon-pairing-offer", serverId],
      ["host-status", serverId],
      ["invite-endpoints-status", serverId],
    ];
    for (const key of connectivityKeys) queryClient.setQueryData(key, {});
    const snapshotKey = providersSnapshotQueryKey(serverId);
    queryClient.setQueryData(snapshotKey, { entries: [], generatedAt: "seed", requestId: "seed" });
    const unsubscribeSnapshot = new QueryObserver(queryClient, {
      queryKey: snapshotKey,
      queryFn: async () => ({ entries: [], generatedAt: "seed", requestId: "seed" }),
      staleTime: Infinity,
    }).subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });

    fake.emit(providerUpdate("2026-01-01T00:00:00.000Z"));
    fake.emit({
      type: "status",
      payload: { status: "daemon_config_changed", config: daemonConfig },
    });

    await expect
      .poll(() => queryClient.getQueryData(providersSnapshotQueryKey(serverId)))
      .toEqual({
        entries: [{ provider: "codex", status: "ready", enabled: true, models: [] }],
        generatedAt: "2026-01-01T00:00:00.000Z",
        requestId: "providers_snapshot_update",
      });
    expect(queryClient.getQueryData(daemonConfigQueryKey(serverId))).toEqual(daemonConfig);
    for (const key of connectivityKeys) {
      expect(queryClient.getQueryState(key)?.isInvalidated, key[0]).toBe(true);
    }

    unmount();
    fake.emit(providerUpdate("2026-01-01T00:00:01.000Z"));

    await expect
      .poll(() => queryClient.getQueryData(providersSnapshotQueryKey(serverId)))
      .toEqual({
        entries: [{ provider: "codex", status: "ready", enabled: true, models: [] }],
        generatedAt: "2026-01-01T00:00:00.000Z",
        requestId: "providers_snapshot_update",
      });
    unsubscribeSnapshot();
  });

  it.each(["base", "all"] as const)("routes %s diff snapshots and updates", (mode) => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const cwd = "/repo";
    const queryKey = checkoutDiffQueryKey(serverId, cwd, mode, "main", true);
    const subscriptionId = `checkoutDiff:${JSON.stringify(queryKey)}`;
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
      meta: checkoutDiffPushRoute({
        enabled: true,
        serverId,
        subscriptionId,
        cwd,
        compare: { mode, baseRef: "main", ignoreWhitespace: true },
      }),
    });
    const unsubscribeObserver = observer.subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });

    expect(fake.subscribeCheckoutDiffCalls).toHaveLength(1);
    const serverSubscriptionId = fake.subscribeCheckoutDiffCalls[0]!.subscriptionId;
    expect(fake.subscribeCheckoutDiffCalls).toEqual([
      {
        cwd,
        compare: { mode, baseRef: "main", ignoreWhitespace: true },
        subscriptionId: serverSubscriptionId,
      },
    ]);

    fake.emit({
      type: "subscribe_checkout_diff_response",
      payload: {
        subscriptionId: serverSubscriptionId,
        cwd,
        files: [],
        error: null,
        diffTooLarge: true,
        requestId: "diff-1",
      },
    });

    expect(queryClient.getQueryData(queryKey)).toEqual({
      cwd,
      files: [],
      error: null,
      diffTooLarge: true,
      requestId: "diff:1:ready",
    });

    fake.emit({
      type: "checkout_diff_update",
      payload: {
        subscriptionId: serverSubscriptionId,
        cwd,
        files: [],
        error: null,
        diffTooLarge: true,
      },
    });

    expect(queryClient.getQueryData(queryKey)).toEqual({
      cwd,
      files: [],
      error: null,
      diffTooLarge: true,
      requestId: "diff:2:ready",
    });

    unsubscribeObserver();

    expect(fake.unsubscribeCheckoutDiffCalls).toEqual([serverSubscriptionId]);

    unmount();
  });

  it("routes diff updates for Windows paths even when fallback query-key matching is used", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const rawCwd = "f:\\repo\\";
    const queryKey = checkoutDiffQueryKey(serverId, rawCwd, "uncommitted", undefined, false);
    const subscriptionId = `checkoutDiff:${JSON.stringify(queryKey)}`;
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
      meta: checkoutDiffPushRoute({
        enabled: true,
        serverId,
        subscriptionId,
        cwd: rawCwd,
        compare: { mode: "uncommitted", ignoreWhitespace: false },
      }),
    });
    const unsubscribeObserver = observer.subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });

    const serverSubscriptionId = fake.subscribeCheckoutDiffCalls[0]!.subscriptionId;
    const plainObserver = new QueryObserver(queryClient, {
      queryKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
    });
    const unsubscribePlainObserver = plainObserver.subscribe(() => undefined);
    const query = queryClient.getQueryCache().find({ queryKey, exact: true });
    query?.setOptions({ ...query.options, meta: undefined });
    unsubscribeObserver();

    expect(fake.unsubscribeCheckoutDiffCalls).toEqual([]);

    fake.emit({
      type: "checkout_diff_update",
      payload: {
        subscriptionId: serverSubscriptionId,
        cwd: rawCwd,
        files: [],
        error: null,
        diffTooLarge: false,
      },
    });

    expect(
      queryClient.getQueryData(
        checkoutDiffQueryKey(serverId, "F:/repo", "uncommitted", undefined, false),
      ),
    ).toEqual({
      cwd: rawCwd,
      files: [],
      error: null,
      diffTooLarge: false,
      requestId: "diff:2:ready",
    });

    unsubscribePlainObserver();
    unmount();
  });

  it("does not retry failed subscriptions on unrelated cache events", async () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient({ rejectCheckoutDiffSubscribe: true });
    const serverId = "server-1";
    const cwd = "/repo";
    const queryKey = checkoutDiffQueryKey(serverId, cwd, "base", "main", true);
    const subscriptionId = `checkoutDiff:${JSON.stringify(queryKey)}`;
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
      meta: checkoutDiffPushRoute({
        enabled: true,
        serverId,
        subscriptionId,
        cwd,
        compare: { mode: "base", baseRef: "main", ignoreWhitespace: true },
      }),
    });
    const unsubscribeObserver = observer.subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });

    expect(fake.subscribeCheckoutDiffCalls).toHaveLength(1);

    await Promise.resolve();
    await Promise.resolve();

    queryClient.setQueryData(["unrelated"], "value");

    expect(fake.subscribeCheckoutDiffCalls).toHaveLength(1);

    unsubscribeObserver();
    unmount();
  });

  it("subscribes active terminal queries and filters terminal pushes by workspace", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const cwd = "/repo";
    const workspaceId = "workspace-a";
    const queryKey = buildTerminalsQueryKey(serverId, cwd, workspaceId);
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
      meta: workspaceTerminalsPushRoute({
        enabled: true,
        serverId,
        cwd,
        workspaceId,
      }),
    });
    const unsubscribeObserver = observer.subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });

    expect(fake.subscribeTerminalCalls).toEqual([{ cwd, workspaceId }]);

    fake.emit({
      type: "terminals_changed",
      payload: {
        cwd,
        terminals: [
          { id: "terminal-a", name: "Main", workspaceId },
          { id: "terminal-b", name: "Sibling", workspaceId: "workspace-b" },
        ],
      },
    });

    expect(queryClient.getQueryData(queryKey)).toEqual({
      cwd,
      terminals: [{ id: "terminal-a", name: "Main", workspaceId }],
      requestId: expect.stringMatching(/^terminals-changed-/),
    });

    unsubscribeObserver();

    expect(fake.unsubscribeTerminalCalls).toEqual([{ cwd, workspaceId }]);

    unmount();
  });

  it("keeps stable handles while invalidating caches after reconnect", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const cwd = "/repo";
    const workspaceId = "workspace-a";
    const checkoutDiffKey = checkoutDiffQueryKey(serverId, cwd, "base", "main", true);
    const checkoutDiffSubscriptionId = `checkoutDiff:${JSON.stringify(checkoutDiffKey)}`;
    const terminalKey = buildTerminalsQueryKey(serverId, cwd, workspaceId);
    const checkoutDiffObserver = new QueryObserver(queryClient, {
      queryKey: checkoutDiffKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
      meta: checkoutDiffPushRoute({
        enabled: true,
        serverId,
        subscriptionId: checkoutDiffSubscriptionId,
        cwd,
        compare: { mode: "base", baseRef: "main", ignoreWhitespace: true },
      }),
    });
    const terminalObserver = new QueryObserver(queryClient, {
      queryKey: terminalKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
      meta: workspaceTerminalsPushRoute({
        enabled: true,
        serverId,
        cwd,
        workspaceId,
      }),
    });
    const unsubscribeCheckoutDiffObserver = checkoutDiffObserver.subscribe(() => undefined);
    const unsubscribeTerminalObserver = terminalObserver.subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });
    const plainCheckoutDiffObserver = new QueryObserver(queryClient, {
      queryKey: checkoutDiffKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
    });
    const plainTerminalObserver = new QueryObserver(queryClient, {
      queryKey: terminalKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
    });
    const unsubscribePlainCheckoutDiffObserver = plainCheckoutDiffObserver.subscribe(
      () => undefined,
    );
    const unsubscribePlainTerminalObserver = plainTerminalObserver.subscribe(() => undefined);

    invalidateServerDataQueriesAfterReconnect({ queryClient, serverId });

    expect(fake.subscribeCheckoutDiffCalls).toEqual([
      {
        cwd,
        compare: { mode: "base", baseRef: "main", ignoreWhitespace: true },
        subscriptionId: "server-diff-1",
      },
    ]);
    expect(fake.subscribeTerminalCalls).toEqual([{ cwd, workspaceId }]);

    fake.emit({
      type: "terminals_changed",
      payload: {
        cwd,
        terminals: [
          { id: "terminal-a", name: "Main", workspaceId },
          { id: "terminal-b", name: "Sibling", workspaceId: "workspace-b" },
        ],
      },
    });

    expect(queryClient.getQueryData(terminalKey)).toEqual({
      cwd,
      terminals: [{ id: "terminal-a", name: "Main", workspaceId }],
      requestId: expect.stringMatching(/^terminals-changed-/),
    });

    unsubscribePlainCheckoutDiffObserver();
    unsubscribePlainTerminalObserver();
    unsubscribeCheckoutDiffObserver();
    unsubscribeTerminalObserver();
    unmount();
  });

  it("routes terminal pushes after another observer attaches without push metadata", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const cwd = "/repo";
    const workspaceId = "workspace-a";
    const queryKey = buildTerminalsQueryKey(serverId, cwd, workspaceId);
    const pushObserver = new QueryObserver(queryClient, {
      queryKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
      meta: workspaceTerminalsPushRoute({
        enabled: true,
        serverId,
        cwd,
        workspaceId,
      }),
    });
    const unsubscribePushObserver = pushObserver.subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });
    expect(fake.subscribeTerminalCalls).toEqual([{ cwd, workspaceId }]);

    const plainObserver = new QueryObserver(queryClient, {
      queryKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
    });
    const unsubscribePlainObserver = plainObserver.subscribe(() => undefined);

    fake.emit({
      type: "terminals_changed",
      payload: {
        cwd,
        terminals: [
          {
            id: "terminal-a",
            name: "Main",
            workspaceId,
            activity: { state: "idle", attentionReason: "needs_input", changedAt: 1 },
          },
        ],
      },
    });

    expect(queryClient.getQueryData(queryKey)).toEqual({
      cwd,
      terminals: [
        {
          id: "terminal-a",
          name: "Main",
          workspaceId,
          activity: { state: "idle", attentionReason: "needs_input", changedAt: 1 },
        },
      ],
      requestId: expect.stringMatching(/^terminals-changed-/),
    });
    expect(fake.unsubscribeTerminalCalls).toEqual([]);

    unsubscribePlainObserver();
    unsubscribePushObserver();
    unmount();
  });

  it("invalidates only the reconnect-repair scopes for one server", () => {
    const queryClient = new QueryClient();
    const serverId = "server-1";
    const otherServerId = "server-2";
    const providerKey = providersSnapshotQueryKey(serverId);
    const daemonConfigKey = daemonConfigQueryKey(serverId);
    const pairingOfferKey = daemonPairingOfferQueryKey(serverId);
    const diffKey = checkoutDiffQueryKey(serverId, "/repo", "uncommitted", undefined, false);
    const terminalKey = buildTerminalsQueryKey(serverId, "/repo", "workspace-a");
    const otherProviderKey = providersSnapshotQueryKey(otherServerId);

    queryClient.setQueryData(providerKey, { entries: [], generatedAt: "now", requestId: "p" });
    queryClient.setQueryData(daemonConfigKey, daemonConfig);
    queryClient.setQueryData(pairingOfferKey, { relayEnabled: false, url: "" });
    queryClient.setQueryData(diffKey, { cwd: "/repo", files: [], error: null, requestId: "d" });
    queryClient.setQueryData(terminalKey, { cwd: "/repo", terminals: [], requestId: "t" });
    queryClient.setQueryData(otherProviderKey, {
      entries: [],
      generatedAt: "now",
      requestId: "other",
    });

    invalidateServerDataQueriesAfterReconnect({ queryClient, serverId });

    expect(queryClient.getQueryState(providerKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(daemonConfigKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(pairingOfferKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(diffKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(terminalKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherProviderKey)?.isInvalidated).toBe(false);
  });
});

describe("applyProvidersSnapshotUpdate by observation", () => {
  const serverId = "observed-host";
  const cwd = "/repo";

  function createStorage() {
    const values = new Map<string, string>();
    return {
      values,
      async getItem(key: string) {
        return values.get(key) ?? null;
      },
      async setItem(key: string, value: string) {
        values.set(key, value);
      },
      async removeItem(key: string) {
        values.delete(key);
      },
      async getAllKeys() {
        return [...values.keys()];
      },
      async multiGet(keys: readonly string[]) {
        return keys.map((key) => [key, values.get(key) ?? null] as const);
      },
      async multiRemove(keys: readonly string[]) {
        for (const key of keys) values.delete(key);
      },
    };
  }

  function snapshotFor(label: string) {
    return {
      requestId: label,
      cwd,
      entries: [
        {
          provider: "codex",
          status: "ready",
          enabled: true,
          label,
          models: [{ provider: "codex", id: label, label, thinkingOptions: [] }],
        },
      ],
      generatedAt: "2026-01-01T00:00:00.000Z",
    } as never;
  }

  function setup() {
    const storage = createStorage();
    const cache = createProviderSnapshotCache(storage);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const calls: unknown[] = [];
    let current = "v1";
    const client = {
      async getProvidersSnapshot(options?: unknown) {
        calls.push(options);
        return snapshotFor(current);
      },
    };
    const observe = () =>
      new QueryObserver(
        queryClient,
        withFreshness({
          ...providersSnapshotQuery({ serverId, cwd, client: () => client, queryClient, cache }),
          dataShape: "value",
          staleTimeMs: "untilInvalidated",
          gcTime: Infinity,
        }),
      );
    const announce = () =>
      applyProvidersSnapshotUpdate({
        serverId,
        queryClient,
        cache,
        client,
        message: {
          type: "providers_snapshot_update",
          payload: {
            cwd,
            entries: [],
            snapshotHash: "hash-v2",
            generatedAt: "2026-01-01T00:00:01Z",
          },
        } as never,
      });
    return {
      queryClient,
      calls,
      storage,
      observe,
      announce,
      setCurrent: (value: string) => {
        current = value;
      },
    };
  }

  it("does nothing for a directory this client never opened", async () => {
    const { queryClient, calls, storage, announce } = setup();

    await announce();

    expect(calls).toEqual([]);
    expect(
      queryClient.getQueryCache().find({ queryKey: providersSnapshotQueryKey(serverId, cwd) }),
    ).toBeUndefined();
    expect(storage.values.size).toBe(0);
    queryClient.clear();
  });

  it("marks an unobserved cached directory stale without downloading and refetches it on mount", async () => {
    const { queryClient, calls, observe, announce, setCurrent } = setup();
    const queryKey = providersSnapshotQueryKey(serverId, cwd);
    const commandsKey = draftAgentCommandsQueryKey({
      serverId,
      draftConfig: { provider: "codex", cwd },
    });
    queryClient.setQueryData(queryKey, snapshotFor("v1"));
    queryClient.setQueryData(commandsKey, [{ name: "review" }]);
    setCurrent("v2");

    await announce();

    expect(calls).toEqual([]);
    expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(commandsKey)?.isInvalidated).toBe(true);

    const observer = observe();
    const unsubscribe = observer.subscribe(() => {});
    await queryClient.getQueryCache().find({ queryKey })?.promise;

    expect(calls).toHaveLength(1);
    expect(
      (queryClient.getQueryData(queryKey) as { entries: Array<{ label: string }> }).entries[0]!
        .label,
    ).toBe("v2");
    unsubscribe();
    queryClient.clear();
  });

  it("keeps the reference-aware fetch for an observed directory", async () => {
    const { queryClient, calls, observe, announce } = setup();
    const queryKey = providersSnapshotQueryKey(serverId, cwd);
    const observer = observe();
    const unsubscribe = observer.subscribe(() => {});
    await queryClient.getQueryCache().find({ queryKey })?.promise;
    expect(calls).toHaveLength(1);

    await announce();

    // The announced hash is not resident, so exactly one content transfer is fetched and
    // published to the observed query.
    expect(calls).toHaveLength(2);
    expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(false);
    unsubscribe();
    queryClient.clear();
  });
});
