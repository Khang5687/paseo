import { isAbsolute, resolve } from "node:path";
import { Command } from "commander";
import type {
  CommandError,
  CommandOptions,
  OutputSchema,
  SingleResult,
} from "../../output/index.js";
import { withOutput } from "../../output/index.js";
import { connectToDaemon } from "../../utils/client.js";
import { addJsonAndDaemonHostOptions } from "../../utils/command-options.js";

// Fork-only: a long script shows on its agent's chat as a job row. See docs/script-jobs.md.

interface JobStartOptions extends CommandOptions {
  name?: string;
  agent?: string;
  log?: string;
  pid?: string;
}

interface JobEndOptions extends CommandOptions {
  status?: string;
  summary?: string;
}

interface JobRow {
  jobId: string;
  status: string;
  estimate: string;
}

const jobSchema: OutputSchema<JobRow> = {
  idField: "jobId",
  columns: [
    { header: "JOB ID", field: "jobId" },
    { header: "STATUS", field: "status" },
    { header: "ESTIMATE", field: "estimate" },
  ],
};

async function connectJobClient(options: CommandOptions) {
  const client = await connectToDaemon({ target: options.daemonTarget });
  // COMPAT(scriptJobs): fork-only gate; upstream daemons have no script jobs.
  if (client.getLastServerInfoMessage()?.features?.scriptJobs !== true) {
    await client.close().catch(() => undefined);
    throw {
      code: "DAEMON_UPDATE_REQUIRED",
      message: "Update the host to a fork build with script jobs.",
    } satisfies CommandError;
  }
  return client;
}

async function runStartJob(
  options: JobStartOptions,
  _command: Command,
): Promise<SingleResult<JobRow>> {
  const agentId = options.agent?.trim() || process.env.PASEO_AGENT_ID?.trim();
  if (!agentId) {
    throw {
      code: "INVALID_OPTIONS",
      message: "--agent is required outside a Paseo agent",
    } satisfies CommandError;
  }
  // The job fails when this process is gone without `job end`: by default the shell or script
  // that ran `paseo job start`.
  const pid = options.pid ? Number.parseInt(options.pid, 10) : process.ppid;
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw {
      code: "INVALID_OPTIONS",
      message: "--pid must be a positive integer",
    } satisfies CommandError;
  }
  if (!options.name || !options.log) {
    throw {
      code: "INVALID_OPTIONS",
      message: "--name and --log are required",
    } satisfies CommandError;
  }
  const logPath = isAbsolute(options.log) ? options.log : resolve(options.log);
  const client = await connectJobClient(options);
  try {
    const started = await client.startScriptJob({ agentId, name: options.name, logPath, pid });
    return {
      type: "single",
      data: {
        jobId: started.jobId,
        status: "running",
        estimate:
          started.estimateMs === null ? "-" : `${Math.round(started.estimateMs / 60_000)} min`,
      },
      schema: jobSchema,
    };
  } finally {
    await client.close().catch(() => undefined);
  }
}

async function runEndJob(
  jobId: string,
  options: JobEndOptions,
  _command: Command,
): Promise<SingleResult<JobRow>> {
  if (options.status !== "ok" && options.status !== "failed") {
    // A CommandError prints its message once; a plain Error also prints its stack.
    throw {
      code: "INVALID_OPTIONS",
      message: "--status must be ok or failed",
    } satisfies CommandError;
  }
  const client = await connectJobClient(options);
  try {
    const accepted = await client.endScriptJob({
      jobId,
      status: options.status,
      ...(options.summary ? { summary: options.summary } : {}),
    });
    if (!accepted) {
      throw {
        code: "JOB_NOT_RUNNING",
        message: `Job ${jobId} is not running on this host`,
      } satisfies CommandError;
    }
    return {
      type: "single",
      data: { jobId, status: options.status, estimate: "-" },
      schema: jobSchema,
    };
  } finally {
    await client.close().catch(() => undefined);
  }
}

export function createJobCommand(): Command {
  const job = new Command("job").description("Show a long script as a job on an agent's chat");
  addJsonAndDaemonHostOptions(
    job
      .command("start")
      .description("Register a running script; prints its job id")
      .requiredOption("--name <name>", 'Job name, the same every run ("Fork build")')
      .requiredOption("--log <path>", "The script's log file")
      .option("--agent <id>", "Agent whose chat shows the job (default: $PASEO_AGENT_ID)")
      .option("--pid <pid>", "Process that must stay alive while the job runs (default: parent)"),
  ).action(withOutput(runStartJob));
  addJsonAndDaemonHostOptions(
    job
      .command("end")
      .description("Report how a job ended")
      .argument("<id>", "Job ID from job start")
      .requiredOption("--status <status>", "ok or failed")
      .option("--summary <text>", "One line on how it went"),
  ).action(withOutput(runEndJob));
  return job;
}
