// The owner's word files: names speech-to-text should expect, and what it tends to hear instead.
// One shared file, plus one in the repo of the chat being spoken to (docs/realtime-voice.md
// "Word files"). One entry per line, top first:
//
//   Right word: heard form, heard form
//   Right word
//   !blocked word
//
// Read at use time and cached by modification time, so an edit needs no restart.

import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type pino from "pino";

import type { PersistedConfig } from "../persisted-config.js";
import type { SpeechToTextProvider } from "./speech-provider.js";

export const DEFAULT_PROJECT_VOICE_TERMS_FILE = ".agents/voice-terms.txt";

/** `features.voiceMode.terms` in `config.json`. */
export type VoiceTermsSettings = NonNullable<
  NonNullable<NonNullable<PersistedConfig["features"]>["voiceMode"]>["terms"]
>;

export interface VoiceTerm {
  word: string;
  /** What speech-to-text has written instead of `word`. */
  heard: string[];
}

export interface VoiceTermsFile {
  terms: VoiceTerm[];
  blocked: string[];
}

/** The words for one chat. */
export interface VoiceTerms {
  /** The project's words, then the shared ones; blocked words left out. */
  terms: VoiceTerm[];
  /** Lower-cased words never to send or propose. */
  blocked: ReadonlySet<string>;
  /** The files that were read. */
  files: string[];
  /** The repo the chat works in, or null outside one. */
  projectRoot: string | null;
}

export const NO_VOICE_TERMS: VoiceTerms = {
  terms: [],
  blocked: new Set(),
  files: [],
  projectRoot: null,
};

function tidy(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function parseVoiceTerms(text: string): VoiceTermsFile {
  const terms: VoiceTerm[] = [];
  const blocked: string[] = [];
  for (const line of text.normalize("NFC").split("\n")) {
    // A comment starts a line or follows a space, so "C#" stays a word.
    const entry = line.replace(/(^|\s)#.*/, "").trim();
    if (!entry) continue;
    const colon = entry.indexOf(":");
    const name = colon < 0 ? entry : entry.slice(0, colon);
    if (name.startsWith("!")) {
      const word = tidy(name.slice(1));
      if (word) blocked.push(word);
      continue;
    }
    const word = tidy(name);
    if (!word) continue;
    const heard =
      colon < 0
        ? []
        : entry
            .slice(colon + 1)
            .split(",")
            .map(tidy)
            .filter(Boolean);
    terms.push({ word, heard });
  }
  return { terms, blocked };
}

/** The files' words in order, one entry per word in any case; a block in any file wins. */
export function mergeVoiceTerms(
  files: readonly VoiceTermsFile[],
): Pick<VoiceTerms, "terms" | "blocked"> {
  const blocked = new Set(files.flatMap((file) => file.blocked.map((word) => word.toLowerCase())));
  const byKey = new Map<string, VoiceTerm>();
  for (const file of files) {
    for (const { word, heard } of file.terms) {
      const key = word.toLowerCase();
      if (blocked.has(key)) continue;
      let term = byKey.get(key);
      if (!term) {
        term = { word, heard: [] };
        byKey.set(key, term);
      }
      for (const form of heard) {
        const known = form.toLowerCase();
        if (!term.heard.some((other) => other.toLowerCase() === known)) term.heard.push(form);
      }
    }
  }
  return { terms: [...byKey.values()], blocked };
}

/** The pairs whose heard form is in `text` as a whole word or phrase, in any case. */
export function findMisheard(
  text: string,
  chat: VoiceTerms,
): Array<{ heard: string; word: string }> {
  const haystack = text.normalize("NFC");
  const lower = haystack.toLowerCase();
  const found: Array<{ heard: string; word: string }> = [];
  for (const { word, heard } of chat.terms) {
    for (const form of heard) {
      if (form.toLowerCase() === word.toLowerCase()) continue;
      const phrase = form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
      const whole = new RegExp(
        `(?<![\\p{L}\\p{M}\\p{N}_])${phrase}(?![\\p{L}\\p{M}\\p{N}_])`,
        "iu",
      );
      // The first test is cheap and settles most entries of a long file.
      if ((form.includes(" ") || lower.includes(form.toLowerCase())) && whole.test(haystack)) {
        found.push({ heard: form, word });
      }
    }
  }
  return found;
}

/** What the voice trace says about the words a chat's speech-to-text was given. */
export function voiceTermsTraceFields(
  stt: Pick<SpeechToTextProvider, "keytermsFor">,
  chat: VoiceTerms,
): { termsCount: number; termsFiles: string[] } {
  return { termsCount: stt.keytermsFor?.(chat).length ?? 0, termsFiles: chat.files };
}

/** The nearest folder at or above `cwd` holding `.git`; the home folder and above never count. */
async function findProjectRoot(cwd: string, homeDir: string): Promise<string | null> {
  let dir = resolve(cwd);
  while (dir !== homeDir) {
    if (await stat(join(dir, ".git")).catch(() => null)) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

export class VoiceTermsStore {
  private readonly cache = new Map<
    string,
    { mtimeMs: number; size: number; file: VoiceTermsFile }
  >();
  private readonly settings: () => VoiceTermsSettings | undefined;
  private readonly logger: pino.Logger;
  private readonly homeDir: string;

  constructor(options: {
    /** Read at every load, so a config reload applies at once. */
    settings: () => VoiceTermsSettings | undefined;
    logger: pino.Logger;
    homeDir?: string;
  }) {
    this.settings = options.settings;
    this.logger = options.logger;
    this.homeDir = resolve(options.homeDir ?? homedir());
  }

  /** The words for a chat working in `cwd`; null (no chat yet) reads the shared file. Never throws. */
  async load(cwd: string | null): Promise<VoiceTerms> {
    const settings = this.settings();
    const projectRoot = cwd ? await findProjectRoot(cwd, this.homeDir) : null;
    const shared = settings?.sharedFile;
    // Project words first: they win the places under a provider's limit.
    const paths = [
      projectRoot && join(projectRoot, settings?.projectFile ?? DEFAULT_PROJECT_VOICE_TERMS_FILE),
      shared && isAbsolute(shared) ? shared : null,
    ];
    const files: string[] = [];
    const parsed: VoiceTermsFile[] = [];
    for (const path of paths) {
      if (!path || files.includes(path)) continue;
      const file = await this.read(path);
      if (!file) continue;
      files.push(path);
      parsed.push(file);
    }
    return { ...mergeVoiceTerms(parsed), files, projectRoot };
  }

  private async read(path: string): Promise<VoiceTermsFile | null> {
    try {
      const { mtimeMs, size } = await stat(path);
      const cached = this.cache.get(path);
      if (cached && cached.mtimeMs === mtimeMs && cached.size === size) return cached.file;
      const file = parseVoiceTerms(await readFile(path, "utf8"));
      this.cache.set(path, { mtimeMs, size, file });
      return file;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.logger.warn({ err: error, path }, "Could not read a voice word file");
      }
      this.cache.delete(path);
      return null;
    }
  }
}
