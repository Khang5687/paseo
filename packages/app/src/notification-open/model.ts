import type { Note } from "@/notes/model";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { PluginNotificationOpenTarget } from "@getpaseo/protocol/messages";
import { announcedNews } from "@/timeline/news";
import { buildHostRootRoute } from "@/utils/host-routes";
import type { NotificationOpenSource, NotificationTap } from "./source";

export const WEB_NOTIFICATION_CLICK_EVENT = "paseo:web-notification-click";

/**
 * The push categories of the spend warning, and its Pause it button (docs/spend.md). A main agent's
 * warning has its own, because a category fixes its buttons' words: there it reads Put on hold.
 */
export const SPEND_WARNING_CATEGORY = "spend_warning";
export const SPEND_WARNING_MAIN_CATEGORY = "spend_warning_main";
export const SPEND_WARNING_PAUSE_ACTION = "pause";

/** Where a tap opens when it names no note, or when its note cannot be opened. */
export type NotificationPlaceTarget =
  | { kind: "agent"; serverId: string; agentId: string }
  | { kind: "terminal"; serverId: string; workspaceId: string; terminalId: string }
  | {
      kind: "plugin";
      serverId: string;
      pluginId: string;
      notificationId: string;
      open?: PluginNotificationOpenTarget;
      data?: Record<string, JsonValue>;
    }
  | { kind: "host"; serverId: string };

export type NotificationOpenTarget =
  | NotificationPlaceTarget
  | { kind: "note"; serverId: string; noteId: string; fallback: NotificationPlaceTarget }
  /** A file another device sent to this one: opens from Saved once it is kept there. */
  | { kind: "file"; serverId: string; path: string }
  /** Fork-only: "Paseo update ready" for a new fork build (docs/fork-updates.md). */
  | { kind: "forkUpdate"; serverId: string; buildId: string };

function readId(data: object, key: string): string {
  const value: unknown = Reflect.get(data, key);
  return typeof value === "string" ? value.trim() : "";
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePluginOpenTarget(raw: unknown): PluginNotificationOpenTarget | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const type = readId(raw, "type");
  if (type === "agent") {
    const agentId = readId(raw, "agentId");
    return agentId ? { type: "agent", agentId } : undefined;
  }
  if (type === "workspace") {
    const workspaceId = readId(raw, "workspaceId");
    return workspaceId ? { type: "workspace", workspaceId } : undefined;
  }
  if (type === "screen") {
    const screenId = readId(raw, "screenId");
    if (!screenId) return undefined;
    const rawParams = Reflect.get(raw, "params");
    if (rawParams === undefined) {
      return { type: "screen", screenId };
    }
    if (!isPlainRecord(rawParams)) return undefined;
    const params: Record<string, string> = {};
    for (const [key, value] of Object.entries(rawParams)) {
      if (!key.trim() || typeof value !== "string") return undefined;
      params[key] = value;
    }
    return { type: "screen", screenId, params };
  }
  return undefined;
}

function parsePlaceTarget(data: object, serverId: string): NotificationPlaceTarget | null {
  if (readId(data, "kind") === "plugin") {
    const pluginId = readId(data, "pluginId");
    const notificationId = readId(data, "notificationId");
    if (!pluginId || !notificationId) return null;
    const open = parsePluginOpenTarget(Reflect.get(data, "open"));
    const rawData = Reflect.get(data, "data");
    const payloadData = isPlainRecord(rawData) ? (rawData as Record<string, JsonValue>) : undefined;
    return {
      kind: "plugin",
      serverId,
      pluginId,
      notificationId,
      ...(open ? { open } : {}),
      ...(payloadData ? { data: payloadData } : {}),
    };
  }
  const workspaceId = readId(data, "workspaceId");
  const terminalId = readId(data, "terminalId");
  if (workspaceId && terminalId) return { kind: "terminal", serverId, workspaceId, terminalId };
  const agentId = readId(data, "agentId");
  if (agentId) return { kind: "agent", serverId, agentId };
  return { kind: "host", serverId };
}

export function parseNotificationOpenTarget(data: unknown): NotificationOpenTarget | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const serverId = readId(data, "serverId");
  if (!serverId) return null;
  const sentFilePath = readId(data, "sentFilePath");
  if (sentFilePath) return { kind: "file", serverId, path: sentFilePath };
  const forkUpdate = readId(data, "forkUpdate");
  if (forkUpdate) return { kind: "forkUpdate", serverId, buildId: forkUpdate };
  const fallback = parsePlaceTarget(data, serverId);
  if (!fallback) return null;
  const noteId = readId(data, "noteId");
  if (noteId) return { kind: "note", serverId, noteId, fallback };
  return fallback;
}

interface NotificationOpenRouterDeps {
  source: NotificationOpenSource;
  openAgent: (target: { serverId: string; agentId: string }) => void;
  /** Pause the chat after its turn: the spend warning's Pause it button. */
  pauseAgent?: (target: { serverId: string; agentId: string }) => Promise<void>;
  openRoute: (route: string) => void;
  openTerminal: (target: Extract<NotificationOpenTarget, { kind: "terminal" }>) => void;
  /** Find the note a tap names; null when it is gone or its host cannot be reached. */
  resolveNote: (target: { serverId: string; noteId: string }) => Promise<Note | null>;
  /** Open the note's highlighted spot; false when it cannot be opened. */
  openNote: (serverId: string, note: Note) => boolean;
  /** Keep a sent file in Saved and open it; the caller reports any failure to the user. */
  openSentFile: (target: { serverId: string; path: string }) => Promise<void>;
  /** Download the new fork build if needed and open Android's installer on it. */
  openForkUpdate?: (target: { serverId: string; buildId: string }) => Promise<void>;
  openPlugin?: (
    target: Extract<NotificationOpenTarget, { kind: "plugin" }>,
  ) => void | Promise<void>;
  whenReadyToNavigate: () => Promise<void>;
  /** Connects to the host now if its link is gone. */
  callHost: (serverId: string) => void;
  /** Before a tap that opens no page of its own. */
  onNoPlace?: () => void;
  /** The place of a tap was opened. */
  onOpened?: () => void;
}

/** Before the app can navigate: the chat it restores at a start can be the one of the notification. */
function announceNews(tap: NotificationTap): void {
  const target = parseNotificationOpenTarget(tap.data);
  if (target?.kind === "agent") announcedNews.add(target.serverId, target.agentId);
}

/** At the tap: drawing the chat holds up the news that the app is in front. */
function callHostOf(tap: NotificationTap, deps: NotificationOpenRouterDeps): void {
  const target = parseNotificationOpenTarget(tap.data);
  if (target) deps.callHost(target.serverId);
}

export function createNotificationOpenRouter(deps: NotificationOpenRouterDeps) {
  const handledIds = new Set<string>();
  let launchTaken = false;
  function openPlace(target: NotificationPlaceTarget): void | Promise<void> {
    if (target.kind === "agent") {
      deps.openAgent({ serverId: target.serverId, agentId: target.agentId });
    } else if (target.kind === "terminal") {
      deps.openTerminal(target);
    } else if (target.kind === "plugin" && deps.openPlugin) {
      return deps.openPlugin(target);
    } else {
      deps.openRoute(buildHostRootRoute(target.serverId));
    }
  }
  async function openNoteTarget(target: Extract<NotificationOpenTarget, { kind: "note" }>) {
    const note = await deps
      .resolveNote({ serverId: target.serverId, noteId: target.noteId })
      .catch(() => null);
    if (note && deps.openNote(target.serverId, note)) return;
    await openPlace(target.fallback);
  }
  async function receive(tap: NotificationTap) {
    if (handledIds.has(tap.id)) return;
    handledIds.add(tap.id);
    announceNews(tap);
    callHostOf(tap, deps);
    await deps.whenReadyToNavigate();
    const target = parseNotificationOpenTarget(tap.data);
    if (target?.kind === "note") {
      await openNoteTarget(target);
    } else if (target?.kind === "file") {
      deps.onNoPlace?.();
      await deps.openSentFile({ serverId: target.serverId, path: target.path }).catch(() => {});
    } else if (target?.kind === "forkUpdate") {
      deps.onNoPlace?.();
      // The download can take minutes; the tap is handled once it starts.
      const update = { serverId: target.serverId, buildId: target.buildId };
      void deps.openForkUpdate?.(update).catch(() => {});
    } else if (target) {
      if (tap.action === SPEND_WARNING_PAUSE_ACTION && target.kind === "agent") {
        // Paused or not, the chat opens: its row and menu then say what happened.
        await deps
          .pauseAgent?.({ serverId: target.serverId, agentId: target.agentId })
          .catch(() => {});
      }
      const opened = openPlace(target);
      if (opened) await opened;
    }
    deps.onOpened?.();
    deps.source.acknowledge(tap);
  }
  return {
    start() {
      const unsubscribe = deps.source.subscribe((tap) => {
        void receive(tap);
      });
      if (!launchTaken) {
        launchTaken = true;
        void deps.source.takeLaunchTap().then((tap) => {
          return tap ? receive(tap) : undefined;
        });
      }
      return unsubscribe;
    },
  };
}
