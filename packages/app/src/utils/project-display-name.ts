export function projectDisplayNameFromProjectId(projectId: string): string {
  const githubRemotePrefix = "remote:github.com/";
  if (projectId.startsWith(githubRemotePrefix)) {
    return projectId.slice(githubRemotePrefix.length) || projectId;
  }

  const segments = projectId.split(/[\\/]/).filter(Boolean);
  return segments[segments.length - 1] || projectId;
}

export function projectIconPlaceholderLabelFromDisplayName(displayName: string): string {
  const trimmedDisplayName = displayName.trim();
  if (!trimmedDisplayName) {
    return "";
  }

  const segments = trimmedDisplayName.split("/").filter(Boolean);
  return segments[segments.length - 1] || trimmedDisplayName;
}

export interface ProjectNameHintInput {
  key: string;
  name: string;
  /** The project's folder; the hint comes from the parts of it that differ. */
  path: string;
  /** Names the project when two share both name and folder, as on two hosts. */
  hostLabel?: string | null;
}

function folderHint(segments: string[], length: number, name: string): string {
  const tail = segments.slice(-length);
  // The last folder is usually the name itself; the hint is what sits above it.
  if (tail.length > 1 && tail[tail.length - 1]?.toLowerCase() === name.trim().toLowerCase()) {
    tail.pop();
  }
  return tail.join("/");
}

function uniqueFolderHint(
  project: ProjectNameHintInput,
  group: readonly ProjectNameHintInput[],
  segmentsByKey: ReadonlyMap<string, string[]>,
): string | null {
  const segments = segmentsByKey.get(project.key) ?? [];
  for (let length = 1; length <= segments.length; length += 1) {
    const tail = segments.slice(-length).join("/");
    const shared = group.some(
      (other) =>
        other.key !== project.key &&
        (segmentsByKey.get(other.key) ?? []).slice(-length).join("/") === tail,
    );
    if (!shared) return folderHint(segments, length, project.name);
  }
  return null;
}

/**
 * A short hint for each project whose name another project also has: the fewest trailing folder
 * names that no other project of that name shares ("a" for `/src/a/repo1` beside
 * `/src/b/repo1`), or the host when the folders match too. Projects with a name of their own get
 * no entry, so labels change only on a clash.
 */
export function buildProjectNameHints(
  projects: readonly ProjectNameHintInput[],
): Map<string, string> {
  const byName = new Map<string, ProjectNameHintInput[]>();
  for (const project of projects) {
    const nameKey = project.name.trim().toLowerCase();
    const group = byName.get(nameKey);
    if (group) group.push(project);
    else byName.set(nameKey, [project]);
  }
  const hints = new Map<string, string>();
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    const segmentsByKey = new Map(
      group.map((project) => [project.key, project.path.split(/[\\/]/).filter(Boolean)]),
    );
    for (const project of group) {
      // A folder that is the tail of another's ("/a/repo1" beside "/x/a/repo1") has no part of its
      // own; its whole path, or its host, still tells it apart.
      const hint =
        uniqueFolderHint(project, group, segmentsByKey) ||
        project.hostLabel?.trim() ||
        folderHint(
          segmentsByKey.get(project.key) ?? [],
          segmentsByKey.get(project.key)?.length ?? 0,
          project.name,
        );
      if (hint) hints.set(project.key, hint);
    }
  }
  return hints;
}

/** The name as shown where it could clash: "repo1 · a" with a hint, the bare name without. */
export function formatProjectNameWithHint(name: string, hint: string | null | undefined): string {
  return hint ? `${name} · ${hint}` : name;
}
