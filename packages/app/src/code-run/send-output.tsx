import { useCallback, useState } from "react";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import Check from "lucide-react-native/icons/check";
import Send from "lucide-react-native/icons/send";
import { runCommandLabel, TODO_RUN_TAIL_LINES } from "@getpaseo/protocol/owner-todo-commands";
import { Button } from "@/components/ui/button";
import type { ComposerEditingSession } from "@/composer/editing-session";
import { useWaitingRunResults } from "@/composer/run-results/waiting";
import { useOptionalToast } from "@/contexts/toast-api-context";
import { hasFinePointer } from "@/hooks/pointer-capabilities";
import { useHostFeature } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";
import { formatRunReport } from "./command";
import { saveRunLog } from "./run-log";
import { wasInterrupted } from "./runner";
import type { CodeRunScope } from "./scope";
import type { CodeRunRecord } from "./store";

interface FinishedRun {
  /** The host the command ran on, which may not be the chat's. */
  serverId: string;
  record: CodeRunRecord;
  lines: readonly string[];
}

/**
 * Puts a finished run on its chat, where it waits as a chip on every device for the owner's next
 * message. Nothing is sent now. The full output is saved first, on the host the command ran on.
 */
async function addRunToChat(
  chat: Pick<CodeRunScope, "serverId" | "agentId">,
  { serverId, record, lines }: FinishedRun,
): Promise<void> {
  const client = useSessionStore.getState().sessions[chat.serverId]?.client;
  if (!client) throw new Error("The chat's host is not connected");
  const { command, nonce, terminalId } = record;
  const exitCode = wasInterrupted(record) ? null : record.exitCode;
  const log = await saveRunLog({ serverId, terminalId }, runCommandLabel(command), nonce);
  await client.addAgentRunResult({
    agentId: chat.agentId,
    command,
    ...(exitCode === null ? {} : { exitCode }),
    runId: nonce,
    lines: lines.slice(-TODO_RUN_TAIL_LINES),
    ...(log ? { log } : {}),
  });
}

/** "Send output to agent" on a finished run; it reads as done while the run's chip waits. */
export function SendOutputButton({
  chat,
  composer,
  run,
}: {
  /** The card's own chat, never the focused one. */
  chat: Pick<CodeRunScope, "serverId" | "agentId">;
  composer: ComposerEditingSession;
  run: FinishedRun;
}) {
  const { t } = useTranslation();
  const toast = useOptionalToast();
  const addsChip = useHostFeature(chat.serverId, "runResultAdd");
  const waiting = useWaitingRunResults(chat.serverId, chat.agentId).some(
    (result) => result.id === run.record.nonce,
  );
  const [adding, setAdding] = useState(false);
  const send = useCallback(async () => {
    if (!addsChip) {
      // COMPAT(runResultAdd): added 2026-12-24, remove after 2027-06-24. A host without it cannot
      // hold the run, so its output is pasted into the text.
      composer.insertText(
        formatRunReport({
          command: run.record.command,
          output: run.lines,
          exitCode: wasInterrupted(run.record) ? null : run.record.exitCode,
          labels: {
            exitStatus: t("codeRun.report.exitStatus"),
            stopped: t("codeRun.report.stopped"),
            truncated: t("codeRun.report.truncated"),
          },
        }),
      );
      return;
    }
    setAdding(true);
    try {
      await addRunToChat(chat, run);
      // Ready for a word or Enter. On a touch screen it would raise the keyboard over the card.
      if (hasFinePointer()) composer.focus();
    } catch (error) {
      console.error("Unable to add run output to the chat", error);
      toast?.error(t("codeRun.addToMessageFailed"));
    } finally {
      setAdding(false);
    }
  }, [addsChip, chat, composer, run, t, toast]);
  return (
    <Button
      variant="secondary"
      size="sm"
      leftIcon={waiting ? Check : Send}
      loading={adding}
      disabled={waiting}
      onPress={send}
      style={styles.button}
      testID="code-run-send"
    >
      {waiting ? t("codeRun.addedToMessage") : t("codeRun.sendToAgent")}
    </Button>
  );
}

const styles = StyleSheet.create({
  button: {
    flex: 1,
  },
});
