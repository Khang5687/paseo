import { useRef, ReactNode, useCallback, useEffect } from "react";
import { Buffer } from "buffer";
import { AppState } from "react-native";
import { getIsElectron, isNative } from "@/constants/platform";
import { observeOpenWorkspaceAgentIds } from "@/stores/workspace-layout-store";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useClientActivity } from "@/hooks/use-client-activity";
import { useAppVisible } from "@/hooks/use-app-visible";
import { isGettingReady, isUnattended, useIsGettingReady } from "@/ready-at-push";
import { startPushNotifications } from "@/push-notifications";
import { startFileDeviceRegistration } from "@/send-to/register";
import { useSendToStore } from "@/send-to/store";
import {
  createSetAgentInitializing,
  fetchWithAgentInitialization,
} from "@/hooks/use-agent-initialization";
import { planTimelineTailFetch } from "@/timeline/timeline-sync-plan";
import { requestTimelineReplacement } from "@/timeline/timeline-replacement";
import { type ViewedTimelineOwner } from "@/timeline/viewed-timeline-sync";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { parseServerInfoStatusPayload } from "@getpaseo/protocol/messages";
import type { AgentAttentionNotificationPayload } from "@getpaseo/protocol/agent-attention-notification";
import {
  deliverAgentAttentionOsNotification,
  deliverPluginOsNotification,
  deliverTerminalAttentionOsNotification,
  getCurrentNotificationPreferences,
} from "./session-notifications";

import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useVoiceAudioEngineOptional, useVoiceRuntimeOptional } from "@/contexts/voice-context";
import type { AudioPlaybackSource } from "@/audio";
import { runAfterActiveSwitch } from "@/mobile-panels/switch-activity";
import { toDaemonServerInfo, useSessionStore } from "@/stores/session-store";
import { afterPaintScheduler } from "@/utils/after-paint-scheduler";
import { answerScreenChecks } from "@/desktop/electron/screen-check";
import { sendOsNotification } from "@/utils/os-notifications";
import { noteNotificationData } from "@/notes/notification";
import { getIsAppVisible } from "@/utils/app-visibility";
import { isVoiceActiveElsewhereError } from "@/voice/voice-start-error";
import { derivePendingPermissionKey } from "@/utils/agent-snapshots";
import { useToast } from "@/contexts/toast-context";
import { toErrorMessage } from "@/utils/error-messages";
import { showProviderNoticeToast } from "@/utils/provider-notice-toast";
import { applyCheckoutStatusUpdateFromEvent } from "@/git/checkout-status-cache";
import { resyncProviderSubagents, useProviderSubagentStore } from "@/subagents/provider-store";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { answerVoiceFindChatsRequest } from "@/voice/voice-host-chats";
import { handleVoiceAttachMediaRequest } from "@/voice/voice-attach-media-request";
import { useWakeWordSupported } from "@/voice/wake-word/use-wake-word-supported";
import { buzzForVoiceAlert } from "@/voice/voice-alert-haptic";
import { useDaemonConfig } from "@/hooks/use-daemon-config";

// Re-export types from session-store and draft-store for backward compatibility
export type { DraftInput } from "@/stores/draft-store";
export type {
  Agent,
  ExplorerEntry,
  ExplorerEntryKind,
  AgentFileExplorerState,
} from "@/stores/session-store";

type AudioOutputPayload = Extract<SessionOutboundMessage, { type: "audio_output" }>["payload"];

interface BufferedAudioChunk {
  chunkIndex: number;
  audio: string;
  format: string;
  id: string;
}

function decodeBase64Chunk(base64: string): Uint8Array {
  return Buffer.from(base64, "base64");
}

function buildAudioPlaybackSource(chunks: BufferedAudioChunk[]): AudioPlaybackSource {
  const decodedChunks = chunks.map((chunk) => decodeBase64Chunk(chunk.audio));
  const totalSize = decodedChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const output = new Uint8Array(totalSize);
  let offset = 0;
  for (const chunk of decodedChunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }

  const format = chunks[0]?.format ?? "pcm";
  let mimeType: string;
  if (format === "pcm") mimeType = "audio/pcm;rate=24000;bits=16";
  else if (format === "mp3") mimeType = "audio/mpeg";
  else mimeType = `audio/${format}`;

  const bytes = output.slice();
  return {
    size: bytes.byteLength,
    type: mimeType,
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  };
}

function notifyVoiceAbortFailure(
  data: Extract<SessionOutboundMessage, { type: "activity_log" }>["payload"],
  notifyError: (message: string) => void,
): void {
  if (data.type === "error" && data.metadata?.voiceAbortFailed === true) {
    notifyError(data.content);
  }
}

interface SessionProviderSharedProps {
  children: ReactNode;
  serverId: string;
}

interface SessionProviderClientProps extends SessionProviderSharedProps {
  client: DaemonClient;
}

export type SessionProviderProps = SessionProviderClientProps;

function SessionProviderWithClient({ children, serverId, client }: SessionProviderClientProps) {
  return (
    <SessionProviderInternal serverId={serverId} client={client}>
      {children}
    </SessionProviderInternal>
  );
}

// SessionProvider: Daemon client message handler that updates Zustand store
export function SessionProvider(props: SessionProviderProps) {
  return <SessionProviderWithClient {...props} />;
}

function SessionProviderInternal({ children, serverId, client }: SessionProviderClientProps) {
  const { t } = useTranslation();
  const voiceRuntime = useVoiceRuntimeOptional();
  const voiceAudioEngine = useVoiceAudioEngineOptional();
  const queryClient = useQueryClient();
  const isConnected = useHostRuntimeIsConnected(serverId);
  // COMPAT(pluginNotifications): added in v0.18.0, remove gate after 2027-06-01.
  const supportsPluginNotifications =
    useHostFeature(serverId, "pluginNotifications") ||
    client.getLastServerInfoMessage()?.features?.pluginNotifications === true;
  const toast = useToast();
  // "Hey Jarvis" settings live in the host's config; the detector runs on this device.
  const supportsWakeWord = useWakeWordSupported(serverId);
  const wakeWordConfig = useDaemonConfig(supportsWakeWord && voiceRuntime ? serverId : null).config
    ?.features?.voiceMode;
  const wakeWordEnabled = wakeWordConfig ? wakeWordConfig.wakeWord !== false : null;
  const wakeWordThreshold = wakeWordConfig?.wakeWordThreshold;

  // Zustand store actions
  const setIsPlayingAudio = useSessionStore((state) => state.setIsPlayingAudio);
  const setAgentStreamTail = useSessionStore((state) => state.setAgentStreamTail);
  const setAgentStreamHead = useSessionStore((state) => state.setAgentStreamHead);
  const clearAgentStreamHead = useSessionStore((state) => state.clearAgentStreamHead);
  const setInitializingAgents = useSessionStore((state) => state.setInitializingAgents);
  const setAgents = useSessionStore((state) => state.setAgents);
  const flushAgentLastActivity = useSessionStore((state) => state.flushAgentLastActivity);
  const setPendingPermissions = useSessionStore((state) => state.setPendingPermissions);
  const updateSessionServerInfo = useSessionStore((state) => state.updateSessionServerInfo);
  const setViewedTimelineSync = useSessionStore((state) => state.setViewedTimelineSync);

  // Track focused agent for heartbeat
  const focusedAgentId = useSessionStore(
    (state) => state.sessions[serverId]?.focusedAgentId ?? null,
  );
  const focusedTerminalId = useSessionStore(
    (state) => state.sessions[serverId]?.focusedTerminalId ?? null,
  );
  const _sessionStateTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attentionNotifiedRef = useRef<Map<string, number>>(new Map());
  const appStateRef = useRef(AppState.currentState);
  const viewedTimelineSyncRef = useRef<ViewedTimelineOwner | null>(null);
  const audioOutputBuffersRef = useRef<Map<string, BufferedAudioChunk[]>>(new Map());
  const activeAudioGroupsRef = useRef<Set<string>>(new Set());
  const isAppVisible = useAppVisible();
  const isReadying = useIsGettingReady(serverId);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      appStateRef.current = nextState;
    });

    return () => {
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    viewedTimelineSyncRef.current?.setActive(isAppVisible || isReadying);
  }, [isAppVisible, isReadying]);

  // COMPAT(timelineStoredOnly): added after v0.22.4, remove gate after 2027-06-26.
  const canReadAhead = useHostFeature(serverId, "timelineStoredOnly");
  useEffect(() => {
    if (!canReadAhead || !isConnected || !isAppVisible) return undefined;
    return getHostRuntimeStore().readTimelinesAhead(serverId);
  }, [canReadAhead, isAppVisible, isConnected, serverId]);

  // Client activity tracking (heartbeat, push token registration)
  useClientActivity({
    client,
    focusedAgentId,
    focusedTerminalId,
    isUnattended,
  });
  useEffect(
    () => startPushNotifications({ client, serverId, queryClient }),
    [client, queryClient, serverId],
  );

  const notifyAgentAttention = useCallback(
    (params: {
      agentId: string;
      reason: "finished" | "error" | "permission";
      timestamp: string;
      notification?: AgentAttentionNotificationPayload;
    }) => {
      // An older host leaves the words of the notification to the chat's last reply here.
      viewedTimelineSyncRef.current?.flushStreamAgent(params.agentId);
      deliverAgentAttentionOsNotification({
        serverId,
        params,
        appState: appStateRef.current,
        session: useSessionStore.getState().sessions[serverId],
        attentionNotified: attentionNotifiedRef.current,
        preferences: getCurrentNotificationPreferences(queryClient),
        sendNotification: sendOsNotification,
      });
    },
    [queryClient, serverId],
  );

  useEffect(() => {
    const unregister = voiceRuntime?.registerSession({
      serverId,
      setVoiceMode: async (enabled, agentId, arrival) => {
        if (!client) {
          throw new Error(t("common.errors.daemonUnavailable"));
        }
        try {
          const features = client.getLastServerInfoMessage()?.features;
          // COMPAT(voiceNavigate): older hosts ignore it; with it, a spoken "go to" moves voice.
          // COMPAT(voiceNavigateHosts): added after v0.18.1, remove gate after 2027-12-01.
          // Without it the host only goes to its own chats and never asks for the others.
          await client.setVoiceMode(enabled, agentId, {
            navigation: features?.voiceNavigate === true,
            navigationHosts: features?.voiceNavigateHosts === true,
            stopListening: features?.voiceStopListening === true,
            ...(features?.voiceNavigateHosts === true && arrival ? { arrival } : {}),
            // COMPAT(voiceAttachMedia): added after v0.18.1, remove gate after 2027-12-01.
            // Without it the host sends "attach a photo" to the agent as words.
            attachMedia: features?.voiceAttachMedia === true,
            // COMPAT(voiceMicFlow): added after v0.18.1, remove gate after 2027-12-01.
            // Older hosts never sleep the mic, so there is nothing to show or wake.
            micFlow: features?.voiceMicFlow === true,
            // COMPAT(voiceLiveText): added after v0.18.1, remove gate after 2027-12-01.
            liveText: features?.voiceLiveText === true,
            // COMPAT(voiceAlerts): added after v0.18.1, remove gate after 2027-12-01.
            alerts: features?.voiceAlerts === true,
            // COMPAT(voiceWaitingOver): fork, remove gate after 2027-12-01.
            waitingOver: features?.voiceWaitingOver === true,
          });
        } catch (error) {
          if (isVoiceActiveElsewhereError(error)) {
            throw new Error(t("composer.voice.activeOnAnotherDevice"), { cause: error });
          }
          throw error;
        }
      },
      sendVoiceAudioChunk: async (audioData, mimeType) => {
        if (!client) {
          throw new Error(t("common.errors.daemonUnavailable"));
        }
        await client.sendVoiceAudioChunk(audioData, mimeType);
      },
      audioPlayed: async (chunkId) => {
        if (!client) {
          throw new Error(t("common.errors.daemonUnavailable"));
        }
        await client.audioPlayed(chunkId);
      },
      abortRequest: async () => {
        if (!client) {
          throw new Error(t("common.errors.daemonUnavailable"));
        }
        await client.abortRequest();
      },
      wake: async (source) => {
        if (!client) {
          throw new Error(t("common.errors.daemonUnavailable"));
        }
        if (client.getLastServerInfoMessage()?.features?.voiceMicFlow !== true) return;
        await client.wakeVoice(source);
      },
      reportCapture: async (capture) => {
        // COMPAT(voiceCaptureInfo): added after v0.18.1, remove gate after 2027-12-01.
        if (!client || client.getLastServerInfoMessage()?.features?.voiceCaptureInfo !== true) {
          return;
        }
        await client.reportVoiceCapture(capture);
      },
      reportWakeWordError: async (message) => {
        // COMPAT(voiceWakeWordError): added after v0.18.1, remove gate after 2027-12-01.
        if (!client || client.getLastServerInfoMessage()?.features?.voiceWakeWordError !== true) {
          return;
        }
        await client.reportVoiceWakeWordError(message);
      },
      setAssistantAudioPlaying: (isPlaying) => {
        setIsPlayingAudio(serverId, isPlaying);
      },
    });
    return () => unregister?.();
  }, [client, serverId, setIsPlayingAudio, t, voiceRuntime]);

  useEffect(() => {
    if (!voiceRuntime) return;
    voiceRuntime.setWakeWordSettings(
      serverId,
      supportsWakeWord && wakeWordEnabled !== null && wakeWordThreshold !== undefined
        ? { enabled: wakeWordEnabled, threshold: wakeWordThreshold }
        : null,
    );
    return () => voiceRuntime.setWakeWordSettings(serverId, null);
  }, [serverId, supportsWakeWord, voiceRuntime, wakeWordEnabled, wakeWordThreshold]);

  useEffect(() => {
    voiceRuntime?.updateSessionConnection(serverId, isConnected);
  }, [isConnected, serverId, voiceRuntime]);

  // If the client drops mid-initialization, clear pending flags
  useEffect(() => {
    if (!isConnected) {
      flushAgentLastActivity();
      setInitializingAgents(serverId, new Map());
    }
  }, [flushAgentLastActivity, serverId, isConnected, setInitializingAgents]);

  useEffect(() => {
    const setAgentInitializing = createSetAgentInitializing(serverId, setInitializingAgents);
    const onStream = (message: SessionOutboundMessage) => {
      if (message.type !== "agent_stream") return;
      const { agentId, event, timestamp, seq, seqStart, epoch } = message.payload;
      if (
        event.type === "turn_started" ||
        event.type === "turn_completed" ||
        event.type === "turn_failed" ||
        event.type === "turn_canceled"
      ) {
        voiceRuntime?.onTurnEvent(serverId, agentId, event.type);
      }
      sync.applyStreamEvent(agentId, {
        event,
        seq,
        seqStart,
        epoch,
        timestamp: new Date(timestamp),
      });

      // NOTE: We don't update lastActivityAt on every stream event to prevent
      // cascading rerenders. The agent_update handler updates agent.lastActivityAt
      // on status changes, which is sufficient for sorting and display purposes.
    };
    const onReplacement = (message: SessionOutboundMessage) => {
      if (message.type !== "agent.timeline.replacement") return;
      void requestTimelineReplacement(
        {
          fetchAgentTimeline: (agentId, request) =>
            getHostRuntimeStore().fetchAgentTimeline(serverId, agentId, request),
        },
        message.payload.agentId,
      ).catch((error: unknown) => {
        console.warn("[Session] timeline replacement refresh failed", { serverId, error });
      });
    };
    const onRewind = (message: SessionOutboundMessage) => {
      if (message.type !== "agent.timeline.rewind") return;
      const { agentId, epoch, seq, retireFromSeq } = message.payload;
      sync.applyStreamEvent(agentId, {
        event: { type: "rewind", retireFromSeq },
        seq,
        epoch,
        timestamp: new Date(),
      });
    };
    const sync = getHostRuntimeStore().createViewedTimelineOwner(serverId, {
      afterPaint: afterPaintScheduler,
      whenRevealed: runAfterActiveSwitch,
      canCheckFreshness: () =>
        client.getLastServerInfoMessage()?.features?.timelineFreshnessCheck === true,
      observe: (agentIds, cursors) => {
        const observation = client.observeTimeline(agentIds, { cursors });
        observation.subscribe({
          snapshot: () => {},
          update: (message) => {
            if (message.type === "agent_stream") onStream(message);
            else if (message.type === "agent.timeline.replacement") onReplacement(message);
            else if (message.type === "agent.timeline.rewind") onRewind(message);
          },
        });
        return observation;
      },
      fetchPage: (agentId, request, options) =>
        fetchWithAgentInitialization({
          serverId,
          agentId,
          direction: request.direction,
          setAgentInitializing,
          fetch: async () => {
            const { page, outcome } = await getHostRuntimeStore().fetchAgentTimelinePage(
              serverId,
              agentId,
              request,
              options,
            );
            return { hasNewer: page.hasNewer, endCursor: page.endCursor, outcome };
          },
        }),
      fetchLatestTail: async (agentId) => {
        await getHostRuntimeStore().fetchAgentTimeline(serverId, agentId, planTimelineTailFetch());
      },
      reportError: (error) => {
        console.warn("[Session] viewed timeline synchronization failed", { serverId, error });
      },
    });
    viewedTimelineSyncRef.current = sync;
    setViewedTimelineSync(serverId, sync);
    sync.setActive(getIsAppVisible(appStateRef.current) || isGettingReady(serverId));
    // An online client replacement leaves isConnected unchanged, so seed each new owner.
    sync.setConnected(client.getConnectionState().status === "connected");
    const stopObservingOpenChats = observeOpenWorkspaceAgentIds(serverId, (agentIds) =>
      sync.replaceOpenTabAgentIds(agentIds),
    );

    return () => {
      stopObservingOpenChats();
      if (viewedTimelineSyncRef.current === sync) {
        viewedTimelineSyncRef.current = null;
      }
      setViewedTimelineSync(serverId, null);
      sync.dispose();
    };
  }, [client, serverId, setInitializingAgents, setViewedTimelineSync, voiceRuntime]);

  // Straight from the client: a sign-in draws the whole app again, and the question for the chat on
  // screen would wait behind that.
  useEffect(
    () =>
      client.subscribeConnectionStatus(({ status }) =>
        viewedTimelineSyncRef.current?.setConnected(status === "connected"),
      ),
    [client],
  );

  // Fired notes ride their own feed: hosts that predate notes reject the unknown event name,
  // which would break the main feed below.
  const supportsNotes = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.notes === true,
  );
  useEffect(() => {
    if (!supportsNotes) return;
    const feed = client.observeEvents(["notes.fired"], { notifications: true });
    const unsubscribe = feed.subscribe({
      snapshot: () => {},
      update: (message) => {
        if (message.type !== "notes.fired") return;
        const { note, title, body, shouldNotify } = message.payload;
        if (!shouldNotify) return;
        void sendOsNotification({ title, body, data: noteNotificationData(serverId, note) });
      },
    });
    return () => {
      unsubscribe();
      void feed
        .release()
        .catch((error) => console.warn("[Session] Failed to release notes feed", error));
    };
  }, [client, serverId, supportsNotes]);

  // Send to: tell the host what this device is called, and take the files it sends here. Hosts
  // that predate it reject the unknown event name, so this feed is separate too.
  const supportsSendToDevice = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.sendToDevice === true,
  );
  useEffect(() => {
    if (!supportsSendToDevice) return;
    const stopRegistration = startFileDeviceRegistration({ client, serverId });
    const feed = client.observeEvents(["files.sent"], { notifications: true });
    const unsubscribe = feed.subscribe({
      snapshot: () => {},
      update: (message) => {
        if (message.type !== "files.sent") return;
        const { path, title, body } = message.payload;
        // A phone's own push shows no banner while the app is open, so the app says it. Desktop
        // and web have no push; the OS notification is the note.
        if (isNative) {
          useSendToStore.getState().announce({ serverId, path, title });
          return;
        }
        void sendOsNotification({ title, body, data: { serverId, sentFilePath: path } });
      },
    });
    return () => {
      stopRegistration();
      unsubscribe();
      void feed
        .release()
        .catch((error) => console.warn("[Session] Failed to release send-to feed", error));
    };
  }, [client, serverId, supportsSendToDevice]);

  // The host asks the desktop app whether the computer is locked. Hosts that predate it reject the
  // unknown event name, so this feed is separate too.
  const supportsScreenCheck = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.screenCheck === true,
  );
  useEffect(() => {
    if (!supportsScreenCheck || !getIsElectron()) return;
    return answerScreenChecks(client);
  }, [client, supportsScreenCheck]);

  // Daemon message handlers - directly update Zustand store
  useEffect(() => {
    const feeds = client.observeEvents(
      [
        "agent_attention_required",
        "terminal_attention_required",
        "agent_permission_request",
        "agent_permission_resolved",
        "agent.provider_subagents.update",
        "checkout_status_update",
        "status.server_info",
      ],
      { notifications: true },
    );
    const onFeed = (
      type: SessionOutboundMessage["type"],
      handler: (message: SessionOutboundMessage) => void,
    ) =>
      feeds.subscribe({
        snapshot: () => {},
        update: (message) => {
          if (message.type === type) handler(message);
        },
      });

    const unsubAgentAttention = onFeed("agent_attention_required", (message) => {
      if (message.type !== "agent_attention_required") return;
      const notification = message.payload;
      if (notification.shouldNotify) {
        notifyAgentAttention(notification);
      }
    });

    const unsubProviderSubagentUpdate = feeds.subscribe({
      snapshot: () => {
        void resyncProviderSubagents(client, serverId);
      },
      update: (message) => {
        if (message.type !== "agent.provider_subagents.update") return;
        useProviderSubagentStore.getState().applyUpdate(serverId, message.payload);
      },
    });

    const unsubCheckoutStatusUpdate = onFeed("checkout_status_update", (message) => {
      if (message.type !== "checkout_status_update") return;
      applyCheckoutStatusUpdateFromEvent({ queryClient, serverId, message });
    });

    const unsubStatus = onFeed("status", (message) => {
      if (message.type !== "status") return;
      const serverInfo = parseServerInfoStatusPayload(message.payload);
      if (serverInfo) {
        updateSessionServerInfo(serverId, toDaemonServerInfo(serverInfo));
        return;
      }
    });

    const unsubPermissionRequest = onFeed("agent_permission_request", (message) => {
      if (message.type !== "agent_permission_request") return;
      const { agentId, request } = message.payload;

      setPendingPermissions(serverId, (prev) => {
        const next = new Map(prev);
        const key = derivePendingPermissionKey(agentId, request);
        next.set(key, { key, agentId, request });
        return next;
      });
    });

    const unsubPermissionResolved = onFeed("agent_permission_resolved", (message) => {
      if (message.type !== "agent_permission_resolved") return;
      const { requestId, agentId } = message.payload;

      setPendingPermissions(serverId, (prev) => {
        const next = new Map(prev);
        const derivedKey = `${agentId}:${requestId}`;
        if (!next.delete(derivedKey)) {
          for (const [key, pending] of next.entries()) {
            if (pending.agentId === agentId && pending.request.id === requestId) {
              next.delete(key);
              break;
            }
          }
        }
        return next;
      });
    });

    const unsubAudioOutput = client.on("audio_output", async (message) => {
      if (message.type !== "audio_output") return;
      if (!voiceAudioEngine) {
        return;
      }

      const payload: AudioOutputPayload = message.payload;
      if (payload.isVoiceMode && voiceRuntime) {
        voiceRuntime.handleAudioOutput(serverId, payload);
        return;
      }

      const playbackGroupId = payload.groupId ?? payload.id;
      const chunkIndex = payload.chunkIndex ?? 0;
      const isFinalChunk = payload.isLastChunk ?? true;

      if (!audioOutputBuffersRef.current.has(playbackGroupId)) {
        audioOutputBuffersRef.current.set(playbackGroupId, []);
      }

      const bufferedChunks = audioOutputBuffersRef.current.get(playbackGroupId)!;
      bufferedChunks.push({
        chunkIndex,
        audio: payload.audio,
        format: payload.format,
        id: payload.id,
      });

      activeAudioGroupsRef.current.add(playbackGroupId);
      setIsPlayingAudio(serverId, true);

      if (!isFinalChunk) {
        return;
      }

      bufferedChunks.sort((left, right) => left.chunkIndex - right.chunkIndex);
      const chunkIds = bufferedChunks.map((chunk) => chunk.id);
      const shouldPlay =
        !payload.isVoiceMode || (voiceRuntime?.shouldPlayVoiceAudio(serverId) ?? false);
      const audioBlob = buildAudioPlaybackSource(bufferedChunks);
      function logAudioPlayedError(error: unknown): void {
        console.warn("[Session] Failed to confirm audio playback:", error);
      }
      const confirmAudioPlayed = async () => {
        await Promise.all(
          chunkIds.map((chunkId) => client.audioPlayed(chunkId).catch(logAudioPlayedError)),
        );
      };

      let startedVoicePlayback = false;
      try {
        if (shouldPlay) {
          if (payload.isVoiceMode) {
            startedVoicePlayback = true;
            voiceRuntime?.onAssistantAudioStarted(serverId);
          }
          await voiceAudioEngine.play(audioBlob);
        }
        await confirmAudioPlayed();
      } catch (error) {
        console.error("[Session] Audio playback error:", error);
        await confirmAudioPlayed();
      } finally {
        audioOutputBuffersRef.current.delete(playbackGroupId);
        activeAudioGroupsRef.current.delete(playbackGroupId);
        setIsPlayingAudio(serverId, activeAudioGroupsRef.current.size > 0);

        if (startedVoicePlayback) {
          voiceRuntime?.onAssistantAudioFinished(serverId);
        }
      }
    });

    const unsubActivity = client.on("activity_log", (message) => {
      if (message.type !== "activity_log") return;
      notifyVoiceAbortFailure(message.payload, toast.error);
    });

    const unsubTranscription = client.on("transcription_result", (message) => {
      if (message.type !== "transcription_result") return;

      const transcriptText = message.payload.text.trim();
      voiceRuntime?.onTranscriptionResult(serverId, transcriptText);
    });

    const unsubVoiceInputState = client.on("voice_input_state", (message) => {
      if (message.type !== "voice_input_state") return;
      voiceRuntime?.onServerSpeechStateChanged(serverId, message.payload.isSpeaking);
    });

    const unsubVoiceListenState = client.on("voice.listen_state", (message) => {
      if (message.type !== "voice.listen_state") return;
      voiceRuntime?.onListenStateChanged(serverId, message.payload);
    });

    const unsubVoiceLiveText = client.on("voice.live_text", (message) => {
      if (message.type !== "voice.live_text") return;
      voiceRuntime?.onLiveText(serverId, message.payload.text);
    });

    const unsubVoiceWaitingOver = client.on("voice.waiting_over", (message) => {
      if (message.type !== "voice.waiting_over") return;
      voiceRuntime?.onWaitingOver(serverId, message.payload.waiting);
    });

    const unsubVoiceAlert = client.on("voice.alert", (message) => {
      if (message.type !== "voice.alert") return;
      if (!voiceRuntime?.shouldPlayVoiceAudio(serverId)) return;
      buzzForVoiceAlert(message.payload.kind);
    });

    // A spoken "go to <project> <chat>": open that chat and move voice there, on this host or
    // on another one the app is connected to (`serverId`), which then says where voice is.
    const unsubVoiceNavigate = client.on("voice.navigate", (message) => {
      if (message.type !== "voice.navigate" || !voiceRuntime) return;
      const { agentId, workspaceId, speech } = message.payload;
      const targetServerId = message.payload.serverId ?? serverId;
      navigateToAgent({ serverId: targetServerId, agentId, workspaceId });
      voiceRuntime.startVoice(targetServerId, agentId, { arrivalSpeech: speech }).catch((error) => {
        toast.error(toErrorMessage(error));
      });
    });

    // A spoken "stop listening": end voice exactly like the End voice button. The agent's run goes on.
    const unsubVoiceStop = client.on("voice.stop", (message) => {
      if (message.type !== "voice.stop" || !voiceRuntime) return;
      voiceRuntime.stopVoice().catch((error) => {
        toast.error(toErrorMessage(error));
      });
    });

    // The host with voice asks which of the app's other hosts has a spoken name or chat.
    const unsubVoiceFindChats = client.on("voice.navigate.find_chats.request", (message) => {
      if (message.type !== "voice.navigate.find_chats.request") return;
      client.answerVoiceFindChats(answerVoiceFindChatsRequest(serverId, message.payload));
    });

    // A spoken "attach a photo": open the picker, upload what was picked, answer the host.
    const unsubVoiceAttachMedia = client.on("voice.attach_media.request", (message) => {
      if (message.type !== "voice.attach_media.request") return;
      void handleVoiceAttachMediaRequest({ client, toast, requestId: message.payload.requestId });
    });

    const unsubTerminalAttention = onFeed("terminal_attention_required", (message) => {
      if (message.type !== "terminal_attention_required") {
        return;
      }
      deliverTerminalAttentionOsNotification({
        serverId,
        payload: message.payload,
        preferences: getCurrentNotificationPreferences(queryClient),
        sendNotification: sendOsNotification,
      });
    });

    return () => {
      void feeds
        .release()
        .catch((error) => console.warn("[Session] Failed to release feeds", error));
      unsubProviderSubagentUpdate();
      unsubAgentAttention();
      unsubCheckoutStatusUpdate();
      unsubStatus();
      unsubPermissionRequest();
      unsubPermissionResolved();
      unsubAudioOutput();
      unsubActivity();
      unsubTranscription();
      unsubVoiceInputState();
      unsubVoiceListenState();
      unsubVoiceLiveText();
      unsubVoiceWaitingOver();
      unsubVoiceAlert();
      unsubVoiceNavigate();
      unsubVoiceFindChats();
      unsubVoiceAttachMedia();
      unsubVoiceStop();
      unsubTerminalAttention();
    };
  }, [
    client,
    queryClient,
    serverId,
    setIsPlayingAudio,
    setAgentStreamTail,
    setAgentStreamHead,
    clearAgentStreamHead,
    setInitializingAgents,
    setAgents,
    setPendingPermissions,
    notifyAgentAttention,
    updateSessionServerInfo,
    toast,
    voiceRuntime,
    voiceAudioEngine,
  ]);

  useEffect(() => {
    // Native apps receive plugin alerts via remote push only (`sendOsNotification` is a no-op
    // on native). Subscribing on native would mark the phone as the active in-app recipient and
    // suppress its own Expo push without rendering anything in-app.
    // COMPAT(pluginNotifications): added in v0.18.0, remove gate after 2027-06-01.
    if (isNative || !supportsPluginNotifications) {
      return;
    }
    const pluginNotificationsFeed = client.observeEvents(["plugin.notification"], {
      notifications: true,
    });
    const unsubPluginNotification = pluginNotificationsFeed.subscribe({
      snapshot: () => {},
      update: (message) => {
        if (message.type !== "plugin.notification") {
          return;
        }
        deliverPluginOsNotification({
          serverId,
          payload: message.payload,
          preferences: getCurrentNotificationPreferences(queryClient),
          sendNotification: sendOsNotification,
        });
      },
    });
    return () => {
      unsubPluginNotification();
      void pluginNotificationsFeed
        .release()
        .catch((error) =>
          console.warn("[Session] Failed to release plugin notifications feed", error),
        );
    };
  }, [client, queryClient, serverId, supportsPluginNotifications]);

  const _cancelAgentRun = useCallback(
    (agentId: string) => {
      if (!client) {
        console.warn("[Session] cancelAgent skipped: daemon unavailable");
        return;
      }
      void client.cancelAgent(agentId).catch((error) => {
        console.error("[Session] Failed to cancel agent:", error);
      });
    },
    [client],
  );

  const _deleteAgent = useCallback(
    (agentId: string) => {
      if (!client) {
        console.warn("[Session] deleteAgent skipped: daemon unavailable");
        return;
      }
      void client.deleteAgent(agentId).catch((error) => {
        console.error("[Session] Failed to delete agent:", error);
      });
    },
    [client],
  );

  const _archiveAgent = useCallback(
    (agentId: string) => {
      if (!client) {
        console.warn("[Session] archiveAgent skipped: daemon unavailable");
        return;
      }
      void client.archiveAgent(agentId).catch((error) => {
        console.error("[Session] Failed to archive agent:", error);
      });
    },
    [client],
  );

  const _restartServer = useCallback(
    (reason?: string) => {
      if (!client) {
        console.warn("[Session] restartServer skipped: daemon unavailable");
        return;
      }
      void client.restartServer(reason).catch((error) => {
        console.error("[Session] Failed to restart server:", error);
      });
    },
    [client],
  );

  const _setAgentMode = useCallback(
    (agentId: string, modeId: string) => {
      if (!client) {
        console.warn("[Session] setAgentMode skipped: daemon unavailable");
        return;
      }
      void client
        .setAgentMode(agentId, modeId)
        .then((notice) => showProviderNoticeToast(toast, notice))
        .catch((error) => {
          console.error("[Session] Failed to set agent mode:", error);
          toast.error(toErrorMessage(error));
        });
    },
    [client, toast],
  );

  const _setAgentModel = useCallback(
    (agentId: string, modelId: string | null) => {
      if (!client) {
        console.warn("[Session] setAgentModel skipped: daemon unavailable");
        return;
      }
      void client.setAgentModel(agentId, modelId).catch((error) => {
        console.error("[Session] Failed to set agent model:", error);
        toast.error(toErrorMessage(error));
      });
    },
    [client, toast],
  );

  const _setAgentThinkingOption = useCallback(
    (agentId: string, thinkingOptionId: string | null) => {
      if (!client) {
        console.warn("[Session] setAgentThinkingOption skipped: daemon unavailable");
        return;
      }
      void client
        .setAgentThinkingOption(agentId, thinkingOptionId)
        .then((notice) => showProviderNoticeToast(toast, notice))
        .catch((error) => {
          console.error("[Session] Failed to set agent thinking option:", error);
          toast.error(toErrorMessage(error));
        });
    },
    [client, toast],
  );

  const _respondToPermission = useCallback(
    (agentId: string, requestId: string, response: AgentPermissionResponse) => {
      if (!client) {
        console.warn("[Session] respondToPermission skipped: daemon unavailable");
        return;
      }
      void client.respondToPermission(agentId, requestId, response).catch((error) => {
        console.error("[Session] Failed to respond to permission:", error);
      });
    },
    [client],
  );

  return children;
}
