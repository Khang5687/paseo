import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { queryClient as appQueryClient } from "@/data/query-client";
import { useSessionStore } from "@/stores/session-store";
import { getNewFilesQuestion } from "@/git/commit-new-files/question";
import {
  __resetCheckoutGitActionsStoreForTests,
  useCheckoutGitActionsStore,
} from "@/git/actions-store";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const serverId = "server-1";
const cwd = "/tmp/repo/worktrees/feature";

describe("checkout-git-actions-store", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetCheckoutGitActionsStoreForTests();
    appQueryClient.clear();
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  });

  afterEach(() => {
    vi.useRealTimers();
    __resetCheckoutGitActionsStoreForTests();
    appQueryClient.clear();
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  });

  it("shares pending state per checkout and de-dupes in-flight calls", async () => {
    const deferred = createDeferred<unknown>();
    const client = {
      getCheckoutDiff: vi.fn(async () => ({ files: [], error: null })),
      checkoutCommit: vi.fn(() => deferred.promise),
    };

    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    const store = useCheckoutGitActionsStore.getState();

    const first = store.commit({ serverId, cwd });
    const second = store.commit({ serverId, cwd });

    expect(store.getStatus({ serverId, cwd, actionId: "commit" })).toBe("pending");

    deferred.resolve({});
    await Promise.all([first, second]);

    expect(store.getStatus({ serverId, cwd, actionId: "commit" })).toBe("success");

    vi.advanceTimersByTime(1000);
    expect(store.getStatus({ serverId, cwd, actionId: "commit" })).toBe("idle");
  });

  it("shares pending state and de-dupes in-flight calls across Windows path spellings", async () => {
    const deferred = createDeferred<unknown>();
    const client = {
      checkoutRefresh: vi.fn(() => deferred.promise),
    };

    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    const store = useCheckoutGitActionsStore.getState();
    const first = store.refresh({ serverId, cwd: "f:\\repo" });
    const second = store.refresh({ serverId, cwd: "F:/repo/" });

    expect(store.getStatus({ serverId, cwd: "F:/repo", actionId: "refresh" })).toBe("pending");
    expect(client.checkoutRefresh).toHaveBeenCalledTimes(1);

    deferred.resolve({});
    await Promise.all([first, second]);

    expect(store.getStatus({ serverId, cwd: "F:\\repo\\", actionId: "refresh" })).toBe("success");
  });

  it("runs pull then push sequentially for pull-and-push", async () => {
    const order: string[] = [];
    const client = {
      checkoutPull: vi.fn(async () => {
        order.push("pull");
        return {};
      }),
      checkoutPush: vi.fn(async () => {
        order.push("push");
        return {};
      }),
    };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await useCheckoutGitActionsStore.getState().pullAndPush({ serverId, cwd });

    expect(order).toEqual(["pull", "push"]);
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "pull-and-push" }),
    ).toBe("success");
  });

  it("does not push when pull fails for pull-and-push", async () => {
    const client = {
      checkoutPull: vi.fn(async () => ({ error: { message: "pull conflict" } })),
      checkoutPush: vi.fn(async () => ({})),
    };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await expect(
      useCheckoutGitActionsStore.getState().pullAndPush({ serverId, cwd }),
    ).rejects.toThrow("pull conflict");
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "pull-and-push" }),
    ).toBe("idle");
  });

  it("surfaces push errors from pull-and-push after a successful pull", async () => {
    const client = {
      checkoutPull: vi.fn(async () => ({})),
      checkoutPush: vi.fn(async () => ({ error: { message: "push rejected" } })),
    };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await expect(
      useCheckoutGitActionsStore.getState().pullAndPush({ serverId, cwd }),
    ).rejects.toThrow("push rejected");
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "pull-and-push" }),
    ).toBe("idle");
  });

  it("refreshes git and GitHub state and reports success", async () => {
    const client = {
      checkoutRefresh: vi.fn(async () => ({ success: true, error: null })),
    };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await useCheckoutGitActionsStore.getState().refresh({ serverId, cwd });

    expect(client.checkoutRefresh).toHaveBeenCalledWith(cwd);
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "refresh" }),
    ).toBe("success");
  });

  it("surfaces a refresh error and returns to idle", async () => {
    const client = {
      checkoutRefresh: vi.fn(async () => ({ error: { message: "not a git repository" } })),
    };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await expect(useCheckoutGitActionsStore.getState().refresh({ serverId, cwd })).rejects.toThrow(
      "not a git repository",
    );
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "refresh" }),
    ).toBe("idle");
  });

  it("discards selected paths through the shared checkout action workflow", async () => {
    const checkoutDiscardChanges = vi.fn(async () => ({ success: true, error: null }));
    const client = { checkoutDiscardChanges };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await useCheckoutGitActionsStore
      .getState()
      .discardChanges({ serverId, cwd, paths: ["renamed.ts", "original.ts"] });

    expect(checkoutDiscardChanges).toHaveBeenCalledWith(cwd, {
      paths: ["renamed.ts", "original.ts"],
    });
    expect(
      useCheckoutGitActionsStore
        .getState()
        .getStatus({ serverId, cwd, actionId: "discard-changes" }),
    ).toBe("success");
  });

  for (const rpc of [
    {
      label: "forge",
      method: "checkoutForgeSetAutoMerge",
      feature: "checkoutForgeSetAutoMerge",
    },
    {
      label: "legacy GitHub",
      method: "checkoutGithubSetAutoMerge",
      feature: "checkoutGithubSetAutoMerge",
    },
  ] as const) {
    it(`enables PR auto-merge through the ${rpc.label} RPC`, async () => {
      const setAutoMerge = vi.fn(async () => ({
        enabled: true,
        success: true,
        error: null,
      }));
      const client = { [rpc.method]: setAutoMerge };
      useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient);
      useSessionStore.getState().updateSessionServerInfo(serverId, {
        serverId,
        hostname: null,
        version: null,
        features: { [rpc.feature]: true },
      });

      await useCheckoutGitActionsStore
        .getState()
        .enablePrAutoMerge({ serverId, cwd, method: "squash" });

      expect(setAutoMerge).toHaveBeenCalledWith(cwd, {
        enabled: true,
        method: "squash",
      });
      expect(
        useCheckoutGitActionsStore
          .getState()
          .getStatus({ serverId, cwd, actionId: "enable-pr-auto-merge-squash" }),
      ).toBe("success");
    });

    it(`disables PR auto-merge through the ${rpc.label} RPC`, async () => {
      const setAutoMerge = vi.fn(async () => ({
        enabled: false,
        success: true,
        error: null,
      }));
      const client = { [rpc.method]: setAutoMerge };
      useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient);
      useSessionStore.getState().updateSessionServerInfo(serverId, {
        serverId,
        hostname: null,
        version: null,
        features: { [rpc.feature]: true },
      });

      await useCheckoutGitActionsStore.getState().disablePrAutoMerge({ serverId, cwd });

      expect(setAutoMerge).toHaveBeenCalledWith(cwd, { enabled: false });
      expect(
        useCheckoutGitActionsStore
          .getState()
          .getStatus({ serverId, cwd, actionId: "disable-pr-auto-merge" }),
      ).toBe("success");
    });
  }

  it("does not call PR auto-merge RPCs when the daemon lacks the feature flag", async () => {
    const client = {
      checkoutForgeSetAutoMerge: vi.fn(async () => ({
        enabled: true,
        success: true,
        error: null,
      })),
    };
    useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient);
    useSessionStore.getState().updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: null,
      features: {},
    });

    await expect(
      useCheckoutGitActionsStore.getState().enablePrAutoMerge({ serverId, cwd, method: "merge" }),
    ).rejects.toThrow("Update the host to use auto-merge actions.");

    expect(client.checkoutForgeSetAutoMerge).not.toHaveBeenCalled();
    expect(
      useCheckoutGitActionsStore
        .getState()
        .getStatus({ serverId, cwd, actionId: "enable-pr-auto-merge-merge" }),
    ).toBe("idle");
  });
});

const NEW_FOLDERS = [{ path: "src", fileCount: 2, files: ["src/a.ts", "src/b.ts"] }];

function connect(client: Record<string, unknown>, features: Record<string, boolean>) {
  useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient);
  useSessionStore
    .getState()
    .updateSessionServerInfo(serverId, { serverId, hostname: null, version: null, features });
}

function hostThatPicks(changes: { changedFileCount: number; newFolders: unknown[] }) {
  const client = {
    getCheckoutCommitChanges: vi.fn(async () => ({ ...changes, error: null })),
    checkoutCommit: vi.fn(async () => ({ error: null })),
  };
  connect(client, { checkoutCommitNewFiles: true });
  return client;
}

async function questionAsked() {
  await vi.waitFor(() => expect(getNewFilesQuestion()).toBeDefined());
}

const commit = () => useCheckoutGitActionsStore.getState().commit({ serverId, cwd });
const commitStatus = () =>
  useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "commit" });

function olderHost(diff: Record<string, unknown>) {
  const client = {
    getCheckoutDiff: vi.fn(async () => ({ error: null, ...diff })),
    checkoutCommit: vi.fn(async () => ({ error: null })),
  };
  connect(client, {});
  return client;
}

describe("commit", () => {
  beforeEach(() => {
    __resetCheckoutGitActionsStoreForTests();
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  });

  it("commits at once when there are no new files, and tells the host to take none", async () => {
    const client = hostThatPicks({ changedFileCount: 3, newFolders: [] });

    expect(await commit()).toBe("done");

    expect(getNewFilesQuestion()).toBeUndefined();
    expect(client.checkoutCommit).toHaveBeenCalledWith(cwd, { addAll: true, newFiles: [] });
  });

  it("asks about new files and commits the picked ones only", async () => {
    const client = hostThatPicks({ changedFileCount: 3, newFolders: NEW_FOLDERS });

    const outcome = commit();
    await questionAsked();
    expect(client.checkoutCommit).not.toHaveBeenCalled();
    expect(commitStatus()).toBe("idle");

    getNewFilesQuestion()?.answer(["src/b.ts"]);
    expect(await outcome).toBe("done");
    expect(getNewFilesQuestion()).toBeUndefined();
    expect(client.checkoutCommit).toHaveBeenCalledWith(cwd, {
      addAll: true,
      newFiles: ["src/b.ts"],
    });
  });

  it("commits nothing when the question is cancelled", async () => {
    const client = hostThatPicks({ changedFileCount: 3, newFolders: NEW_FOLDERS });

    const outcome = commit();
    await questionAsked();
    getNewFilesQuestion()?.answer(null);

    expect(await outcome).toBe("cancelled");
    expect(client.checkoutCommit).not.toHaveBeenCalled();
    expect(commitStatus()).toBe("idle");
  });

  it("commits through the connection the host has when the answer comes", async () => {
    const before = hostThatPicks({ changedFileCount: 0, newFolders: NEW_FOLDERS });
    const outcome = commit();
    await questionAsked();
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
    const after = hostThatPicks({ changedFileCount: 0, newFolders: NEW_FOLDERS });
    getNewFilesQuestion()?.answer(["src/a.ts"]);

    expect(await outcome).toBe("done");
    expect(before.checkoutCommit).not.toHaveBeenCalled();
    expect(after.checkoutCommit).toHaveBeenCalledWith(cwd, {
      addAll: true,
      newFiles: ["src/a.ts"],
    });
  });

  it("commits nothing when the host came back as a version that ignores the picks", async () => {
    hostThatPicks({ changedFileCount: 0, newFolders: NEW_FOLDERS });
    const outcome = commit();
    await questionAsked();
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
    const after = olderHost({ files: [] });
    getNewFilesQuestion()?.answer(["src/a.ts"]);

    await expect(outcome).rejects.toThrow("Nothing was committed");
    expect(after.checkoutCommit).not.toHaveBeenCalled();
  });

  it("commits nothing when the new files cannot be read", async () => {
    const client = hostThatPicks({ changedFileCount: 0, newFolders: [] });
    client.getCheckoutCommitChanges.mockResolvedValue({
      changedFileCount: 0,
      newFolders: [],
      error: { code: "UNKNOWN", message: "Too many new files" },
    } as never);

    await expect(commit()).rejects.toThrow("Too many new files");
    expect(client.checkoutCommit).not.toHaveBeenCalled();
  });

  it("names the new files of an older host, which commits them all", async () => {
    const client = olderHost({
      files: [
        { path: "known.ts", isNew: false },
        { path: "src/a.ts", isNew: true },
        { path: "src/deep/b.ts", isNew: true },
        { path: "top.ts", isNew: true },
      ],
    });

    const outcome = commit();
    await questionAsked();
    expect(getNewFilesQuestion()?.changes).toEqual({
      changedFileCount: 1,
      newFolders: [
        { path: "src", fileCount: 2, files: ["src/a.ts", "src/deep/b.ts"] },
        { path: "", fileCount: 1, files: ["top.ts"] },
      ],
      hostPicksFiles: false,
      newFilesNamed: true,
    });

    getNewFilesQuestion()?.answer([]);
    await outcome;
    expect(client.checkoutCommit).toHaveBeenCalledWith(cwd, { addAll: true });
  });

  it("asks when an older host has too many changes to name the new files", async () => {
    const client = olderHost({
      files: [],
      diffTooLarge: true,
      error: { code: "UNKNOWN", message: "Diff too large to display" },
    });

    const outcome = commit();
    await questionAsked();
    expect(getNewFilesQuestion()?.changes.newFilesNamed).toBe(false);
    getNewFilesQuestion()?.answer(null);

    await outcome;
    expect(client.checkoutCommit).not.toHaveBeenCalled();
  });
});
