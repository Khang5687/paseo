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

/** How many trailing folder names no other project of the group shares, or null when there are none. */
function countUniqueFolders(index: number, foldersOfGroup: readonly string[][]): number | null {
  const folders = foldersOfGroup[index] ?? [];
  for (let length = 1; length <= folders.length; length += 1) {
    const tail = folders.slice(-length).join("/");
    const shared = foldersOfGroup.some(
      (others, at) => at !== index && others.slice(-length).join("/") === tail,
    );
    if (!shared) return length;
  }
  return null;
}

/** The ways to tell the project at `index` apart from the others of its name, best first. */
function* listHints(
  index: number,
  group: readonly ProjectNameHintInput[],
  foldersOfGroup: readonly string[][],
): Generator<string | undefined> {
  const name = group[index]?.name ?? "";
  const folders = foldersOfGroup[index] ?? [];
  const uniqueFolders = countUniqueFolders(index, foldersOfGroup);
  if (uniqueFolders !== null) {
    yield folderHint(folders, uniqueFolders, name);
    yield folders.slice(-uniqueFolders).join("/");
  }
  // A folder that is the tail of another's ("/a/repo1" beside "/x/a/repo1") has no part of its
  // own; its host tells it apart when it is the only one there, and else its whole path.
  const hosts = group.map(({ hostLabel }) => hostLabel?.trim());
  const host = hosts[index];
  if (hosts.indexOf(host) === hosts.lastIndexOf(host)) yield host;
  yield folderHint(folders, folders.length, name);
  yield [folders.join("/"), host].filter(Boolean).join(" · ");
}

/** A fixed order, so a hint means the same folder on every screen, however the screen sorts. */
function compareByPlace(a: ProjectNameHintInput, b: ProjectNameHintInput): number {
  const [placeA, placeB] = [a, b].map(({ path, hostLabel, key }) =>
    [path, hostLabel ?? "", key].join("\u0000"),
  ) as [string, string];
  if (placeA === placeB) return 0;
  return placeA < placeB ? -1 : 1;
}

/**
 * A short hint for each project whose name another project also has: the fewest trailing folder
 * names that no other project of that name shares ("a" for `/src/a/repo1` beside
 * `/src/b/repo1`), or the host when the folders match too. Two projects never get the same hint,
 * and the order of `projects` changes nothing.
 * Projects with a name of their own get no entry, so labels change only on a clash.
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
    group.sort(compareByPlace);
    const foldersOfGroup = group.map(({ path }) => path.split(/[\\/]/).filter(Boolean));
    const taken = new Set<string>();
    group.forEach((project, index) => {
      for (const hint of listHints(index, group, foldersOfGroup)) {
        if (!hint || taken.has(hint)) continue;
        taken.add(hint);
        hints.set(project.key, hint);
        break;
      }
    });
  }
  return hints;
}

/** The name as shown where it could clash: "repo1 · a" with a hint, the bare name without. */
export function formatProjectNameWithHint(name: string, hint: string | null | undefined): string {
  return hint ? `${name} · ${hint}` : name;
}
