import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ProjectIconSource } from "@getpaseo/protocol/messages";
import type { CommandError, CommandOptions, SingleResult } from "../../output/index.js";
import { buildDaemonConnectionCommandError, connectToDaemon } from "../../utils/client.js";

interface ProjectIconResult {
  projectId: string;
  icon: "custom" | "automatic";
}

const projectIconSchema = {
  idField: "projectId" as const,
  columns: [
    { header: "PROJECT ID", field: "projectId" as const, width: 20 },
    { header: "ICON", field: "icon" as const, width: 10 },
  ],
};

const USAGE = "Usage: paseo project icon <picture> | --automatic [--cwd <dir> | --project <id>]";

export interface ProjectIconCommandOptions extends CommandOptions {
  automatic?: boolean;
  cwd?: string;
  project?: string;
}

/** A directory the daemon knows, and the project it belongs to. */
export interface ProjectDirectory {
  directory: string;
  projectId: string;
}

function isSameOrInside(directory: string, target: string): boolean {
  const relative = path.relative(directory, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * The project a directory belongs to: the deepest project root or workspace directory that
 * holds it, so a worktree resolves to its own project and not to an enclosing one.
 */
export function resolveProjectForDirectory(
  target: string,
  directories: readonly ProjectDirectory[],
): string | null {
  let best: ProjectDirectory | null = null;
  for (const candidate of directories) {
    if (!isSameOrInside(candidate.directory, target)) continue;
    if (!best || candidate.directory.length > best.directory.length) best = candidate;
  }
  return best?.projectId ?? null;
}

export type IconRequest = { kind: "automatic" } | { kind: "upload"; filePath: string };

export function resolveIconRequest(input: {
  picture?: string;
  automatic?: boolean;
  cwd: string;
}): IconRequest {
  if (input.automatic) {
    if (input.picture !== undefined) {
      throw {
        code: "INVALID_OPTIONS",
        message: "--automatic cannot be combined with a picture",
        details: USAGE,
      } satisfies CommandError;
    }
    return { kind: "automatic" };
  }
  const picture = input.picture?.trim() ?? "";
  if (picture.length === 0) {
    throw {
      code: "MISSING_PICTURE",
      message: "Pass a picture file, or --automatic to go back to the automatic icon",
      details: USAGE,
    } satisfies CommandError;
  }
  return { kind: "upload", filePath: path.resolve(input.cwd, picture) };
}

async function readIconSource(request: IconRequest): Promise<ProjectIconSource> {
  if (request.kind === "automatic") return { type: "automatic" };
  try {
    return { type: "upload", data: (await readFile(request.filePath)).toString("base64") };
  } catch (error) {
    throw {
      code: "PICTURE_UNREADABLE",
      message: `Cannot read ${request.filePath}: ${error instanceof Error ? error.message : String(error)}`,
    } satisfies CommandError;
  }
}

async function listProjectDirectories(client: DaemonClient): Promise<ProjectDirectory[]> {
  const { projects } = await client.listProjects();
  const directories: ProjectDirectory[] = projects.map((project) => ({
    directory: project.projectRootPath,
    projectId: project.projectId,
  }));
  let cursor: string | undefined;
  do {
    const payload = await client.fetchWorkspaces({
      sort: [{ key: "project_id", direction: "asc" }],
      page: { limit: 200, cursor },
    });
    for (const workspace of payload.entries) {
      if (workspace.projectId && workspace.workspaceDirectory) {
        directories.push({
          directory: workspace.workspaceDirectory,
          projectId: workspace.projectId,
        });
      }
    }
    cursor = payload.pageInfo.nextCursor ?? undefined;
  } while (cursor);
  return directories;
}

async function resolveProjectId(
  client: DaemonClient,
  options: ProjectIconCommandOptions,
): Promise<string> {
  if (options.project) return options.project;
  const remote = options.daemonTarget.kind === "endpoint";
  if (remote && options.cwd === undefined) {
    throw {
      code: "MISSING_PROJECT",
      message: "Pass --cwd <dir> or --project <id> when targeting a daemon explicitly",
      details: USAGE,
    } satisfies CommandError;
  }
  // A daemon elsewhere owns its own paths, so they are sent as given.
  const directory = remote ? (options.cwd ?? "") : path.resolve(options.cwd ?? process.cwd());
  const projectId = resolveProjectForDirectory(directory, await listProjectDirectories(client));
  if (projectId) return projectId;
  throw {
    code: "PROJECT_NOT_FOUND",
    message: `No Paseo project found for ${directory}`,
    details: "Open the directory in Paseo first, or pass --project <id> (see paseo project ls).",
  } satisfies CommandError;
}

export async function runIconCommand(
  picture: string | undefined,
  options: ProjectIconCommandOptions,
  _command: Command,
): Promise<SingleResult<ProjectIconResult>> {
  const request = resolveIconRequest({
    picture,
    automatic: options.automatic,
    cwd: process.cwd(),
  });
  const source = await readIconSource(request);
  const client = await connectToDaemon({ target: options.daemonTarget }).catch((error: unknown) => {
    throw buildDaemonConnectionCommandError({ target: options.daemonTarget, error });
  });

  try {
    const projectId = await resolveProjectId(client, options);
    await client.setProjectIcon(projectId, source);
    return {
      type: "single",
      data: { projectId, icon: source.type === "automatic" ? "automatic" : "custom" },
      schema: projectIconSchema,
    };
  } catch (error) {
    if (error && typeof error === "object" && "code" in error) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw { code: "PROJECT_ICON_FAILED", message } satisfies CommandError;
  } finally {
    await client.close().catch(() => undefined);
  }
}
