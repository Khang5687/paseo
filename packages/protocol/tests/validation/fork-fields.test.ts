import type { z } from "zod";
import { describe, expect, it } from "vitest";
import {
  parseServerInfoStatusPayload,
  ServerInfoStatusPayloadSchema,
  SessionEventSubscriptionSchema,
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
  WSInboundMessageSchema,
  WSOutboundMessageSchema,
  type WSInboundMessage,
  type WSOutboundMessage,
} from "../../src/messages.js";
import {
  safeParseSkippingUnknownVariants,
  type WireReadResult,
} from "../../src/validation/unknown-variants.js";
import { validateWSOutboundMessage } from "../../src/validation/ws-outbound.js";

// Wire readers drop keys a schema does not declare: the client's generated zod-aot validator for
// daemon messages, and the daemon's Zod parse of client messages. Sync 11 (2026-12-18) lost
// `subscriptionId` from notes.fired and files.sent that way, and nothing failed until the e2e ran.
//
// Each message is built from its own schema with every optional field filled and read back through
// the real reader. The generated validator must return what Zod returns for every daemon message,
// so the compiler drops nothing Zod keeps. The table names the fields the fork added to schemas it
// shares with upstream: when an upstream change rebuilds one of them without the fork field, the
// field is missing from the built message, or from what the reader returns, and its row fails.

type SchemaDef = z.core.$ZodTypeDef & Record<string, unknown>;
type CheckDef = Record<string, unknown> & { check: string };

function defOf(schema: unknown): SchemaDef {
  return (schema as z.core.$ZodType)._zod.def as SchemaDef;
}

function checksOf(def: SchemaDef): CheckDef[] {
  const checks = (def.checks as Array<{ _zod: { def: CheckDef } }> | undefined) ?? [];
  return checks.map((check) => check._zod.def);
}

const OMIT = Symbol("omit");
const MAX_DEPTH = 14;

// A path segment `key=value` picks the union branch whose `key` is the literal `value`; `|2`
// picks the third branch of a union without a tag.
function branchSelector(segment: string | undefined): [string, string] | null {
  if (!segment?.includes("=")) return null;
  const [key, value] = segment.split("=");
  return [key, value];
}

function isBranchSegment(segment: string): boolean {
  return segment.startsWith("|") || segment.includes("=");
}

function unwrap(schema: unknown): SchemaDef {
  let def = defOf(schema);
  for (;;) {
    if ("innerType" in def) def = defOf(def.innerType);
    else if (def.type === "lazy") def = defOf((def.getter as () => unknown)());
    else if (def.type === "pipe") def = defOf(def.in);
    else return def;
  }
}

function hasKey(schema: unknown, key: string): boolean {
  const def = unwrap(schema);
  switch (def.type) {
    case "object":
      return key in (def.shape as Record<string, unknown>);
    case "union":
      return (def.options as unknown[]).some((option) => hasKey(option, key));
    case "array":
      return hasKey(def.element, key);
    case "intersection":
      return hasKey(def.left, key) || hasKey(def.right, key);
    default:
      return false;
  }
}

function hasTag(schema: unknown, key: string, value: string): boolean {
  const def = unwrap(schema);
  if (def.type !== "object") return false;
  const tag = (def.shape as Record<string, unknown>)[key];
  if (!tag) return false;
  const tagDef = unwrap(tag);
  return tagDef.type === "literal" && (tagDef.values as unknown[]).map(String).includes(value);
}

function sampleString(def: SchemaDef): string {
  const format = def.format as string | undefined;
  const byFormat: Record<string, string> = {
    uuid: "4f1c2b4e-8f3a-4a52-9d55-3e1b2c4d5e6f",
    guid: "4f1c2b4e-8f3a-4a52-9d55-3e1b2c4d5e6f",
    datetime: "2026-12-19T00:00:00.000Z",
    date: "2026-12-19",
    time: "00:00:00",
    email: "owner@example.com",
    url: "https://example.com/a",
  };
  if (format && format !== "regex" && byFormat[format]) return byFormat[format];
  let value = "sample";
  for (const check of checksOf(def)) {
    if (
      check.check === "string_format" &&
      check.format !== "regex" &&
      byFormat[check.format as string]
    )
      value = byFormat[check.format as string];
    if (check.check === "min_length" && value.length < (check.minimum as number))
      value = value.padEnd(check.minimum as number, "x");
    if (check.check === "max_length" && value.length > (check.maximum as number))
      value = value.slice(0, check.maximum as number);
    if (check.check === "length_equals") value = "x".repeat(check.length as number);
  }
  const patterns = [def.pattern, ...checksOf(def).map((check) => check.pattern)].filter(
    (pattern): pattern is RegExp => pattern instanceof RegExp,
  );
  for (const pattern of patterns) {
    if (pattern.test(value)) continue;
    const candidate = [
      "a",
      "1-2",
      "a/b",
      "#ffffff",
      "https://example.com/a",
      "0123456789abcdef0123456789abcdef01234567",
      "4f1c2b4e-8f3a-4a52-9d55-3e1b2c4d5e6f",
    ].find((c) => pattern.test(c));
    if (!candidate) throw new Error(`No sample string for pattern ${pattern}`);
    value = candidate;
  }
  return value;
}

function sampleNumber(def: SchemaDef): number {
  let value = 2;
  for (const check of checksOf(def)) {
    if (check.check === "greater_than") {
      const min = Number(check.value);
      if (value < min || (value === min && !check.inclusive)) value = Math.floor(min) + 1;
    }
    if (check.check === "less_than") {
      const max = Number(check.value);
      if (value > max || (value === max && !check.inclusive)) value = Math.ceil(max) - 1;
    }
  }
  return value;
}

const LEAF_SAMPLES: Record<string, (def: SchemaDef) => unknown> = {
  string: sampleString,
  number: sampleNumber,
  literal: (def) => (def.values as unknown[])[0],
  enum: (def) => Object.values(def.entries as Record<string, unknown>)[0],
  date: () => "2026-12-19T00:00:00.000Z",
  boolean: () => true,
  null: () => null,
  undefined: () => OMIT,
  void: () => OMIT,
  any: () => ({ any: "value" }),
  unknown: () => ({ any: "value" }),
};

function sampleUnion(def: SchemaDef, path: readonly string[], depth: number): unknown {
  const options = def.options as unknown[];
  const segment = path[0];
  const selector = branchSelector(segment);
  let option: unknown;
  if (segment?.startsWith("|")) option = options[Number(segment.slice(1))];
  else if (selector) option = options.find((candidate) => hasTag(candidate, ...selector));
  else {
    option = (segment && options.find((candidate) => hasKey(candidate, segment))) || options[0];
    return sample(option, path, depth);
  }
  if (!option) throw new Error(`No union branch ${segment}`);
  return sample(option, path.slice(1), depth);
}

function sampleRecord(def: SchemaDef, path: readonly string[], depth: number): unknown {
  const keyDef = unwrap(def.keyType);
  // A record keyed by an enum needs every key.
  let keys: string[];
  if (keyDef.type === "enum") keys = Object.values(keyDef.entries as Record<string, string>);
  else if (depth > MAX_DEPTH) return {};
  else if (keyDef.type === "literal") keys = keyDef.values as string[];
  else keys = [String(sample(def.keyType))];
  return Object.fromEntries(keys.map((key) => [key, sample(def.valueType, path, depth + 1)]));
}

function sampleObject(def: SchemaDef, path: readonly string[], depth: number): unknown {
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(def.shape as Record<string, unknown>)) {
    const value = sample(child, path[0] === key ? path.slice(1) : [], depth + 1);
    if (value !== OMIT) out[key] = value;
  }
  return out;
}

/**
 * A value `schema` accepts with every optional field present, following `path` through union
 * branches so the field it names is in the value.
 */
function sample(schema: unknown, path: readonly string[] = [], depth = 0): unknown {
  const def = defOf(schema);
  const leaf = LEAF_SAMPLES[def.type];
  if (leaf) return leaf(def);
  // Optional, nullable, default and the other one-child wrappers. Deep in a recursive schema,
  // stop at the first optional or nullable field.
  if ("innerType" in def) {
    if (depth > MAX_DEPTH && def.type === "optional") return OMIT;
    if (depth > MAX_DEPTH && def.type === "nullable") return null;
    return sample(def.innerType, path, depth);
  }
  switch (def.type) {
    case "lazy":
      return sample((def.getter as () => unknown)(), path, depth + 1);
    case "pipe":
      // `z.preprocess()` puts its transform first; the schema after it describes the wire.
      return sample(defOf(def.in).type === "transform" ? def.out : def.in, path, depth);
    case "array":
      return depth > MAX_DEPTH ? [] : [sample(def.element, path, depth + 1)];
    case "tuple":
      return (def.items as unknown[]).map((item) => sample(item, [], depth + 1));
    case "record":
      return sampleRecord(def, path, depth);
    case "object":
      return sampleObject(def, path, depth);
    case "union":
      return sampleUnion(def, path, depth);
    case "intersection":
      return {
        ...(sample(def.left, path, depth) as object),
        ...(sample(def.right, path, depth) as object),
      };
    default:
      throw new Error(`No sample for schema type ${def.type}`);
  }
}

// Reads `path` from a message, through lists, records and branch selectors.
function readPath(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const segment of path) {
    if (isBranchSegment(segment)) continue;
    while (Array.isArray(current)) current = current[0];
    if (!current || typeof current !== "object") return undefined;
    current = segment === "*" ? Object.values(current)[0] : Reflect.get(current, segment);
  }
  return current;
}

// `serverInfo` is the server_info status payload: a passthrough on the wire, then read by
// `parseServerInfoStatusPayload`, which keeps only what it declares.
type Direction = "outbound" | "inbound" | "serverInfo";

function messageSchemas(
  options: ReadonlyArray<{ shape: { type: { value: string } } }>,
): Map<string, unknown> {
  return new Map(options.map((option) => [option.shape.type.value, option]));
}

const outboundSchemas = messageSchemas(SessionOutboundMessageSchema.options);
const schemas: Record<Direction, Map<string, unknown>> = {
  outbound: outboundSchemas,
  inbound: messageSchemas(SessionInboundMessageSchema.options),
  serverInfo: new Map([["status", ServerInfoStatusPayloadSchema]]),
};

function buildMessage(direction: Direction, type: string, path: readonly string[] = []) {
  const schema = schemas[direction].get(type);
  if (!schema) throw new Error(`No ${direction} message ${type}`);
  return sample(schema, path);
}

function messageOf(result: WireReadResult<WSOutboundMessage | WSInboundMessage>): unknown {
  if (!result.success) throw result.error;
  expect(result.skipped).toEqual([]);
  if (!("message" in result.data)) throw new Error(`Not a session frame: ${result.data.type}`);
  return result.data.message;
}

function readMessage(direction: Direction, message: unknown): unknown {
  switch (direction) {
    case "outbound":
      return readOutbound(message);
    case "inbound":
      return messageOf(
        safeParseSkippingUnknownVariants(WSInboundMessageSchema, { type: "session", message }),
      );
    case "serverInfo": {
      const status = readOutbound({ type: "status", payload: message });
      if (!status || typeof status !== "object" || !("payload" in status))
        throw new Error("status message lost its payload");
      return parseServerInfoStatusPayload(status.payload);
    }
  }
}

/** Reads a daemon message with the client's generated validator; it must agree with Zod. */
function readOutbound(message: unknown): unknown {
  const frame = { type: "session", message };
  const generated = messageOf(validateWSOutboundMessage(frame));
  expect(generated).toEqual(
    messageOf(safeParseSkippingUnknownVariants(WSOutboundMessageSchema, frame)),
  );
  return generated;
}

// Fields the fork added to messages upstream also has, found by diffing every message schema
// against upstream/main's. One message per shared schema: agent_update stands for every message
// that carries an agent snapshot. Paths start at the message (`serverInfo`: at the payload); `*`
// is a record value.
const FORK_FIELDS: Array<{ direction: Direction; type: string; paths: string[] }> = [
  {
    direction: "serverInfo",
    type: "status",
    paths: [
      "homeDirectory",
      "features.notes",
      "features.sideTopics",
      "features.fileCopies",
      "features.sendToDevice",
      "features.forkUpdates",
      "features.sidebarProjectOrder",
      "features.sidebarWorkspaceOrder",
      "features.chatTerminals",
      "features.terminalSecretInput",
      "features.voiceSendMode",
      "features.voiceNavigate",
      "features.voiceSideHelper",
      "features.voiceMicFlow",
      "features.voiceNavigateHosts",
      "features.voiceAttachMedia",
      "features.voiceSpeechSpeed",
      "features.voiceElevenLabs",
      "features.voiceElevenLabsStt",
      "features.dictationSttFollowsVoice",
      "features.voiceSendBeep",
      "features.voiceLiveText",
      "features.voiceAlerts",
      "features.voiceWaitingOver",
      "features.voiceThinkingSound",
      "features.voiceSmartEnd",
      "features.voiceStopListening",
      "features.voiceWakeWord",
      "features.voiceTraceAudio",
      "features.voiceCleanup",
      "features.voiceCaptureInfo",
      "features.voiceWakeWordError",
      "features.projectSnooze",
      "features.messageSearch",
      "features.messageSearchCopies",
      "features.directorySuggestionsIncludeIgnored",
      "features.fileRangeReads",
      "features.fsDirectorySubscriptions",
      "features.agentUnarchive",
      "features.agentCloseSearch",
      "features.agentFork",
      "features.agentAsk",
      "features.agentAskThreads",
      "features.agentAskReplyPaging",
      "features.providerFeatureDefaults",
      "features.globalFeatureDefaults",
      "features.agentDraftSync",
      "features.questionAnswers",
      "features.questionBoxDrafts",
      "features.questionWithdraw",
      "features.ownerTodos",
      "features.runResultAdd",
      "features.saveBeforeArchive",
      "features.scriptJobs",
      "features.runTells",
      "features.spend",
      "features.hiddenChats",
      "features.ownerRelay",
      "features.usageStore",
      "features.usageTaps",
      "features.readyAtPushLog",
      "features.questionHold",
      "features.questionAnswered",
      "features.questionClose",
      "features.inlineAttachmentRefs",
      "features.agentQueueControls",
      "features.providerDisabledModels",
    ],
  },
  {
    direction: "outbound",
    type: "agent_update",
    paths: [
      "payload.kind=upsert.agent.backgroundWork.nextRunAt",
      "payload.kind=upsert.agent.backgroundWork.waitingOn",
      "payload.kind=upsert.agent.backgroundWork.scriptJobs",
      "payload.kind=upsert.agent.pendingPermissions.draftAnswers",
      "payload.kind=upsert.agent.awaitingAnswer",
      "payload.kind=upsert.agent.openQuestions",
      "payload.kind=upsert.agent.ownerTodos",
      "payload.kind=upsert.agent.runResults.command",
      "payload.kind=upsert.agent.runResults.stopped",
      "payload.kind=upsert.agent.runTells.told",
      "payload.kind=upsert.agent.todoProgress",
      "payload.kind=upsert.agent.pausedAt",
      "payload.kind=upsert.agent.pausedBy",
      "payload.kind=upsert.agent.hiddenFromAgents",
      "payload.kind=upsert.agent.ownerDrafts",
    ],
  },
  {
    direction: "outbound",
    type: "workspace_update",
    paths: [
      "payload.kind=upsert.workspace.projectSnoozedUntil",
      "payload.kind=upsert.workspace.archiveSave",
      "payload.kind=upsert.workspace.runningSubagentCount",
      "payload.kind=remove.emptyProject.projectSnoozedUntil",
    ],
  },
  {
    direction: "outbound",
    type: "project.update",
    paths: ["payload.kind=upsert.project.projectSnoozedUntil"],
  },
  {
    direction: "outbound",
    type: "agent_stream",
    paths: [
      "payload.event.type=timeline.item.type=user_message.attachmentFiles",
      "payload.event.type=permission_requested.request.draftAnswers",
      "payload.event.type=timeline.item.|3.status=completed.agentMessage.ownerRelay.agentId",
    ],
  },
  {
    direction: "outbound",
    type: "agent.background_work.update",
    paths: [
      "payload.items.url",
      "payload.items.nextRunAt",
      "payload.items.idle",
      "payload.items.outputTail",
      "payload.items.waitedOn",
      "payload.items.job",
    ],
  },
  {
    direction: "outbound",
    type: "agent_attention_required",
    paths: ["payload.notification.categoryId"],
  },
  {
    direction: "outbound",
    type: "get_daemon_config_response",
    paths: [
      "payload.config.providers.*.disabledModels",
      "payload.config.providers.*.featureDefaults",
      "payload.config.providers.*.mcpServers",
      "payload.config.featureDefaults",
      "payload.config.spendWarning",
      "payload.config.draftHistoryRetentionDays",
      "payload.config.messageSearchBackfill",
      "payload.config.features.dictation.stt.|2.language",
      "payload.config.features.dictation.stt.|2.keyterms",
      "payload.config.features.dictation.stt.|2.hasApiKey",
      "payload.config.features.dictation.stt.|3",
      "payload.config.features.dictation.sttFollowsVoiceMode",
      "payload.config.features.voiceMode.stt.|2.language",
      "payload.config.features.voiceMode.stt.|2.keyterms",
      "payload.config.features.voiceMode.stt.|2.hasApiKey",
      "payload.config.features.voiceMode.stt.|3",
      "payload.config.features.voiceMode.tts.|2.voice",
      "payload.config.features.voiceMode.tts.|2.hasApiKey",
      "payload.config.features.voiceMode.tts.|2.route",
      "payload.config.features.voiceMode.tts.|3",
      "payload.config.features.voiceMode.sendMode",
      "payload.config.features.voiceMode.listenMode",
      "payload.config.features.voiceMode.replyWindowSeconds",
      "payload.config.features.voiceMode.speechSpeed",
      "payload.config.features.voiceMode.sendBeep",
      "payload.config.features.voiceMode.noTextWarning",
      "payload.config.features.voiceMode.thinkingSound",
      "payload.config.features.voiceMode.smartEnd",
      "payload.config.features.voiceMode.sideHelperModel",
      "payload.config.features.voiceMode.wakeWord",
      "payload.config.features.voiceMode.wakeWordThreshold",
      "payload.config.features.voiceMode.traceAudio",
      "payload.config.features.voiceMode.cleanup",
    ],
  },
  {
    direction: "outbound",
    type: "agent.unarchive.response",
    paths: [
      "payload.accepted",
      "payload.wasArchived",
      "payload.workspaceId",
      "payload.workspaceRestored",
      "payload.warning",
    ],
  },
  {
    direction: "outbound",
    type: "agent_permission_request",
    paths: ["payload.request.draftAnswers"],
  },
  {
    direction: "outbound",
    type: "providers_snapshot_update",
    paths: ["payload.entries.disabledModels", "payload.compactSnapshot.entries.disabledModels"],
  },
  {
    direction: "outbound",
    type: "usage.list_reports.update",
    paths: [
      "payload.report.action",
      "payload.report.report.status=available.quotaIdentity",
      "payload.report.report.status=available.subscription",
      "payload.report.lastSuccessful.report.quotaIdentity",
      "payload.report.lastSuccessful.report.subscription",
    ],
  },
  {
    direction: "outbound",
    type: "list_commands_response",
    paths: [
      "payload.commands.aliases",
      "payload.commands.subcommands",
      "payload.commands.sourcePath",
    ],
  },
  {
    direction: "outbound",
    type: "terminals_changed",
    paths: ["payload.terminals.ownerAgentId", "payload.terminals.secretInput"],
  },
  { direction: "outbound", type: "capture_terminal_response", paths: ["payload.secretInput"] },
  {
    direction: "inbound",
    type: "set_voice_mode",
    paths: [
      "navigation",
      "navigationHosts",
      "stopListening",
      "arrival",
      "attachMedia",
      "micFlow",
      "liveText",
      "alerts",
      "waitingOver",
    ],
  },
  {
    direction: "inbound",
    type: "send_agent_message_request",
    paths: ["attachmentRefs", "ownerRelay"],
  },
  {
    direction: "inbound",
    type: "set_daemon_config_request",
    paths: [
      "config.providers.*.disabledModels",
      "config.providers.*.featureDefaults",
      "config.providers.*.mcpServers",
      "config.featureDefaults",
      "config.spendWarning",
      "config.draftHistoryRetentionDays",
      "config.messageSearchBackfill",
      "config.features.voiceMode.tts.|2.model",
      "config.features.voiceMode.tts.|2.voice",
      "config.features.voiceMode.tts.|4",
      "config.features.voiceMode.sendMode",
      "config.features.voiceMode.listenMode",
      "config.features.voiceMode.replyWindowSeconds",
      "config.features.voiceMode.speechSpeed",
      "config.features.voiceMode.sendBeep",
      "config.features.voiceMode.noTextWarning",
      "config.features.voiceMode.thinkingSound",
      "config.features.voiceMode.smartEnd",
      "config.features.voiceMode.sideHelperModel",
      "config.features.voiceMode.wakeWord",
      "config.features.voiceMode.wakeWordThreshold",
      "config.features.voiceMode.traceAudio",
      "config.features.voiceMode.cleanup",
    ],
  },
  { direction: "inbound", type: "dictation_stream_start", paths: ["agentId"] },
  {
    direction: "inbound",
    type: "create_agent_request",
    paths: ["attachmentRefs", "hiddenFromAgents"],
  },
  { direction: "inbound", type: "directory_suggestions_request", paths: ["includeIgnored"] },
  { direction: "inbound", type: "file_explorer_request", paths: ["range", "smallCopy"] },
  { direction: "inbound", type: "create_terminal_request", paths: ["ownerAgentId"] },
];

// Owned subscriptions add `subscriptionId` to every message they deliver
// (packages/server/src/server/session/owned-subscriptions/index.ts `withSubscriptionId`), and the
// client routes the message by it. Events reach a client through its `events` subscription; the
// rest are the fork's own subscription families. `status.*` events travel as `status` messages.
const OWNED_SUBSCRIPTION_MESSAGES = [
  ...new Set(
    SessionEventSubscriptionSchema.options.map((event) =>
      outboundSchemas.has(event) ? event : event.replace(/^status\..*/, "status"),
    ),
  ),
  "notes.changed",
  "side_topics.changed",
  "sidebar.project_order.update",
  "sidebar.workspace_order.update",
  "agent.draft.update",
];

describe("fork fields survive the wire readers", () => {
  it.each(OWNED_SUBSCRIPTION_MESSAGES)("%s keeps payload.subscriptionId", (type) => {
    const segments = ["payload", "subscriptionId"];
    // `status` payloads declare only `status` and pass every other key through.
    const message =
      type === "status"
        ? { type, payload: { status: "server_info", subscriptionId: "subscription-1" } }
        : buildMessage("outbound", type, segments);
    const sent = readPath(message, segments);
    expect(sent, `${type} does not declare payload.subscriptionId`).toBeDefined();
    expect(readPath(readOutbound(message), segments)).toEqual(sent);
  });

  it.each(
    FORK_FIELDS.flatMap(({ direction, type, paths }) =>
      paths.map((path) => ({ direction, type, path })),
    ),
  )("$direction $type keeps $path", ({ direction, type, path }) => {
    const segments = path.split(".");
    const message = buildMessage(direction, type, segments);
    const sent = readPath(message, segments);
    expect(sent, `${type} no longer declares ${path}`).toBeDefined();
    expect(readPath(readMessage(direction, message), segments), `${type} loses ${path}`).toEqual(
      sent,
    );
  });

  it.each([...outboundSchemas.keys()])("generated validator agrees with Zod on %s", (type) => {
    readOutbound(buildMessage("outbound", type));
  });
});
