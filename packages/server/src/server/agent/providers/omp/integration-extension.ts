import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

import type { AgentBackgroundWorkInput } from "../../background-work/index.js";

export const OMP_BACKGROUND_WORK_STATUS_KEY = "paseo:background-work";

export interface OmpIntegrationExtensionFile {
  path: string;
  cleanup(): Promise<void>;
}

const SAFE_JOB_ID_PATTERN = /^[A-Za-z0-9_.:-]+$/;

const jobSchema = z.object({
  id: z.string(),
  type: z.string(),
  label: z.string(),
  intent: z.string().optional(),
  command: z.string().optional(),
});

const statusSchema = z.object({
  v: z.literal(1),
  jobs: z.array(jobSchema),
});

type OmpBackgroundJob = z.infer<typeof jobSchema>;

export interface OmpStandInStart {
  /** What OMP was started on with `--model`. */
  startModel?: string;
  /** Set when the start model lists stand-ins for this model, which OMP no longer has. */
  standsInFor?: string | null;
}

// Added to every request a stand-in model makes, and never written to the session: so it is
// there after a compaction or a restart, and never reads as the user's words.
const STAND_IN_EXTENSION = `
  let changesAtStart = 0;

  function modelChanges(sessionCtx) {
    const branch = sessionCtx.sessionManager?.getBranch() ?? [];
    return branch.filter((entry) => entry.type === "model_change");
  }

  // The "provider/id" this model is standing in for, or undefined for the chat's own model.
  function standingInFor(sessionCtx) {
    const model = sessionCtx.model;
    if (!model) return undefined;
    const changes = modelChanges(sessionCtx);
    // Started on a stand-in, and nobody has picked a model since.
    if (STANDS_IN_FOR && changes.slice(changesAtStart).every((change) => change.fallback)) {
      return STANDS_IN_FOR;
    }
    const last = changes.at(-1);
    if (!last?.fallback?.from || !last.resolvedModelIsFallback) return undefined;
    const id = model.provider + "/" + model.id;
    // An old record of standing in says nothing about a chat now set to that very model.
    if (last.model !== id || (changes.length === changesAtStart && id === START_MODEL)) {
      return undefined;
    }
    return last.fallback.from.replace(/:(off|minimal|low|medium|high|xhigh|max|auto|persistent)$/, "");
  }

  pi.on("context", (event, sessionCtx) => {
    const id = standingInFor(sessionCtx);
    if (!id) return undefined;
    const slash = id.indexOf("/");
    const name =
      sessionCtx.modelRegistry.find(id.slice(0, slash), id.slice(slash + 1))?.name ?? id;
    const text =
      "Note from Paseo: you are standing in for " + name + ", which can't be used right now. " +
      "Do the normal work. Until " + name + " is back, or the owner says OK in this chat, do not " +
      "stop or restart services, delete anything, send anything out, or use passwords or logins. " +
      "Say what is waiting.";
    return {
      messages: [
        ...event.messages,
        {
          role: "developer",
          content: [{ type: "text", text }],
          attribution: "agent",
          timestamp: Date.now(),
        },
      ],
    };
  });
`;

function renderExtension(systemPrompt: string | undefined, standIn: OmpStandInStart): string {
  return `const STATUS_KEY = ${JSON.stringify(OMP_BACKGROUND_WORK_STATUS_KEY)};
const POLL_INTERVAL_MS = 250;
const START_MODEL = ${JSON.stringify(standIn.startModel ?? null)};
const STANDS_IN_FOR = ${JSON.stringify(standIn.standsInFor ?? null)};

export default function paseoIntegration(pi) {
  let ctx;
  let timer;
  let lastText;

  function stop() {
    clearInterval(timer);
    timer = undefined;
    ctx = undefined;
    lastText = undefined;
  }

  function publish() {
    try {
      const running = ctx.getAsyncJobSnapshot()?.running ?? [];
      const jobs = running.map((job) => ({
        id: job.id,
        type: job.type,
        label: job.label,
        intent: job.intent,
        command: job.command,
      }));
      const text = JSON.stringify({ v: 1, jobs });
      if (text === lastText) return;
      ctx.ui.setStatus(STATUS_KEY, text);
      lastText = text;
    } catch {
      // Background-work display must never break the OMP session.
    }
  }

  function start(sessionCtx) {
    stop();
    if (typeof sessionCtx.getAsyncJobSnapshot !== "function") return;
    ctx = sessionCtx;
    publish();
    timer = setInterval(publish, POLL_INTERVAL_MS);
    timer.unref?.();
  }

  ${
    systemPrompt
      ? `// Let OMP discover its own APPEND_SYSTEM.md before adding Paseo's instructions.
  pi.on("before_agent_start", (event) => {
    const append = ${JSON.stringify(systemPrompt)};
    return {
      systemPrompt: Array.isArray(event.systemPrompt)
        ? [...event.systemPrompt, append]
        : event.systemPrompt + "\\n\\n" + append,
    };
  });`
      : ""
  }
${STAND_IN_EXTENSION}
  pi.on("session_start", (_event, sessionCtx) => {
    changesAtStart = modelChanges(sessionCtx).length;
    start(sessionCtx);
  });
  pi.on("session_switch", (_event, sessionCtx) => start(sessionCtx));
  pi.on("session_shutdown", () => stop());
}
`;
}

export async function createOmpIntegrationExtensionFile(
  systemPrompt?: string,
  standIn: OmpStandInStart = {},
): Promise<OmpIntegrationExtensionFile> {
  const dir = await mkdtemp(join(tmpdir(), "paseo-omp-integration-"));
  const path = join(dir, "paseo-integration.mjs");
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    await writeFile(path, renderExtension(systemPrompt, standIn), { mode: 0o600 });
  } catch (error) {
    await cleanup();
    throw error;
  }
  return { path, cleanup };
}

function parseStatusJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function toBackgroundWork(job: OmpBackgroundJob, canStop: boolean): AgentBackgroundWorkInput {
  const description = job.intent ?? job.label;
  if (job.type === "bash") {
    return {
      id: job.id,
      kind: "shell",
      description,
      command: job.command ?? job.label,
      canStop,
    };
  }
  return {
    id: job.id,
    kind: job.type,
    description,
    ...(job.command === undefined ? {} : { command: job.command }),
    canStop,
  };
}

export function parseOmpBackgroundWorkStatus(
  text: unknown,
  { canStop }: { canStop: boolean },
): AgentBackgroundWorkInput[] | null {
  if (typeof text !== "string") return null;
  const result = statusSchema.safeParse(parseStatusJson(text));
  if (!result.success) return null;
  const supportedJobs = result.data.jobs.filter(
    (job) => job.type !== "task" && SAFE_JOB_ID_PATTERN.test(job.id),
  );
  return supportedJobs.map((job) => toBackgroundWork(job, canStop));
}

export function ompBackgroundJobKillCommand(id: string): string {
  return `/jobs kill ${id}`;
}

const KILL_OUTPUT_PATTERN =
  /^(?:(?:Cancelled|Could not cancel) background job |No running background job with id |Async background jobs are unavailable)/;

/** True for the `command_output` text OMP prints in reply to `ompBackgroundJobKillCommand`. */
export function isOmpBackgroundJobKillOutput(text: string): boolean {
  return KILL_OUTPUT_PATTERN.test(text);
}
