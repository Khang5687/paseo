import { hashCode } from "@getpaseo/protocol/command-run";
import { useCallback, useMemo, useState, type ReactElement } from "react";
import { View } from "react-native";
import Play from "lucide-react-native/icons/play";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { copyFenceCode, HighlightedCodeBlock } from "@/components/highlighted-code-block";
import { FencedCodeBlock, fencedCodeStyles } from "@/components/markdown/fence/code-block";
import type { CodeFencePhase } from "@/components/markdown/fence/registry";
import type { PlainFence } from "@/components/markdown/fence/split";
import { Button } from "@/components/ui/button";
import { CopyIconButton } from "@/components/ui/copy-icon-button";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative } from "@/constants/platform";
import { useHostRuntimeIsConnected, useHosts } from "@/runtime/host-runtime";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { CodeRunCard, CommandRiskLabel } from "./card";
import { shellFenceCommand } from "./command";
import { codeRunKey } from "./run-key";
import { useCodeRunScope, type CodeRunScope } from "./scope";
import { useCodeRunStore } from "./store";
import {
  hasRunRequest,
  matchCodeRunHost,
  parseFenceInfo,
  resolveCodeRunTarget,
  targetServerId,
  type CodeRunTarget,
  type FenceRunRequest,
} from "./target";
import { useAdoptHostRun } from "./use-host-run";

const ThemedCodeBlock = withUnistyles(HighlightedCodeBlock);
const NO_WORKSPACES: ReadonlyMap<string, WorkspaceDescriptor> = new Map();

interface CodeFenceProps {
  code: string;
  language: string;
  phase: CodeFencePhase;
  /** The info string after the language, where `host=`, `cwd=` and `tell=` live. */
  meta?: string | null;
}

/** A Markdown code fence. Shell fences in a chat that can run them get a Run control. */
export function CodeFence({ code, language, phase, meta }: CodeFenceProps) {
  const scope = useCodeRunScope();
  const info = useMemo(() => parseFenceInfo(language, meta), [language, meta]);
  const command = useMemo(
    () => (scope ? shellFenceCommand(info.language, code) : null),
    [scope, info.language, code],
  );
  if (!scope || command === null) return <FencedCodeBlock code={code} language={language} />;
  return (
    <RunnableFence
      scope={scope}
      code={code}
      language={info.language}
      request={info.request}
      tellMarked={info.tell}
      command={command}
      phase={phase}
    />
  );
}

/** Whether a native fence must leave the library's text view to get its Run control. */
export function isRunnableShellFence(language: string, code: string): boolean {
  return shellFenceCommand(parseFenceInfo(language, null).language, code) !== null;
}

/** A runnable fence with options after its language (`host=`, `cwd=`, `tell=`). */
export function isRunnableTaggedShellFence(
  language: string,
  code: string,
  meta: string | null,
): boolean {
  const info = parseFenceInfo(language, meta);
  if (!hasRunRequest(info.request) && !info.tell) return false;
  return shellFenceCommand(info.language, code) !== null;
}

/** Draws a native fence that gets a Run control, and leaves every other one in the text. */
export function drawRunnableFence({
  code,
  language,
  meta,
  phase,
}: PlainFence): ReactElement | null {
  if (!isRunnableShellFence(language, code)) return null;
  return <CodeFence code={code} language={language} meta={meta} phase={phase} />;
}

/** The web engine draws every other fence, but drops the info string these keep their options in. */
export function drawRunnableTaggedFence({
  code,
  language,
  meta,
  phase,
}: PlainFence): ReactElement | null {
  if (!isRunnableTaggedShellFence(language, code, meta)) return null;
  return <CodeFence code={code} language={language} meta={meta} phase={phase} />;
}

/**
 * The host and folder a fence's `host=`/`cwd=` point at, as the app sees that host now. Needs
 * you's to-do rows use it too, so their Run lands where the chat's would.
 */
export function useCodeRunTarget(chatScope: CodeRunScope, request: FenceRunRequest): CodeRunTarget {
  const hosts = useHosts();
  const host = useMemo(() => {
    if (request.host !== null) return matchCodeRunHost(request.host, hosts);
    const chatHost = hosts.find((entry) => entry.serverId === chatScope.serverId);
    return chatHost ?? { serverId: chatScope.serverId, label: chatScope.serverId };
  }, [chatScope.serverId, hosts, request.host]);
  const serverId = host?.serverId ?? chatScope.serverId;
  const connected = useHostRuntimeIsConnected(serverId);
  const homeDirectory = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.homeDirectory ?? null,
  );
  const workspaces = useSessionStore(
    (state) => state.sessions[serverId]?.workspaces ?? NO_WORKSPACES,
  );
  const keepsChatDrawers = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.chatTerminals === true,
  );
  return useMemo(
    () =>
      resolveCodeRunTarget(chatScope, request, {
        host,
        connected,
        homeDirectory,
        workspaces: workspaces.values(),
        keepsChatDrawers,
      }),
    [chatScope, connected, homeDirectory, host, keepsChatDrawers, request, workspaces],
  );
}

function RunnableFence({
  scope,
  code,
  language,
  request,
  tellMarked,
  command,
  phase,
}: {
  scope: CodeRunScope;
  code: string;
  language: string | null;
  request: FenceRunRequest;
  tellMarked: boolean;
  command: string;
  phase: CodeFencePhase;
}) {
  const target = useCodeRunTarget(scope, request);
  // An unknown host never starts a run, so its key only has to keep the card's draft apart.
  const serverId = targetServerId(target) ?? "";
  const runKey = useMemo(
    () => codeRunKey(serverId, scope, hashCode(code)),
    [serverId, scope, code],
  );
  useAdoptHostRun(scope, runKey, command);
  const hasRun = useCodeRunStore(
    (state) => state.records[runKey] !== undefined || state.live[runKey] !== undefined,
  );
  const [drafting, setDrafting] = useState(false);
  const openDraft = useCallback(() => setDrafting(true), []);
  const closeDraft = useCallback(() => setDrafting(false), []);
  const cardOpen = hasRun || drafting;
  // A fence still arriving may be cut mid-command.
  const available = phase === "complete" && !cardOpen;
  // Touch layouts get a labeled 44pt button under the block, with Copy beside it so the block
  // keeps no empty line for it; hover layouts keep the icon by Copy.
  const compact = useIsCompactFormFactor();
  const touch = isNative || compact;
  const run = useMemo(() => ({ onPress: openDraft, available }), [openDraft, available]);
  return (
    <View>
      <ThemedCodeBlock
        code={code}
        language={language}
        run={touch ? undefined : run}
        hidesCopy={touch && available}
        uniProps={fencedCodeStyles}
      />
      {touch && available ? <TouchRunRow code={code} command={command} onRun={openDraft} /> : null}
      {cardOpen ? (
        <CodeRunCard
          runKey={runKey}
          target={target}
          openTerminal={scope.openTerminal}
          chat={scope}
          command={command}
          tellMarked={tellMarked}
          onClose={closeDraft}
        />
      ) : null}
    </View>
  );
}

function TouchRunRow({
  code,
  command,
  onRun,
}: {
  code: string;
  command: string;
  onRun: () => void;
}) {
  const { t } = useTranslation();
  const copy = useCallback(() => copyFenceCode(code), [code]);
  return (
    <View style={styles.touchRow}>
      <Button
        variant="secondary"
        size="md"
        leftIcon={Play}
        onPress={onRun}
        accessibilityLabel={t("codeRun.runCommand")}
        testID="code-block-run"
      >
        {t("codeRun.run")}
      </Button>
      <View style={styles.risk}>
        <CommandRiskLabel command={command} />
      </View>
      <CopyIconButton onCopy={copy} label={t("message.actions.copyCode")} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  touchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    marginTop: theme.spacing[2],
  },
  risk: {
    flex: 1,
    minWidth: 0,
  },
}));
