// Fork-only (Khang5687/paseo); never upstreamed.
// Pure parts of the fork release (scripts/fork-release.mjs, docs/fork-releases.md): tag names,
// the release notes, which build files belong to which commit, and the message the starter sends.
// No git, no gh, no files: those live in the scripts, so these can be tested without them.

export const REPO = "Khang5687/paseo";
// The first release has no earlier fork-* tag to count from, so it lists this many newest PRs.
export const FIRST_RELEASE_PRS = 30;
// An upstream release tag (v0.18.1) is two commits off main: the changelog commit and the
// `chore(release): cut` commit, neither of which main merges. A tag that is not an ancestor but
// has at most this many commits main lacks is therefore part of what main contains.
export const UPSTREAM_TAG_SLACK = 3;

const GROUPS = { feat: "features", fix: "fixes" };
const CONVENTIONAL =
  /^(feat|fix|chore|docs|refactor|perf|test|tests|build|ci|style|revert)(?:\([^)]*\))?!?:\s+(\S.*)$/i;

/**
 * Splits a PR title into its release group and its plain text: `feat(app): Foo` is the feature
 * "Foo". `feat` is a feature, `fix` a bug fix, every other prefix and a title with no prefix go
 * to "other" (the page calls it Behind the scenes). The line is the title; nothing else rewrites it.
 */
export function classifyTitle(title) {
  const match = CONVENTIONAL.exec(title.trim());
  if (!match) return { group: "other", text: capitalize(title.trim()) };
  const group = GROUPS[match[1].toLowerCase()] ?? "other";
  return { group, text: capitalize(match[2].trim()) };
}

// The one change to a title: an all-lowercase first word gets a capital ("say ..." to "Say ...").
// A word with a capital inside ("iOS") stays as written.
function capitalize(text) {
  const first = /^\S+/.exec(text)?.[0] ?? "";
  return /^[a-z][a-z'-]*$/.test(first) ? text[0].toUpperCase() + text.slice(1) : text;
}

/** Fork PR changes (newest first, as parseChanges returns them) into the three note groups. */
export function groupChanges(changes) {
  const groups = { features: [], fixes: [], other: [] };
  for (const change of changes) {
    if (change.pr === null) continue;
    const { group, text } = classifyTitle(change.title);
    groups[group].push({ pr: change.pr, text });
  }
  return groups;
}

const pad = (value, width = 2) => String(value).padStart(width, "0");

/** `fork-2026.12.01.1`: the local date, then 1 for the first release of that day. */
export function nextTag({ date, existing }) {
  const day = `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())}`;
  const prefix = `fork-${day}.`;
  let highest = 0;
  for (const tag of existing) {
    if (!tag.startsWith(prefix)) continue;
    const n = /^\d+$/.test(tag.slice(prefix.length)) ? Number(tag.slice(prefix.length)) : 0;
    highest = Math.max(highest, n);
  }
  return `${prefix}${highest + 1}`;
}

const STABLE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

/**
 * The upstream Paseo version a build contains: the newest stable `v*` tag with at most
 * UPSTREAM_TAG_SLACK commits that main lacks. `candidates` is `[{ tag, ahead }]`, where `ahead`
 * counts commits in the tag and not in the target. Null when none qualifies.
 */
export function pickUpstreamVersion(candidates) {
  const versions = candidates
    .filter(({ tag, ahead }) => STABLE_TAG.test(tag) && ahead <= UPSTREAM_TAG_SLACK)
    .map(({ tag }) => ({ tag, parts: STABLE_TAG.exec(tag).slice(1).map(Number) }))
    .sort((a, b) => b.parts[0] - a.parts[0] || b.parts[1] - a.parts[1] || b.parts[2] - a.parts[2]);
  return versions.length > 0 ? versions[0].tag.slice(1) : null;
}

/** `2026-11-30` from an ISO time. */
export function isoDay(iso) {
  return iso.slice(0, 10);
}

// The files a release carries, by how the Downloads list names them. `match` finds the file by
// name on the release page; `tested` is false where the owner has no device to try it on.
export const ASSETS = [
  {
    key: "phone",
    label: "Phone (Android, arm64)",
    match: /^Paseo-android-arm64\.apk$/,
    note: "Same app as the Update card installs. Android asks you to allow the install.",
  },
  {
    key: "mac",
    label: "Mac (Apple Silicon)",
    match: /^Paseo-mac-arm64\.tgz$/,
    note: "Ad-hoc signed, not notarized. Unpack, move Paseo.app to Applications, then run `xattr -dr com.apple.quarantine /Applications/Paseo.app`.",
  },
  {
    key: "linux-appimage",
    label: "Linux x64 AppImage",
    match: /^Paseo-(?:x64|x86_64)\.AppImage$/,
    note: "**Not tested.** Built on a Linux server with no desktop session, so it was never started.",
  },
  {
    key: "linux-deb",
    label: "Linux x64 deb",
    match: /^Paseo-.*-amd64\.deb$/,
    note: "**Not tested.** Built on a Linux server with no desktop session, so it was never started.",
  },
  {
    key: "windows",
    label: "Windows x64 installer",
    match: /^Paseo-Setup-.*-x64\.exe$/,
    note: "**Not tested.** Built on a GitHub Windows runner; nobody has run it on a Windows PC.",
  },
];

/** The notes of the release page. */
export function buildNotes({ sha, builtAt, upstream, changes, capped }) {
  const groups = groupChanges(changes);
  const link = (pr) => `[#${pr}](https://github.com/${REPO}/pull/${pr})`;
  const section = (title, items) =>
    items.length === 0
      ? []
      : ["", `## ${title}`, "", ...items.map((item) => `- ${item.text} (${link(item.pr)})`)];
  const lines = [
    `Fork build of \`main\` at \`${sha.slice(0, 9)}\`, built ${isoDay(builtAt)}.`,
    upstream
      ? `Includes upstream Paseo ${upstream}.`
      : "Upstream Paseo version: not found (no stable release tag close to this commit).",
    ...section("Features", groups.features),
    ...section("Bug fixes", groups.fixes),
    ...section("Behind the scenes", groups.other),
  ];
  const listed = groups.features.length + groups.fixes.length + groups.other.length;
  if (listed === 0) lines.push("", "No fork PRs were merged since the last release.");
  if (capped) {
    lines.push(
      "",
      `First fork release: the ${capped} newest changes are listed, not the whole history.`,
    );
  }
  lines.push(
    "",
    "## Downloads",
    "",
    ...ASSETS.map((asset) => `- **${asset.label}**: ${asset.note}`),
  );
  return `${lines.join("\n")}\n`;
}

/**
 * The newest feed record at or after `index` (the feed is newest first, so a higher index is an
 * older build) that published `app`, or null. A record publishes an app only when files the app
 * ships changed, so an older record's file is the right one for a newer commit when
 * `unchanged(olderSha)` says nothing the app ships changed between the two.
 */
export function pickAppRecord({ builds, index, app, unchanged }) {
  for (let i = index; i < builds.length; i += 1) {
    const build = builds[i];
    if (!build[app]) continue;
    return unchanged(build.sha) ? { build, exact: i === index } : null;
  }
  return null;
}

/**
 * The message the starter sends the agent that asked for the release. `result` is what
 * fork-release.mjs wrote, or null when it crashed before writing it.
 */
export function releaseMessage({ result, exitCode, notifyId, logDir }) {
  if (exitCode === 0 && result?.url) {
    return [
      `Fork release ${result.tag} is published: ${result.url}`,
      "",
      `Target: build ${result.buildId}, main at ${result.sha.slice(0, 9)}.`,
      `Assets: ${result.assets.join(", ")}.`,
      result.windowsRun ? `Windows run: ${result.windowsRun}` : "",
      `Logs: ${logDir}`,
      "Report this link to the owner. Nothing else is left to do.",
    ]
      .filter((line) => line !== "")
      .join("\n");
  }
  const draft = result?.draftTag
    ? [
        `A draft release ${result.draftTag} was left on GitHub (nothing is public).`,
        `Cut it with: gh release delete ${result.draftTag} --repo ${REPO} --yes`,
        'or fix the cause and finish it by hand (docs/fork-releases.md, "When a run fails").',
      ]
    : ["Nothing was created on GitHub."];
  return [
    `Fork release failed (exit ${exitCode}).`,
    result?.error ? `Reason: ${result.error}` : "No reason was written; read stderr.log.",
    ...draft,
    `Logs: ${logDir}`,
    `Rerun: npm run fork:release -- --notify ${notifyId}`,
    "Tell the owner what failed and the fix you will make; do not rerun blindly.",
  ].join("\n");
}
