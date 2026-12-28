import { pluginOverviewUrl } from "@getpaseo/protocol/plugin-overview";
import { classifyAssistantFileLink } from "@/assistant-file-links";
import { isShellFenceLanguage } from "@/code-run/command";
import {
  ASSISTANT_EXTENSIONLESS_FILE_NAMES,
  ASSISTANT_FILE_EXTENSIONS,
} from "@/assistant-file-links/extensions";
import {
  BARE_WEB_ADDRESS,
  DOMAIN_LIKE_SEGMENT,
  URL_TAIL,
} from "@/assistant-file-links/web-address";
import { combineMarkdownPatterns, type MarkdownMatcherPattern } from "@/markdown-matchers/pattern";
import { LRUCache } from "@/utils/lru-cache";
import {
  CELL_LINE_BREAK,
  CHARACTER_REFERENCE,
  normalizeMarkdownHtml,
  type ParseMarkdown,
} from "./html";
import { adaptMarkdownMath, isOffsetInRanges } from "./math";
import { gfmTable } from "micromark-extension-gfm-table";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import type { AssistantFileLinkSource } from "@/assistant-file-links";
import {
  classifyForResolution,
  type AssistantFileLinkContext,
  type AssistantFileLinkResolution,
} from "@/assistant-file-links/resolver";
import { decodeString } from "micromark-util-decode-string";
import { fromMarkdown } from "mdast-util-from-markdown";
import type { Link, Nodes, Paragraph, PhrasingContent, Root } from "mdast";

// CJK, fullwidth and typographic punctuation (、。，：（）【】「」“”…) ends bare URLs and prose
// paths; CJK letters do not.
const PUNCTUATION_BOUNDARY_RANGES: readonly (readonly [number, number])[] = [
  [0x2018, 0x2019],
  [0x201c, 0x201d],
  [0x2026, 0x2026],
  [0x3000, 0x3003],
  [0x3008, 0x3011],
  [0x3014, 0x301f],
  [0xff01, 0xff0f],
  [0xff1a, 0xff20],
  [0xff3b, 0xff40],
  [0xff5b, 0xff65],
];

function formatCharacterRanges(ranges: readonly (readonly [number, number])[]): string {
  const escape = (codePoint: number) =>
    `\\u${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
  return ranges
    .map(([start, end]) => (start === end ? escape(start) : `${escape(start)}-${escape(end)}`))
    .join("");
}

/** The parts of `from`..`to` that no excluded range covers. */
function subtractCharacterRanges(
  from: number,
  to: number,
  excluded: readonly (readonly [number, number])[],
): [number, number][] {
  const kept: [number, number][] = [];
  let next = from;
  for (const [start, end] of excluded) {
    if (start > next) kept.push([next, start - 1]);
    next = end + 1;
  }
  if (next <= to) kept.push([next, to]);
  return kept;
}

// Non-ASCII characters a path can contain: everything from U+0080 except boundary punctuation and
// general punctuation (— ‖ ‥), which ends a prose path too.
const PATH_NON_ASCII = formatCharacterRanges(
  subtractCharacterRanges(0x80, 0xffff, [
    [0x2000, 0x206f],
    ...PUNCTUATION_BOUNDARY_RANGES.filter(([start]) => start > 0x206f),
  ]),
);

// Keep this regex in the syntax shared by JavaScript, ICU and java.util.regex.
// The Unicode flag makes Metro expand it to escapes rejected by native engines.
const PATH_CHARACTER = String.raw`[a-zA-Z0-9${PATH_NON_ASCII}_@.%+-]`;
const PATH_LETTER = String.raw`[a-zA-Z]`;
const PATH_SEGMENT = String.raw`${PATH_CHARACTER}*[a-zA-Z0-9${PATH_NON_ASCII}_@%+-]`;
const LINE_SUFFIX = String.raw`(?::\d+(?::\d+)?(?:-\d+(?::\d+)?)?)?`;
const FILE_EXTENSIONS = [...ASSISTANT_FILE_EXTENSIONS]
  .map((extension) => extension.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`))
  .join("|");
const PATH_PREFIX = String.raw`(?:[A-Za-z]:[\\/]|\.{0,2}\/|~\/)`;
const HAS_PATH_LETTER = String.raw`(?=${PATH_CHARACTER}*(?:[\\/]${PATH_CHARACTER}*)*${PATH_LETTER})`;
const SEPARATED_PATH = String.raw`${PATH_SEGMENT}(?:[\\/]${PATH_SEGMENT})+`;
const FILE_NAME = String.raw`${PATH_SEGMENT}\.(?:${FILE_EXTENSIONS})`;
const NAMED_FILE = String.raw`(?:${[...ASSISTANT_EXTENSIONLESS_FILE_NAMES].join("|")})`;
// Bare words like README read as prose; only `*file` names, licenses and CODEOWNERS link alone.
const BARE_NAMED_FILE = String.raw`(?:${[...ASSISTANT_EXTENSIONLESS_FILE_NAMES]
  .filter((name) => /^[A-Z]\w*file$|^LICEN|^CODEOWNERS$/.test(name))
  .join("|")})`;
const DOTFILE = String.raw`\.(?:env|[a-z][a-z0-9_-]*(?:rc|ignore|config|attributes|profile))(?:\.[a-z0-9_-]+)*`;
// Under a directory any lowercase extension marks a file: `records/q3/contract.pdf`.
const DIRECTORY_FILE_NAME = String.raw`(?:${PATH_SEGMENT}\.(?:[a-z][a-z0-9]{0,9}|${FILE_EXTENSIONS})|${NAMED_FILE})`;
// Bare prose paths need a known extension, a line suffix, or at least two separators.
// A host-like first segment (`github.com/a/b`, `v1.2/build/out`) is never a workspace path.
const PROSE_PATH = String.raw`(?:${PATH_PREFIX}${HAS_PATH_LETTER}${SEPARATED_PATH}|(?:~|\.{1,2})\/${HAS_PATH_LETTER}${PATH_SEGMENT}|${HAS_PATH_LETTER}(?!${DOMAIN_LIKE_SEGMENT}[\\/])(?:${PATH_SEGMENT}(?:[\\/]${PATH_SEGMENT})*[\\/]${DIRECTORY_FILE_NAME}|${PATH_SEGMENT}(?:[\\/]${PATH_SEGMENT}){2,}|${SEPARATED_PATH}(?=:\d)))`;

// A colon ends a path only before a line number or a space: `src/app.ts:12`, `src/app.ts: …`.
const PATH_END = String.raw`(?![a-zA-Z0-9${PATH_NON_ASCII}_@%+/\\-]|:(?!\s|$)|\.${PATH_CHARACTER})`;
// Korean particles attach without whitespace. Prefer a known filename before a
// complete particle, even where the broader absolute-path rule could consume it.
// Particles stack (에는, 에서도, 와의) and a copula can follow (입니다, 이다).
const KOREAN_PARTICLE =
  "(?:에서|에게|한테|으로|부터|까지|처럼|보다|이나|은|는|이|가|을|를|에|로|와|과|의|도|만)";
// Escape the literal endings inside String.raw so minifiers never emit raw UTF-8
// bytes that defeat V8's zero-copy external one-byte bundle mmap.
const KOREAN_ENDING = String.raw`(?:${KOREAN_PARTICLE}{1,3}(?:\uC785\uB2C8\uB2E4|\uC774\uB2E4)?|\uC785\uB2C8\uB2E4|\uC774\uB2E4)`;
const FILE_BEFORE_PARTICLE = String.raw`${PATH_PREFIX}?(?:${PATH_SEGMENT}[\\/])*${FILE_NAME}${LINE_SUFFIX}(?=${KOREAN_ENDING}${PATH_END})`;

function createTextPattern(path: string, forgeReferencePattern?: string): RegExp {
  // Forge references come before paths so `group/project#12` is not read as a path.
  const forgeReference = forgeReferencePattern ? `|${forgeReferencePattern}` : "";
  // The native adapter mistakes a literal + in lookbehind for a quantifier; use its hex escape.
  return new RegExp(
    String.raw`(?:${BARE_URL}${forgeReference}|(?<![a-zA-Z0-9${PATH_NON_ASCII}_@.%\x2b~:/\\-])(?:${BARE_WEB_ADDRESS}|${FILE_BEFORE_PARTICLE}|(?:${path}|${FILE_NAME}|${BARE_NAMED_FILE}|${DOTFILE})${LINE_SUFFIX}${PATH_END}))`,
    "g",
  );
}

// Matches bare URLs that MD4C does not autolink, like single-label or bracketed hosts.
const BARE_URL = String.raw`https?://${URL_TAIL}`;

const TEXT_PATTERN = createTextPattern(PROSE_PATH);
// One entry per distinct workspace forge remote; reuse keeps the engine's regex identity stable.
const textPatternsByForgeReference = new Map<string, RegExp>();
function textPattern(forgeReferencePattern?: string): RegExp {
  if (!forgeReferencePattern) return TEXT_PATTERN;
  let pattern = textPatternsByForgeReference.get(forgeReferencePattern);
  if (!pattern) {
    pattern = createTextPattern(PROSE_PATH, forgeReferencePattern);
    textPatternsByForgeReference.set(forgeReferencePattern, pattern);
  }
  return pattern;
}

// External/https-only Markdown links only what its author wrote as an https URL,
// plus optional forge shorthand when the caller enables it.
const HTTPS_BARE_URL = BARE_URL.replace("https?", "https");
const HTTPS_TEXT_PATTERN = new RegExp(HTTPS_BARE_URL, "g");
const HTTPS_INLINE_CODE_PATTERN = /^https:\/\/[^\s<>]+$/;
const httpsTextPatternsByForgeReference = new Map<string, RegExp>();

function httpsTextPattern(forgeReferencePattern?: string): RegExp {
  if (!forgeReferencePattern) return HTTPS_TEXT_PATTERN;
  let pattern = httpsTextPatternsByForgeReference.get(forgeReferencePattern);
  if (!pattern) {
    pattern = new RegExp(String.raw`(?:${HTTPS_BARE_URL}|${forgeReferencePattern})`, "g");
    httpsTextPatternsByForgeReference.set(forgeReferencePattern, pattern);
  }
  return pattern;
}

export type MarkdownDestinations = "host" | "https";

// Keyed by the combined source; reuse keeps the engine's regex identity stable.
const textPatternsWithMatchers = new LRUCache<string, RegExp>(32);
/** Paseo's own pattern is tried first, so matchers only get the prose it leaves. */
function withMatcherPatterns(
  own: RegExp,
  matcherPatterns: readonly MarkdownMatcherPattern[] = [],
): RegExp {
  if (matcherPatterns.length === 0) return own;
  const source = combineMarkdownPatterns(own.source, matcherPatterns);
  let pattern = textPatternsWithMatchers.get(source);
  if (!pattern) {
    pattern = new RegExp(source, "g");
    textPatternsWithMatchers.set(source, pattern);
  }
  return pattern;
}

/**
 * Whether `builtInLinkPattern` covers all of a text. Built out here so a cached result does not
 * keep the parsed tree alive.
 */
function createBuiltInLinkCheck(builtInLinkPattern: string) {
  // Compiled on the first question: few texts get one, and Hermes compiles a pattern as soon as it
  // is made, on every step of a text that is still being written.
  let pattern: RegExp | undefined;
  return (text: string): boolean => (pattern ??= new RegExp(builtInLinkPattern)).test(text);
}

// Keyed by its source, so the steps of a text share one pattern until it names another path.
const inlineCodePatterns = new LRUCache<string, RegExp>(32);
function inlineCodePattern(inlineCodePaths: ReadonlySet<string>): RegExp {
  // The engine accepts regexes on both platforms. Classify complete code spans
  // first, then pass literal matches rather than maintaining a second path grammar.
  const alternatives = [...inlineCodePaths].map((path) =>
    path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  const source = String.raw`^(?:https?://[^\s<>]+${alternatives.length ? `|${alternatives.join("|")}` : ""})$`;
  let pattern = inlineCodePatterns.get(source);
  if (!pattern) {
    pattern = new RegExp(source);
    inlineCodePatterns.set(source, pattern);
  }
  return pattern;
}

function collectInlineCodePaths(
  source: string,
  workspaceRoot?: string,
  commandNames?: ReadonlySet<string>,
): Set<string> {
  const paths = new Set<string>();
  const previousEnds = new Map<number, number>();
  // Collect candidates between consecutive runs of equal length. The engine owns
  // Markdown context (escapes, fences, authored links); extra candidates are harmless
  // because recognition only applies to complete Code nodes. This avoids an AST
  // parse on every streaming reveal, including updates inside long code fences.
  for (const match of source.matchAll(/`+/g)) {
    const length = match[0].length;
    const previousEnd = previousEnds.get(length);
    previousEnds.set(length, match.index + length);
    if (previousEnd === undefined) continue;
    let value = source.slice(previousEnd, match.index).replace(/\r\n?|\n/g, " ");
    // CommonMark code spans replace line endings and strip one surrounding space.
    if (value.startsWith(" ") && value.endsWith(" ") && /[^ ]/.test(value)) {
      value = value.slice(1, -1);
    }
    const classification = classifyAssistantFileLink(value, { workspaceRoot });
    if (
      (classification && classification.kind !== "external") ||
      (value.startsWith("/") && commandNames?.has(value.slice(1)))
    )
      paths.add(value);
  }
  return paths;
}

type LinkSourceType = "markdown" | "text" | "inline-code";

export function markdownLinkSource(
  url: string,
  sourceType?: LinkSourceType,
): AssistantFileLinkSource {
  if (sourceType === "inline-code") return { href: url, text: url, sourceType };
  if (sourceType === "text") return { href: url, text: url, markup: "linkify" };
  return { href: url, text: url };
}

const FENCED_CODE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|(?![\s\S]))/gm;
const MARKDOWN_LINK_URL = /\]\(\s*<?([^\s<>()]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;

/** A file a message names: a path, or a bare name the host has to find first. */
export type FileMention =
  | { kind: "path"; path: string }
  | Extract<AssistantFileLinkResolution, { kind: "needsLookup" }>;

/**
 * The files a message links, as tapping them would open them: prose paths, inline-code paths
 * and Markdown links, not code blocks.
 */
export function collectFileMentions(
  source: string,
  context: AssistantFileLinkContext,
): FileMention[] {
  const prose = source.replace(FENCED_CODE, "");
  const candidates = [
    ...[...prose.matchAll(TEXT_PATTERN)].map((match) => markdownLinkSource(match[0], "text")),
    ...[...collectInlineCodePaths(prose, context.workspaceRoot)].map((path) =>
      markdownLinkSource(path, "inline-code"),
    ),
    ...[...prose.matchAll(MARKDOWN_LINK_URL)].map((match) => markdownLinkSource(match[1])),
  ];
  const mentions = new Map<string, FileMention>();
  for (const candidate of candidates) {
    const resolution = classifyForResolution(candidate, context);
    if (resolution.kind === "needsLookup") {
      mentions.set(`?${resolution.token}`, resolution);
    } else if (resolution.value.kind === "file") {
      const path = resolution.value.target.path;
      mentions.set(path, { kind: "path", path });
    }
  }
  return [...mentions.values()];
}

/**
 * Link recognition classifies matches as `text` or `inline-code`. The renderer
 * classifies parser autolinks such as `www.example.com` as `markdown`.
 */
export function isRecognizedLink(link: { sourceType?: LinkSourceType }): boolean {
  return link.sourceType === "text" || link.sourceType === "inline-code";
}

// Generated by scripts/generate-markdown-image-placeholder.mjs; reserves the image box.
export const PENDING_MARKDOWN_IMAGE =
  "data:image/png;base64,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";

export interface MarkdownImage {
  readonly source: string;
  readonly alt: string;
  readonly title: string | null;
  readonly start: number;
  readonly end: number;
}

function workspaceHoverTitle(link: Link, markup: string, workspaceRoot?: string): string | null {
  if (link.title !== null || !workspaceRoot || !link.url.startsWith(`${workspaceRoot}/`))
    return null;
  // mdast represents both missing titles and authored empty titles as null.
  if (/\s(?:""|''|\(\))\s*\)$/.test(markup)) return null;
  return link.url.slice(workspaceRoot.length + 1);
}

// Only a link into the workspace gets an edit, its hover title. A link's URL differs from its
// source text only by backslash escapes and character references, and a reference already takes the
// parse.
function mayLinkIntoWorkspace(source: string, workspaceRoot?: string): boolean {
  if (!workspaceRoot || !source.includes("](")) return false;
  return source.includes(`${workspaceRoot}/`) || source.includes("\\");
}

// A fence and the first line in it that is not blank, quote markers aside.
const FENCE_FIRST_LINE = /(?:`{3,}|~{3,})[^\n]*\n(?=(?:[\t >]*\r?\n)*[\t >]*([^\n]+))/g;

// Only a fence that lists files gets edits. Its first line is a path, so other fences skip the
// parse.
function mayHoldPathFence(source: string, workspaceRoot?: string): boolean {
  for (const [, line] of source.matchAll(FENCE_FIRST_LINE)) {
    const classification = classifyAssistantFileLink(line.trim(), { workspaceRoot });
    if (classification !== null && classification.kind !== "external") return true;
  }
  return false;
}

// Content, header, and delimiter lines; quote-only lines count as blank.
const TABLE_LEAD = String.raw`^[\t >]*[^\t >\r\n][^\r\n]*(?:\r\n|\r|\n)[^\r\n]+(?:\r\n|\r|\n)`;
const TABLE_DELIMITER = String.raw`[\t >|]*:?-[-\t :|]*$`;
const PIPED_TABLE = new RegExp(String.raw`${TABLE_LEAD}(?=[\t >:|-]*\|)${TABLE_DELIMITER}`, "m");
const COLON_TABLE = new RegExp(String.raw`${TABLE_LEAD}(?=[\t >-]*:)${TABLE_DELIMITER}`, "m");
const HAS_CHARACTER_REFERENCE = new RegExp(CHARACTER_REFERENCE);
const ENTITY_RUN_OR_SPOILER = new RegExp(
  String.raw`(?<!\\)(?:((?:${CHARACTER_REFERENCE})+)|\|\|)`,
  "g",
);

interface MarkdownSourceOptions {
  supportsSvg?: boolean;
  commandNames?: ReadonlySet<string>;
  /** Regex source for forge references such as `#12`; see `@/git/forge-shorthand`. */
  forgeReferencePattern?: string;
  /**
   * Allowed link and image destinations:
   * - `"host"` (default): host/workspace file links, host images, and web URLs.
   * - `"https"`: absolute `https://` links and images only (the registry overview contract);
   *   nothing is recognized as a local file path.
   */
  destinations?: MarkdownDestinations;
  /** Extra links to recognize in prose, after Paseo's own. Code spans are not matched. */
  matcherPatterns?: readonly MarkdownMatcherPattern[];
}

/** Read-only because every mount that asks for the same source gets the same object. */
export interface PreparedMarkdownSource {
  readonly images: readonly MarkdownImage[];
  readonly linkRecognition: Readonly<{ text: RegExp; inlineCode: RegExp }>;
  readonly linkSource: typeof markdownLinkSource;
  /** Whether a text match is one of Paseo's own links and not a matcher's. */
  readonly isBuiltInLink: (text: string) => boolean;
  /**
   * `^(?:…)$` over Paseo's own links. The engine reports only the matched text, so this is how a
   * press or a style tells those links from a matcher's.
   */
  readonly builtInLinkPattern: string;
  readonly render: ReturnType<typeof createRender>;
}

interface PreparedSourceCacheEntry {
  readonly source: string;
  readonly optionsKey: string;
  readonly value: PreparedMarkdownSource;
}

const commandNamesKeyCache = new WeakMap<ReadonlySet<string>, string>();
const matcherPatternsKeyCache = new WeakMap<readonly MarkdownMatcherPattern[], string>();

function encodeOptionalString(value: string | undefined): string {
  return value !== undefined ? `${value.length}:${value}` : "-";
}

function encodeLengthPrefixedList(items: readonly string[]): string {
  let encoded = "";
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    encoded += `${item.length}:${item}|`;
  }
  return `${encoded.length}:${encoded}`;
}

function getCommandNamesCacheKey(commandNames: ReadonlySet<string> | undefined): string {
  if (!commandNames || commandNames.size === 0) return "-";
  const cached = commandNamesKeyCache.get(commandNames);
  if (cached !== undefined) return cached;
  // Sort so equivalent command sets share one entry regardless of insertion order.
  const key = encodeLengthPrefixedList([...commandNames].sort());
  commandNamesKeyCache.set(commandNames, key);
  return key;
}

function getMatcherPatternsCacheKey(
  matcherPatterns: readonly MarkdownMatcherPattern[] | undefined,
): string {
  if (!matcherPatterns || matcherPatterns.length === 0) return "-";
  const cached = matcherPatternsKeyCache.get(matcherPatterns);
  if (cached !== undefined) return cached;
  // Preserve order: matcher precedence depends on array position.
  const key = encodeLengthPrefixedList(matcherPatterns.map((pattern) => pattern.source));
  matcherPatternsKeyCache.set(matcherPatterns, key);
  return key;
}

function buildOptionsCacheKey(
  workspaceRoot: string | undefined,
  options: MarkdownSourceOptions,
): string {
  return (
    `${encodeOptionalString(workspaceRoot)}|` +
    `${options.supportsSvg === false ? "0" : "1"}|` +
    `${options.destinations === "https" ? "h" : "d"}|` +
    `${encodeOptionalString(options.forgeReferencePattern)}|` +
    `${getCommandNamesCacheKey(options.commandNames)}|` +
    `${getMatcherPatternsCacheKey(options.matcherPatterns)}`
  );
}

/** A preparer with its own bounded cache of the sources it has already adapted. */
export function createMarkdownSourcePreparer({
  parse = fromMarkdown,
  cacheSize = 128,
}: { parse?: ParseMarkdown; cacheSize?: number } = {}) {
  // Two-level lookup keyed directly by raw `source` string avoids copying or escaping multi-KB
  // markdown through JSON.stringify on cache lookups while `lru` preserves exact bounded eviction.
  const bySource = new Map<string, Map<string, PreparedSourceCacheEntry>>();
  const lru = new Set<PreparedSourceCacheEntry>();

  /** Preserve source spelling; adapt workspace images, spoiler delimiters, and entity text. */
  return function prepare(
    source: string,
    workspaceRoot?: string,
    {
      cache = true,
      ...options
    }: MarkdownSourceOptions & {
      /** Set false for text that is still growing and will not be asked for again. */
      cache?: boolean;
    } = {},
  ): PreparedMarkdownSource {
    if (!cache || cacheSize <= 0) {
      return adaptMarkdownSource(source, workspaceRoot, options, parse);
    }
    const optionsKey = buildOptionsCacheKey(workspaceRoot, options);
    const existing = bySource.get(source)?.get(optionsKey);
    if (existing) {
      lru.delete(existing);
      lru.add(existing);
      return existing.value;
    }

    const prepared = adaptMarkdownSource(source, workspaceRoot, options, parse);
    if (lru.size >= cacheSize) {
      const oldest = lru.values().next().value;
      if (oldest) {
        lru.delete(oldest);
        const oldestBucket = bySource.get(oldest.source);
        if (oldestBucket) {
          oldestBucket.delete(oldest.optionsKey);
          if (oldestBucket.size === 0) {
            bySource.delete(oldest.source);
          }
        }
      }
    }
    let bucket = bySource.get(source);
    if (!bucket) {
      bucket = new Map();
      bySource.set(source, bucket);
    }
    const entry: PreparedSourceCacheEntry = { source, optionsKey, value: prepared };
    bucket.set(optionsKey, entry);
    lru.add(entry);
    return prepared;
  };
}

// Shared by every message and outlives them, so reopening a chat does not parse it again.
export const prepareMarkdownSource = createMarkdownSourcePreparer();

function adaptMarkdownSource(
  source: string,
  workspaceRoot: string | undefined,
  options: MarkdownSourceOptions,
  parse: ParseMarkdown,
): PreparedMarkdownSource {
  source = normalizeMarkdownHtml(source, parse);
  const { source: adaptedSource, mathRanges } = adaptMarkdownMath(source);
  source = adaptedSource;
  const images: MarkdownImage[] = [];
  let tree: Root | undefined;
  const getTree = () =>
    (tree ??= parse(source, {
      extensions: [gfmTable()],
      mdastExtensions: [gfmTableFromMarkdown()],
    }));
  const httpsOnly = options.destinations === "https";
  const ownTextPattern = httpsOnly
    ? httpsTextPattern(options.forgeReferencePattern)
    : textPattern(options.forgeReferencePattern);
  const builtInLinkPattern = `^(?:${ownTextPattern.source})$`;
  // HTTPS-only Markdown names no files; a path fence may still add paths below, so build last.
  const inlineCodePaths = httpsOnly
    ? new Set<string>()
    : collectInlineCodePaths(source, workspaceRoot, options.commandNames);
  const metadata = () => ({
    linkRecognition: {
      text: withMatcherPatterns(ownTextPattern, options.matcherPatterns),
      inlineCode: httpsOnly ? HTTPS_INLINE_CODE_PATTERN : inlineCodePattern(inlineCodePaths),
    },
    linkSource: markdownLinkSource,
    isBuiltInLink: createBuiltInLinkCheck(builtInLinkPattern),
    builtInLinkPattern,
  });
  const edits: SourceEdit[] = [];
  if (
    !source.includes("![") &&
    !source.includes("||") &&
    !HAS_CHARACTER_REFERENCE.test(source) &&
    !PIPED_TABLE.test(source) &&
    // A one-column table needs no pipe. Its header gap has only ever been added when the text also
    // held a `&`.
    !(source.includes("&") && COLON_TABLE.test(source)) &&
    !(!httpsOnly && mayHoldPathFence(source, workspaceRoot)) &&
    !(!httpsOnly && mayLinkIntoWorkspace(source, workspaceRoot)) &&
    // An email autolink has neither `]` nor a scheme, so `&` still sends this mode to the parse.
    !(httpsOnly && /\]|&|<[a-z]+:/i.test(source))
  ) {
    return { images, ...metadata(), render: () => source };
  }

  const definitions = new Map<string, { url: string; title?: string | null }>();
  function definitionsIn(node: Nodes) {
    if (node.type === "definition" && !definitions.has(node.identifier))
      definitions.set(node.identifier, node);
    if ("children" in node) node.children.forEach(definitionsIn);
  }
  definitionsIn(getTree());
  function collectImage(
    node: Extract<Nodes, { type: "image" | "imageReference" }>,
    start: number,
    end: number,
  ) {
    const target = node.type === "image" ? node : definitions.get(node.identifier);
    if (
      (httpsOnly && !pluginOverviewUrl(target?.url)) ||
      (target &&
        options.supportsSvg === false &&
        /(?:\.svg(?:[?#]|$)|^data:image\/svg\+xml)/i.test(target.url))
    ) {
      edits.push({ start, end, text: escapeMarkdownText(node.alt ?? "") });
      return;
    }
    if (target)
      images.push({
        source: target.url,
        alt: node.alt ?? "",
        title: target.title ?? null,
        start,
        end,
      });
  }
  // Line boundaries already turned into paragraph breaks, by offset of their newline.
  const splitBoundaries = new Set<number>();
  function isImageLike(node: PhrasingContent): boolean {
    if (node.type === "image" || node.type === "imageReference") return true;
    return (
      (node.type === "link" || node.type === "linkReference") &&
      node.children.length === 1 &&
      isImageLike(node.children[0])
    );
  }
  // An image alone on its line becomes its own paragraph, so every platform renders
  // it as a block. The library only treats sole-child paragraph images as blocks;
  // with hardSoftBreaks every newline is a break node, which made these inline.
  function splitStandaloneImages(paragraph: Paragraph, start: number, end: number) {
    for (const child of paragraph.children) {
      const childStart = child.position?.start.offset;
      const childEnd = child.position?.end.offset;
      if (childStart === undefined || childEnd === undefined || !isImageLike(child)) continue;
      const lineStart = source.lastIndexOf("\n", childStart - 1) + 1;
      const newline = source.indexOf("\n", childEnd);
      const lineEnd = newline === -1 ? source.length : newline;
      const prefix = source.slice(lineStart, childStart);
      const suffix = source.slice(childEnd, lineEnd);
      const aloneBefore = childStart === start || /^[\s>]*$/.test(prefix);
      const aloneAfter = /^\s*\\?$/.test(suffix);
      if (!aloneBefore || !aloneAfter) continue;
      // Continuation lines inside quotes and lists keep their quote markers on the blank line.
      const blank = prefix.replace(/[^>]/g, " ").trimEnd();
      const split = (boundary: number) => {
        if (splitBoundaries.has(boundary)) return;
        splitBoundaries.add(boundary);
        // A trailing backslash was a hard break; at a paragraph end it would render literally.
        const cut = source[boundary - 1] === "\\" ? boundary - 1 : boundary;
        edits.push({ start: cut, end: boundary + 1, text: `\n${blank}\n` });
      };
      if (lineStart > start) split(lineStart - 1);
      if (lineEnd < end) split(lineEnd);
    }
  }
  // A fence that holds nothing but file paths is a list of files, not code. It renders as
  // inline code, one path per line, so each path gets the link and its menu. HTTPS-only Markdown
  // names no files, so its fences stay code. A shell fence holding a script path is a command
  // to run, so it stays code with its Run control.
  function rewritePathFence(
    start: number,
    end: number,
    value: string,
    lang: string | null | undefined,
  ) {
    if (httpsOnly || isShellFenceLanguage(lang)) return;
    const raw = source.slice(start, end);
    const marker = /^(`{3,}|~{3,})/.exec(raw)?.[1];
    // Inside a quote every fence line carries the `>` markers.
    const lastLine = raw
      .slice(raw.lastIndexOf("\n") + 1)
      .replace(/^[\s>]*/, "")
      .trim();
    const closed =
      marker !== undefined &&
      raw.includes("\n") &&
      lastLine.length >= marker.length &&
      [...lastLine].every((character) => character === marker[0]);
    if (!closed) return;
    const paths = value
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (paths.length === 0 || paths.length > MAX_PATH_FENCE_LINES) return;
    // Quoted or backticked lines are code that mentions a path, not a path.
    const allFiles = paths.every((path) => {
      if (/^[`'"]|[`'"]$/.test(path)) return false;
      const classification = classifyAssistantFileLink(path, { workspaceRoot });
      return classification !== null && classification.kind !== "external";
    });
    if (!allFiles) return;
    const lineStart = source.lastIndexOf("\n", start - 1) + 1;
    const prefix = source.slice(lineStart, start);
    // Continuation lines keep quote markers and list indentation.
    const continuation = prefix.replace(/[^>]/g, " ");
    const blank = continuation.trimEnd();
    for (const path of paths) inlineCodePaths.add(path);
    // Blank lines keep the paths out of the paragraphs a fence may sit against.
    const previousLine = source.slice(source.lastIndexOf("\n", lineStart - 2) + 1, lineStart - 1);
    if (lineStart > 0 && previousLine.trim())
      edits.push({ start: lineStart - 1, end: lineStart, text: `\n${blank}\n` });
    const after = end < source.length ? `\n${blank}` : "";
    edits.push({
      start,
      end,
      text: paths.map(toInlineCode).join(`\n${continuation}`) + after,
    });
  }
  // An HTTPS-only link to anything but an https URL keeps its label and loses the brackets and
  // destination around it, so edits inside the label still apply.
  function dropUnsafeDestination(node: Nodes, start: number, end: number) {
    if (node.type !== "link" && node.type !== "linkReference") return;
    const target = node.type === "link" ? node : definitions.get(node.identifier);
    if (pluginOverviewUrl(target?.url)) return;
    const labelStart = node.children[0]?.position?.start.offset;
    const labelEnd = node.children.at(-1)?.position?.end.offset;
    if (labelStart === undefined || labelEnd === undefined) {
      edits.push({ start, end, text: "" });
      return;
    }
    edits.push({ start, end: labelStart, text: "" });
    edits.push({ start: labelEnd, end, text: "" });
  }
  function adaptTableHeaderGap(start: number, previous?: Nodes, line?: number) {
    if (previous?.type !== "paragraph" || previous.position?.end.line !== (line ?? -1) - 1) return;
    // MD4C only recognizes a table header on the first line of a paragraph.
    const lineStart =
      Math.max(source.lastIndexOf("\n", start - 1), source.lastIndexOf("\r", start - 1)) + 1;
    const newline = source.slice(lineStart - 2, lineStart).replace(/[^\r\n]/g, "");
    const blank = source.slice(lineStart, start).replace(/[^>]/g, " ").trimEnd();
    const boundary = lineStart - newline.length;
    edits.push({ start: boundary, end: lineStart, text: `${newline}${blank}${newline}` });
  }
  function adaptTableRow(start: number, end: number) {
    // MD4C's always-enabled spoiler extension otherwise consumes adjacent cell
    // delimiters. Spaces keep empty GFM cells empty without producing spoilers.
    const row = source.slice(start, end);
    for (const match of row.matchAll(/(?<!\\)\|(?=\|)/g)) {
      if (isOffsetInRanges(start + match.index, mathRanges)) continue;
      edits.push({ start: start + match.index + 1, end: start + match.index + 1, text: " " });
    }
  }
  function adaptTextNode(start: number, end: number, inTableCell: boolean) {
    const slice = source.slice(start, end);
    const text = slice.replace(
      ENTITY_RUN_OR_SPOILER,
      (match, entities: string | undefined, offset: number) => {
        if (isOffsetInRanges(start + offset, mathRanges)) return match;
        if (entities) {
          const decoded = escapeMarkdownText(decodeString(entities));
          return inTableCell ? decoded.replace(/\r\n?|\n/g, CELL_LINE_BREAK) : decoded;
        }
        return "\\|\\|";
      },
    );
    if (text !== slice) edits.push({ start, end, text });
  }
  function visit(node: Nodes, previous?: Nodes, inTableCell = false) {
    const position = node.position;
    if (position?.start.offset !== undefined && position.end.offset !== undefined) {
      const start = position.start.offset;
      const end = position.end.offset;
      if (node.type === "code") {
        rewritePathFence(start, end, node.value, node.lang);
        return;
      }
      if (node.type === "paragraph") splitStandaloneImages(node, start, end);
      if (node.type === "table") adaptTableHeaderGap(start, previous, position.start.line);
      if (!isOffsetInRanges(start, mathRanges)) {
        if (httpsOnly) {
          dropUnsafeDestination(node, start, end);
        } else if (node.type === "link") {
          const title = workspaceHoverTitle(node, source.slice(start, end), workspaceRoot);
          if (title !== null)
            edits.push({ start: end - 1, end: end - 1, text: ` ${JSON.stringify(title)}` });
        }
      }
      if (node.type === "tableRow") adaptTableRow(start, end);
      if (node.type === "image" || node.type === "imageReference") {
        if (!isOffsetInRanges(start, mathRanges)) collectImage(node, start, end);
        return;
      }
      if (node.type === "text") adaptTextNode(start, end, inTableCell);
    }
    if ("children" in node)
      node.children.forEach((child, index) =>
        visit(child, node.children[index - 1], inTableCell || node.type === "tableCell"),
      );
  }
  visit(getTree());
  return { images, ...metadata(), render: createRender(source, edits, images) };
}

interface SourceEdit {
  start: number;
  end: number;
  text: string;
}

// Outside `adaptMarkdownSource` so a cached result does not keep the parsed tree alive.
function createRender(
  source: string,
  edits: readonly SourceEdit[],
  images: readonly MarkdownImage[],
) {
  return function render(
    urls: ReadonlyMap<string, string> = new Map(),
    unavailableImages: ReadonlySet<string> = new Set(),
    pendingImages: ReadonlySet<string> = new Set(),
    /** What stands in for an image that is not shown. The default is its alt text alone. */
    describeMissing: (image: { source: string; alt: string }) => string = ({ alt }) => alt,
  ) {
    const replacements = [...edits];
    for (const image of images) {
      const unavailable = unavailableImages.has(image.source);
      const pending = pendingImages.has(image.source);
      if (!unavailable && !pending && /^(https?:|data:|blob:)/i.test(image.source)) continue;
      let url = unavailable ? undefined : urls.get(image.source);
      if (pending && !unavailable) url = PENDING_MARKDOWN_IMAGE;
      replacements.push({
        start: image.start,
        end: image.end,
        text: url
          ? `![${image.alt.replace(/[[\]\\]/g, "\\$&")}](<${url}>${image.title ? ` ${JSON.stringify(image.title)}` : ""})`
          : escapeMarkdownText(describeMissing(image)),
      });
    }
    let result = source;
    for (const edit of replacements.sort((a, b) => b.start - a.start)) {
      result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
    }
    return result;
  };
}

function escapeMarkdownText(text: string): string {
  return text.replace(/[!-/:-@[-`{-~]/g, "\\$&");
}

// Longer fences are listings, not a handful of files to open.
const MAX_PATH_FENCE_LINES = 20;

function toInlineCode(text: string): string {
  const longestRun = Math.max(0, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));
  const ticks = "`".repeat(longestRun + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${ticks}${pad}${text}${pad}${ticks}`;
}
