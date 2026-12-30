export interface PendingMessageSubmission {
  clientMessageId: string;
}

export type MessageSubmissionRecord = PendingMessageSubmission & {
  providerAcknowledged: boolean;
  rpcSettled: boolean;
  /** When the host last took a message, on its clock, as known when this send began. */
  hostPromptedAt: number | null;
  /** It waits on this device for its host, so it started nothing there yet. */
  waitsForHost?: boolean;
};

const EMPTY_MESSAGE_SUBMISSIONS: readonly MessageSubmissionRecord[] = [];

export function getActiveMessageSubmissions(
  submissions: readonly MessageSubmissionRecord[] | null | undefined,
): readonly PendingMessageSubmission[] {
  return (submissions ?? EMPTY_MESSAGE_SUBMISSIONS).filter(
    (submission) => !submission.providerAcknowledged,
  );
}

export function hasActiveMessageSubmission(
  submissions: readonly MessageSubmissionRecord[] | null | undefined,
): boolean {
  return (submissions ?? EMPTY_MESSAGE_SUBMISSIONS).some(
    (submission) => !submission.providerAcknowledged,
  );
}

/** Sends that left this device and that the host's messages do not show yet. */
export function hasSubmissionOnItsWay(
  submissions: readonly MessageSubmissionRecord[] | null | undefined,
): boolean {
  return (submissions ?? EMPTY_MESSAGE_SUBMISSIONS).some(
    (submission) => !submission.providerAcknowledged && !submission.waitsForHost,
  );
}

/**
 * Sends that may still start a turn. A host whose last message is newer than the one known when
 * the send began has taken it, so from then on the agent's own status speaks for that send. On a
 * slow link that status arrives long before the canonical row that acknowledges the send.
 */
export function hasSubmissionAwaitingHost(
  submissions: readonly MessageSubmissionRecord[] | null | undefined,
  hostPromptedAt: number | null,
): boolean {
  return (submissions ?? EMPTY_MESSAGE_SUBMISSIONS).some(
    (submission) =>
      !submission.providerAcknowledged &&
      !submission.waitsForHost &&
      (hostPromptedAt === null ||
        (submission.hostPromptedAt !== null && hostPromptedAt <= submission.hostPromptedAt)),
  );
}

/** Sends the host accepted whose canonical row this client has not seen yet. */
export function getHostConfirmedClientMessageIds(
  submissions: readonly MessageSubmissionRecord[] | null | undefined,
): string[] {
  return (submissions ?? [])
    .filter((submission) => submission.rpcSettled && !submission.providerAcknowledged)
    .map((submission) => submission.clientMessageId);
}

export function getSendingClientMessageIds(
  submissions: readonly MessageSubmissionRecord[] | null | undefined,
): string[] {
  return (submissions ?? [])
    .filter((submission) => !submission.providerAcknowledged)
    .map((submission) => submission.clientMessageId);
}

export type MessageSubmissionRejectionOutcome = "rejected" | "accepted" | "unknown";

export interface MessageSubmissionRejectionResult {
  submissions: MessageSubmissionRecord[];
  outcome: MessageSubmissionRejectionOutcome;
}

export function beginMessageSubmission(
  submissions: readonly MessageSubmissionRecord[],
  input: PendingMessageSubmission & { waitsForHost?: boolean },
  hostPromptedAt: number | null = null,
): MessageSubmissionRecord[] {
  if (submissions.some((submission) => submission.clientMessageId === input.clientMessageId)) {
    throw new Error(`Message submission already exists: ${input.clientMessageId}`);
  }
  return [
    ...submissions,
    { ...input, providerAcknowledged: false, rpcSettled: false, hostPromptedAt },
  ];
}

export function acceptMessageSubmission(
  submissions: readonly MessageSubmissionRecord[],
  clientMessageId: string,
): MessageSubmissionRecord[] {
  const index = submissions.findIndex(
    (submission) => submission.clientMessageId === clientMessageId,
  );
  if (index < 0) return submissions as MessageSubmissionRecord[];
  const submission = submissions[index];
  if (submission.providerAcknowledged) {
    return submissions.filter((_, submissionIndex) => submissionIndex !== index);
  }
  if (submission.rpcSettled) return submissions as MessageSubmissionRecord[];
  return submissions.map((item, submissionIndex) =>
    submissionIndex === index ? { ...item, rpcSettled: true } : item,
  );
}

export function setMessageSubmissionWaiting(
  submissions: readonly MessageSubmissionRecord[],
  clientMessageId: string,
  waitsForHost: boolean,
): MessageSubmissionRecord[] {
  const changes = (item: MessageSubmissionRecord) =>
    item.clientMessageId === clientMessageId && (item.waitsForHost ?? false) !== waitsForHost;
  if (!submissions.some(changes)) return submissions as MessageSubmissionRecord[];
  return submissions.map((item) => (changes(item) ? { ...item, waitsForHost } : item));
}

export function observeMessageSubmissionCanonical(
  submissions: readonly MessageSubmissionRecord[],
  clientMessageIds: readonly string[],
): MessageSubmissionRecord[] {
  if (clientMessageIds.length === 0) return submissions as MessageSubmissionRecord[];
  const observed = new Set(clientMessageIds);
  let changed = false;
  const next = submissions.flatMap((submission): MessageSubmissionRecord[] => {
    if (submission.providerAcknowledged || !observed.has(submission.clientMessageId)) {
      return [submission];
    }
    changed = true;
    return submission.rpcSettled ? [] : [{ ...submission, providerAcknowledged: true }];
  });
  return changed ? next : (submissions as MessageSubmissionRecord[]);
}

export function rejectMessageSubmission(
  submissions: readonly MessageSubmissionRecord[],
  clientMessageId: string,
): MessageSubmissionRejectionResult {
  const submission = submissions.find((item) => item.clientMessageId === clientMessageId);
  if (!submission) {
    return { outcome: "unknown", submissions: submissions as MessageSubmissionRecord[] };
  }
  return {
    outcome: submission.providerAcknowledged ? "accepted" : "rejected",
    submissions: submissions.filter((item) => item.clientMessageId !== clientMessageId),
  };
}
