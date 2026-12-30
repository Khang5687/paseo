import type { TFunction } from "i18next";
import {
  buildConnectionFailureCopy,
  type ConnectionFailureLabels,
} from "@/components/connection-failure-copy";
import { connectionLinkTarget } from "@/components/pair-link-credentials";
import type { DirectConnectionLabels } from "./direct-connection";

export function connectionLabels(t: TFunction): DirectConnectionLabels & ConnectionFailureLabels {
  return {
    hostRequired: t("pairing.direct.errors.hostRequired"),
    hostHasSpaces: t("settingsHelp.connect.hostHasSpaces"),
    invalidPort: t("pairing.direct.errors.invalidPort"),
    emptyInvite: t("pairing.direct.errors.emptyInvite"),
    invalidConnection: t("pairing.direct.errors.invalidConnection"),
    failedToConnect: (endpoint) => t("pairing.direct.errors.failedToConnect", { endpoint }),
    noAdditionalDetails: (detail) => t("pairing.direct.errors.noAdditionalDetails", { detail }),
    timedOut: t("pairing.direct.errors.timedOut"),
    refused: t("pairing.direct.errors.refused"),
    hostNotFound: t("pairing.direct.errors.hostNotFound"),
    hostUnreachable: t("pairing.direct.errors.hostUnreachable"),
    tlsError: t("pairing.direct.errors.tlsError"),
    unableToConnect: t("pairing.direct.errors.unableToConnect"),
  };
}

/**
 * What to tell him when a connection did not work. The transport's own words ("Transport closed
 * (code 1006)") say nothing to him, so they only go to the log.
 */
export function describeConnectionProblem(
  attempt: { endpoint: string } | { link: string },
  error: unknown,
  t: TFunction,
): string {
  if ("link" in attempt && connectionLinkTarget(attempt.link) === null) {
    return t("settingsHelp.connect.brokenLink");
  }
  const { title, detail, raw } = buildConnectionFailureCopy({
    endpoint: "endpoint" in attempt ? attempt.endpoint : t("pairing.unknownHost"),
    error,
    labels: connectionLabels(t),
  });
  console.warn("[AddHost] Connection failed", raw);
  return [title, detail].filter(Boolean).join("\n");
}
