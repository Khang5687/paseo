import stripAnsi from "strip-ansi";
import type { AgentTodoRunResult, AgentTodoRanRequest } from "@getpaseo/protocol/messages";
import {
  appendTodoRunResults,
  todoRunTail,
  type TodoRunMessage,
} from "@getpaseo/protocol/owner-todo-commands";
import type { AgentPromptInput } from "./agent/agent-sdk-types.js";

/**
 * A finished Run of one of the chat's to-dos: `C19`, its exit code, and the end of the output and
 * the full log's place when the app sent them. The app's lines are cleaned and trimmed here, so a
 * client cannot flood the chat.
 */
export function todoRunResult(
  request: Pick<AgentTodoRanRequest, "label" | "exitCode" | "output" | "runId">,
  at: string,
): AgentTodoRunResult {
  const log = request.output?.log;
  return {
    id: request.runId,
    label: request.label.toUpperCase(),
    exitCode: request.exitCode,
    lines: todoRunTail((request.output?.lines ?? []).map((line) => stripAnsi(line))),
    ...(log ? { log: { path: oneLine(log.path), host: oneLine(log.host) } } : {}),
    at,
  };
}

/** The owner's message with the run results that waited for it, as the chat and agent see it. */
export function withRunResults(text: string, results: readonly AgentTodoRunResult[]): string {
  return appendTodoRunResults(text, results.map(toTodoRunMessage));
}

/** The same results added to a prompt already built from the owner's text. */
export function promptWithRunResults(
  prompt: AgentPromptInput,
  results: readonly AgentTodoRunResult[],
): AgentPromptInput {
  if (results.length === 0) return prompt;
  if (typeof prompt === "string") return withRunResults(prompt, results);
  return [...prompt, { type: "text", text: withRunResults("", results) }];
}

function toTodoRunMessage(result: AgentTodoRunResult): TodoRunMessage {
  return {
    label: result.label,
    exitCode: result.exitCode,
    lines: result.lines,
    ...(result.log ? { log: result.log } : {}),
  };
}

function oneLine(text: string): string {
  return text.replace(/[\r\n]+/g, " ").trim();
}
