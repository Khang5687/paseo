import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type {
  AgentPermissionAction,
  AgentPermissionDraft,
  AgentPermissionResponse,
} from "@getpaseo/protocol/agent-types";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import type { PendingPermission } from "@/types/shared";
import { recordTap } from "@/usage-store/taps";
import {
  answerPermission,
  type GivenAnswer,
  cancelPermissionAnswer,
  usePermissionAnswerState,
} from "./permission-answers";
import { permissionRequestTitle } from "./permission-title";

export function permissionActionTestId(action: AgentPermissionAction): string {
  if (action.behavior === "deny") return "permission-request-deny";
  if (action.id === "accept" || action.id === "implement") return "permission-request-accept";
  return `permission-request-action-${action.id}`;
}

/** What a pending permission asks, in the words its card shows, and how he answers it. */
export function usePermissionAnswer(serverId: string, permission: PendingPermission) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const { request } = permission;
  const isPlanRequest = request.kind === "plan";
  const title = isPlanRequest
    ? t("agentStream.permission.plan")
    : (permissionRequestTitle(request) ?? t("agentStream.permission.required"));
  const description = request.description ?? "";
  const detail = useMemo(
    () =>
      request.detail ?? {
        type: "unknown" as const,
        input: request.input ?? null,
        output: null,
      },
    [request.detail, request.input],
  );
  const actions = useMemo((): AgentPermissionAction[] => {
    if (request.kind === "question") {
      return [];
    }
    if (Array.isArray(request.actions) && request.actions.length > 0) {
      return request.actions;
    }
    return [
      {
        id: "reject",
        label: t("agentStream.permission.deny"),
        behavior: "deny",
        variant: "danger",
        intent: "dismiss",
      },
      {
        id: "accept",
        label: isPlanRequest
          ? t("agentStream.permission.implement")
          : t("agentStream.permission.accept"),
        behavior: "allow",
        variant: "primary",
      },
    ];
  }, [isPlanRequest, request, t]);

  const planMarkdown = useMemo(() => {
    if (!request) {
      return undefined;
    }
    const planFromMetadata =
      typeof request.metadata?.planText === "string" ? request.metadata.planText : undefined;
    if (planFromMetadata) {
      return planFromMetadata;
    }
    const candidate = request.input?.["plan"];
    if (typeof candidate === "string") {
      return candidate;
    }
    return undefined;
  }, [request]);

  const target = useMemo(
    () => ({ serverId, agentId: permission.agentId, request }),
    [permission.agentId, request, serverId],
  );
  const answer = usePermissionAnswerState(target);
  const send = useCallback(
    (response: AgentPermissionResponse, given: GivenAnswer) => {
      recordTap("permission_answer");
      void answerPermission(target, response, given);
    },
    [target],
  );
  const cancel = useCallback(() => cancelPermissionAnswer(target), [target]);
  const takeAction = useCallback(
    (action: AgentPermissionAction) => {
      const given = { kind: "action" as const, actionId: action.id };
      if (action.behavior === "allow") {
        send({ behavior: "allow", selectedActionId: action.id }, given);
        return;
      }
      send({ behavior: "deny", selectedActionId: action.id, message: "Denied by user" }, given);
    },
    [send],
  );
  // COMPAT(questionBoxDrafts): older hosts cannot keep a box's picks; they stay on this device.
  const saveDraft = useCallback(
    (draft: AgentPermissionDraft) => {
      if (client?.getLastServerInfoMessage()?.features?.questionBoxDrafts !== true) return;
      client
        .setAgentPermissionDraft({
          agentId: permission.agentId,
          permissionId: permission.request.id,
          draft,
        })
        .catch((error) => {
          console.error("[permission] Failed to save question box picks:", error);
        });
    },
    [client, permission.agentId, permission.request.id],
  );

  return {
    isPlanRequest,
    title,
    description,
    detail,
    planMarkdown,
    actions,
    /** The answer he gave, until the host took it. */
    answer,
    /** The button of that answer. */
    pickedActionId: answer?.given.kind === "action" ? answer.given.actionId : null,
    /** An answer is on its way or waits for the host, so the buttons take no other one. */
    isLocked: answer !== null && answer.status !== "failed",
    cancel,
    respond: send,
    takeAction,
    saveDraft,
  };
}
