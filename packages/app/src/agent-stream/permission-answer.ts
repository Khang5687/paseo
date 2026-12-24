import { useCallback, useEffect, useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type {
  AgentPermissionAction,
  AgentPermissionDraft,
  AgentPermissionResponse,
} from "@getpaseo/protocol/agent-types";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { PendingPermission } from "@/types/shared";
import { recordTap } from "@/usage-store/taps";
import { permissionRequestTitle } from "./permission-title";

export function permissionActionTestId(action: AgentPermissionAction): string {
  if (action.behavior === "deny") return "permission-request-deny";
  if (action.id === "accept" || action.id === "implement") return "permission-request-accept";
  return `permission-request-action-${action.id}`;
}

/** What a pending permission asks, in the words its card shows, and how he answers it. */
export function usePermissionAnswer(permission: PendingPermission, client: DaemonClient | null) {
  const { t } = useTranslation();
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

  const permissionMutation = useMutation({
    mutationFn: async (input: {
      agentId: string;
      requestId: string;
      response: AgentPermissionResponse;
    }) => {
      if (!client) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      return client.respondToPermissionAndWait(
        input.agentId,
        input.requestId,
        input.response,
        15000,
      );
    },
  });
  const {
    reset: resetPermissionMutation,
    mutateAsync: respondToPermission,
    isPending: isResponding,
  } = permissionMutation;

  const [respondingActionId, setRespondingActionId] = useState<string | null>(null);

  useEffect(() => {
    resetPermissionMutation();
    setRespondingActionId(null);
  }, [permission.request.id, resetPermissionMutation]);
  const respond = useCallback(
    (response: AgentPermissionResponse) => {
      recordTap("permission_answer");
      respondToPermission({
        agentId: permission.agentId,
        requestId: permission.request.id,
        response,
      }).catch((error) => {
        console.error("[permission] Failed to respond to permission:", error);
      });
    },
    [permission.agentId, permission.request.id, respondToPermission],
  );
  const takeAction = useCallback(
    (action: AgentPermissionAction) => {
      setRespondingActionId(action.id);
      if (action.behavior === "allow") {
        respond({
          behavior: "allow",
          selectedActionId: action.id,
        });
        return;
      }
      respond({
        behavior: "deny",
        selectedActionId: action.id,
        message: "Denied by user",
      });
    },
    [respond],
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

  const failed =
    permissionMutation.isError &&
    permissionMutation.variables?.agentId === permission.agentId &&
    permissionMutation.variables?.requestId === permission.request.id;
  return {
    isPlanRequest,
    title,
    description,
    detail,
    planMarkdown,
    actions,
    respondingActionId,
    isResponding,
    /** The last answer did not reach the host. */
    failed,
    respond,
    takeAction,
    saveDraft,
  };
}
