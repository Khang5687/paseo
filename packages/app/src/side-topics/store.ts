import { useEffect, useMemo } from "react";
import { create } from "zustand";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { getHostRuntimeStore, useHostRuntimeConnectionStatuses } from "@/runtime/host-runtime";
import { useHostFeatureMap } from "@/runtime/host-features";
import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import { toErrorMessage } from "@/utils/error-messages";
import { recordTap } from "@/usage-store/taps";
import { applySideTopicChange, topicsForAgent, type SideTopic } from "./model";

export interface SideTopicsHostSnapshot {
  serverId: string;
  status: "loading" | "online" | "offline" | "unsupported";
  topics: SideTopic[];
  error: string | null;
}

interface SideTopicsState {
  hosts: Record<string, SideTopicsHostSnapshot>;
  /** Topics closed on this device whose Undo is still on offer; the host still has them. */
  closing: ReadonlySet<string>;
  setClosing: (topicId: string, closing: boolean) => void;
  setHost: (host: SideTopicsHostSnapshot) => void;
  updateTopics: (serverId: string, update: (topics: SideTopic[]) => SideTopic[]) => void;
}

export const useSideTopicsStore = create<SideTopicsState>((set) => ({
  hosts: {},
  closing: new Set<string>(),
  setClosing: (topicId, closing) =>
    set((state) => {
      const next = new Set(state.closing);
      if (closing) next.add(topicId);
      else next.delete(topicId);
      return { closing: next };
    }),
  setHost: (host) => set((state) => ({ hosts: { ...state.hosts, [host.serverId]: host } })),
  updateTopics: (serverId, update) =>
    set((state) => {
      const host = state.hosts[serverId];
      if (!host) return state;
      const topics = update(host.topics);
      if (topics === host.topics) return state;
      return { hosts: { ...state.hosts, [serverId]: { ...host, topics } } };
    }),
}));

function hostSupportsSideTopics(serverId: string): boolean {
  return useSessionStore.getState().sessions[serverId]?.serverInfo?.features?.sideTopics === true;
}

/**
 * One `side_topics.list` subscription per host while a chat on that host is on screen. The
 * daemon pushes every change, so topics look the same on every device without polling.
 */
class SideTopicsController {
  private readonly demand = new Map<string, number>();
  private readonly connections = new Map<string, { client: DaemonClient; release: () => void }>();

  acquire(serverId: string): () => void {
    this.demand.set(serverId, (this.demand.get(serverId) ?? 0) + 1);
    this.sync(serverId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (this.demand.get(serverId) ?? 1) - 1;
      if (count <= 0) this.demand.delete(serverId);
      else this.demand.set(serverId, count);
      this.sync(serverId);
    };
  }

  sync(serverId: string): void {
    const wanted = (this.demand.get(serverId) ?? 0) > 0;
    const snapshot = getHostRuntimeStore().getSnapshot(serverId);
    const client = snapshot?.client ?? null;
    const online = snapshot?.connectionStatus === "online" && client !== null;
    const existing = this.connections.get(serverId);
    if (!wanted || !online) {
      if (existing) this.disconnect(serverId);
      if (wanted && !online) this.publishStatus(serverId, "offline", null);
      return;
    }
    if (!hostSupportsSideTopics(serverId)) {
      if (existing) this.disconnect(serverId);
      this.publishStatus(serverId, "unsupported", null);
      return;
    }
    if (existing?.client === client) return;
    if (existing) this.disconnect(serverId);
    this.connect(serverId, client);
  }

  async ask(
    serverId: string,
    input: { agentId: string; topicId?: string; question: string },
  ): Promise<SideTopic> {
    const topic = await this.requireClient(serverId).askSideTopic(input);
    recordTap("side_question");
    this.apply(serverId, topic);
    return topic;
  }

  async markSeen(serverId: string, topicId: string): Promise<void> {
    this.apply(serverId, await this.requireClient(serverId).markSideTopicSeen(topicId));
  }

  async close(serverId: string, topicId: string): Promise<void> {
    await this.requireClient(serverId).closeSideTopic(topicId);
    useSideTopicsStore
      .getState()
      .updateTopics(serverId, (topics) =>
        applySideTopicChange(topics, { kind: "remove", topicId }),
      );
  }

  async makeChat(serverId: string, topicId: string): Promise<string> {
    const { topic, agentId } = await this.requireClient(serverId).makeSideTopicChat(topicId);
    this.apply(serverId, topic);
    return agentId;
  }

  summary(serverId: string, topicId: string): Promise<string> {
    return this.requireClient(serverId).summarizeSideTopic(topicId);
  }

  private connect(serverId: string, client: DaemonClient): void {
    const current = useSideTopicsStore.getState().hosts[serverId];
    if (!current || current.status !== "online") this.publishStatus(serverId, "loading", null);
    const subscription = client.observeSideTopics();
    this.connections.set(serverId, {
      client,
      release: () => {
        void subscription.release().catch(() => undefined);
      },
    });
    const isCurrent = () => this.connections.get(serverId)?.client === client;
    subscription.subscribe({
      snapshot: (payload) => {
        if (!isCurrent()) return;
        useSideTopicsStore
          .getState()
          .setHost({ serverId, status: "online", topics: payload.topics, error: null });
      },
      update: (message) => {
        if (!isCurrent() || message.type !== "side_topics.changed") return;
        const change = message.payload;
        useSideTopicsStore
          .getState()
          .updateTopics(serverId, (topics) =>
            applySideTopicChange(
              topics,
              change.kind === "upsert"
                ? { kind: "upsert", topic: change.topic }
                : { kind: "remove", topicId: change.topicId },
            ),
          );
      },
      error: (error) => {
        if (!isCurrent()) return;
        this.publishStatus(serverId, "online", toErrorMessage(error));
      },
    });
  }

  private disconnect(serverId: string): void {
    this.connections.get(serverId)?.release();
    this.connections.delete(serverId);
  }

  private apply(serverId: string, topic: SideTopic): void {
    useSideTopicsStore
      .getState()
      .updateTopics(serverId, (topics) => applySideTopicChange(topics, { kind: "upsert", topic }));
  }

  private requireClient(serverId: string): DaemonClient {
    const snapshot = getHostRuntimeStore().getSnapshot(serverId);
    if (!snapshot?.client || snapshot.connectionStatus !== "online") {
      throw new Error(i18n.t("btw.offline"));
    }
    if (!hostSupportsSideTopics(serverId)) throw new Error(i18n.t("btw.unsupported"));
    return snapshot.client;
  }

  private publishStatus(
    serverId: string,
    status: SideTopicsHostSnapshot["status"],
    error: string | null,
  ): void {
    const current = useSideTopicsStore.getState().hosts[serverId];
    if (current?.status === status && current.error === error) return;
    useSideTopicsStore
      .getState()
      .setHost({ serverId, status, topics: current?.topics ?? [], error });
  }
}

export const sideTopicsController = new SideTopicsController();

/** Keep this host's topics live while the calling component is mounted. */
export function useSideTopicsDemand(serverId: string): void {
  const serverIds = useMemo(() => (serverId ? [serverId] : []), [serverId]);
  const statuses = useHostRuntimeConnectionStatuses(serverIds);
  const features = useHostFeatureMap(serverIds, "sideTopics");
  const stateKey = `${statuses.get(serverId)}:${features.get(serverId) ? 1 : 0}`;
  useEffect(() => {
    if (!serverId) return;
    return sideTopicsController.acquire(serverId);
  }, [serverId]);
  useEffect(() => {
    if (serverId) sideTopicsController.sync(serverId);
  }, [serverId, stateKey]);
}

/** True when the host advertises side topics. Gate every entry point on this. */
export function useHostSupportsSideTopics(serverId: string | null | undefined): boolean {
  return useSessionStore(
    (state) => state.sessions[serverId ?? ""]?.serverInfo?.features?.sideTopics === true,
  );
}

const EMPTY_TOPICS: SideTopic[] = [];

/** One chat's open topics, oldest first, live while mounted. */
export function useAgentSideTopics(serverId: string, agentId: string): SideTopic[] {
  useSideTopicsDemand(serverId);
  const topics = useSideTopicsStore((state) => state.hosts[serverId]?.topics ?? EMPTY_TOPICS);
  const closing = useSideTopicsStore((state) => state.closing);
  return useMemo(() => topicsForAgent(topics, agentId, closing), [topics, agentId, closing]);
}

/**
 * Which topic each chat's panel shows: a topic id, `null` for a new topic's empty reply box, or
 * absent for "the newest one". Kept per device: tabs are a view, not data.
 */
export const useSideTopicSelectionStore = create<{
  selected: Record<string, string | null>;
  select: (serverId: string, agentId: string, topicId: string | null) => void;
  /** The chat whose panel he just opened, until its reply box has the cursor. */
  wantsCursor: string | null;
  requestCursor: (serverId: string, agentId: string) => void;
  cursorTaken: () => void;
}>((set) => ({
  selected: {},
  wantsCursor: null,
  requestCursor: (serverId, agentId) => set({ wantsCursor: `${serverId}:${agentId}` }),
  cursorTaken: () => set({ wantsCursor: null }),
  select: (serverId, agentId, topicId) =>
    set((state) => ({ selected: { ...state.selected, [`${serverId}:${agentId}`]: topicId } })),
}));
