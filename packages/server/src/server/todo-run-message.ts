import { randomUUID } from "node:crypto";
import stripAnsi from "strip-ansi";
import type {
  AgentRunResultAddRequest,
  AgentTodoRunResult,
  AgentTodoRanRequest,
} from "@getpaseo/protocol/messages";
import {
  appendTodoRunResults,
  runCommandLabel,
  splitTodoRunResults,
  todoRunMessage,
  todoRunTail,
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
  return {
    id: request.runId,
    label: request.label.toUpperCase(),
    exitCode: request.exitCode,
    ...cleanOutput(request.output?.lines ?? [], request.output?.log),
    at,
  };
}

/**
 * A finished run the owner sent to the chat. `command` is already clean (`cleanRunCommand`); with
 * the C-number the chat gave it, it reads as that command's run and is not written out again.
 */
export function commandRunResult(
  request: Pick<AgentRunResultAddRequest, "exitCode" | "lines" | "log" | "runId">,
  command: { text: string; cNumber: string | null },
  at: string,
): AgentTodoRunResult {
  return {
    id: request.runId,
    ...(command.cNumber
      ? { label: command.cNumber }
      : { label: runCommandLabel(command.text), command: command.text }),
    ...(request.exitCode === undefined
      ? { exitCode: -1, stopped: true }
      : { exitCode: request.exitCode }),
    ...cleanOutput(request.lines, request.log),
    at,
  };
}

function cleanOutput(
  lines: readonly string[],
  log: { path: string; host: string } | undefined,
): Pick<AgentTodoRunResult, "lines" | "log"> {
  return {
    // A client may send two lines as one; the count in the message must still be true.
    lines: todoRunTail(lines.flatMap((line) => stripAnsi(line).split("\n"))),
    ...(log ? { log: { path: oneLine(log.path), host: oneLine(log.host) } } : {}),
  };
}

/** The owner's message with the run results that waited for it, as the chat and agent see it. */
export function withRunResults(text: string, results: readonly AgentTodoRunResult[]): string {
  return appendTodoRunResults(text, results.map(todoRunMessage));
}

/** Takes a message apart again: the owner's words, and its run results to wait on the chat. */
export function splitRunResults(
  message: string,
  at: string,
): { text: string; results: AgentTodoRunResult[] } {
  const { text, runs } = splitTodoRunResults(message);
  return {
    text,
    results: runs.map(({ exitCode, ...run }) =>
      Object.assign(
        { id: randomUUID(), at },
        run,
        exitCode === null ? { exitCode: -1, stopped: true } : { exitCode },
      ),
    ),
  };
}

/**
 * The same results added to a prompt already built from the owner's text. They go in the block that
 * holds the owner's words: blocks are joined with one line break in the chat's own copy of the
 * message, and `splitTodoRunResults` needs the blank line.
 */
export function promptWithRunResults(
  prompt: AgentPromptInput,
  results: readonly AgentTodoRunResult[],
): AgentPromptInput {
  if (results.length === 0) return prompt;
  if (typeof prompt === "string") return withRunResults(prompt, results);
  // A text block with a mimeType is an attachment or a picture's label, not the owner's words.
  const words = prompt.findIndex((block) => block.type === "text" && !("mimeType" in block));
  if (words === -1) return [...prompt, { type: "text", text: withRunResults("", results) }];
  return prompt.map((block, index) =>
    index === words && block.type === "text"
      ? { ...block, text: withRunResults(block.text, results) }
      : block,
  );
}

function oneLine(text: string): string {
  return text.replace(/[\r\n]+/g, " ").trim();
}
