import stripAnsi from "strip-ansi";
import type { AgentTodoRanRequest } from "@getpaseo/protocol/messages";
import { formatTodoRunMessage, todoRunTail } from "@getpaseo/protocol/owner-todo-commands";

/**
 * The chat's message for a finished Run of one of its to-dos: `ran C19, exit 0`, plus the end of
 * the output and the full log's place when the app sent them. The app's lines are cleaned and
 * trimmed here, so a client cannot flood the chat.
 */
export function todoRunMessageText(
  request: Pick<AgentTodoRanRequest, "label" | "exitCode" | "output">,
): string {
  const log = request.output?.log;
  return formatTodoRunMessage({
    label: request.label.toUpperCase(),
    exitCode: request.exitCode,
    lines: todoRunTail((request.output?.lines ?? []).map((line) => stripAnsi(line))),
    ...(log ? { log: { path: oneLine(log.path), host: oneLine(log.host) } } : {}),
  });
}

function oneLine(text: string): string {
  return text.replace(/[\r\n]+/g, " ").trim();
}
