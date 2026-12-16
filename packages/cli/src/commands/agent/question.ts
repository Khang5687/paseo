import type { Command } from "commander";
import { connectToDaemon } from "../../utils/client.js";
import type {
  CommandError,
  CommandOptions,
  OutputSchema,
  SingleResult,
} from "../../output/index.js";

interface QuestionCloseResult {
  agentId: string;
  /** Labels that were open and are closed now. */
  closed: string[];
  /** Labels asked for that were not open. */
  notOpen: string[];
}

const LABEL = /^q?(\d+)$/i;

const closeSchema: OutputSchema<QuestionCloseResult> = {
  idField: (result) => result.closed.join(" "),
  columns: [
    { header: "AGENT ID", field: "agentId" },
    { header: "CLOSED", field: (result) => result.closed.join(" ") || "-" },
    { header: "NOT OPEN", field: (result) => result.notOpen.join(" ") || "-" },
  ],
};

/** `Q12`, `q12` and `12` all name question Q12. */
export function parseQuestionLabels(args: readonly string[]): string[] {
  const labels = args.map((arg) => {
    const match = LABEL.exec(arg.trim());
    if (!match) {
      throw {
        code: "INVALID_LABEL",
        message: `Not a question label: ${arg}`,
        details: "Labels look like Q12",
      } satisfies CommandError;
    }
    return `Q${match[1]}`;
  });
  return [...new Set(labels)];
}

export async function runQuestionCloseCommand(
  agentIdArg: string,
  labelArgs: string[],
  options: CommandOptions,
  _command: Command,
): Promise<SingleResult<QuestionCloseResult>> {
  const labels = parseQuestionLabels(labelArgs);
  const client = await connectToDaemon({ target: options.daemonTarget });
  try {
    // COMPAT(questionClose): fork; older daemons cannot close questions from outside the chat.
    if (client.getLastServerInfoMessage()?.features?.questionClose !== true) {
      throw {
        code: "DAEMON_UPDATE_REQUIRED",
        message: "Update the host to close questions from outside the chat.",
      } satisfies CommandError;
    }
    const result = await client.closeAgentQuestions({ agentId: agentIdArg, labels });
    return {
      type: "single",
      data: {
        agentId: result.agentId,
        closed: result.closed,
        notOpen: labels.filter((label) => !result.closed.includes(label)),
      },
      schema: closeSchema,
    };
  } finally {
    await client.close().catch(() => undefined);
  }
}
