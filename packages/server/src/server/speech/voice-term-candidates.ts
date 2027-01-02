// What the owner changed in dictated text, to improve speech-to-text: a dictation lands in the
// message box, the owner fixes it, and sends. Every changed run of words, with a few words around
// it, is appended to `<state>/voice-edits/<YYYY-MM-DD>.jsonl` next to the voice trace, one line a
// send, for a review outside Paseo. Nothing is added to a word file here, and nothing leaves the
// machine.

import { appendFile, mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type pino from "pino";

import {
  resolveVoiceTraceDir,
  VOICE_TRACE_KEEP_DAYS,
  VoiceTrace,
  voiceTraceDay,
  type VoiceTraceStore,
} from "../session/voice/voice-trace.js";
import type { VoiceTerms, VoiceTermsStore } from "./voice-terms.js";

/** A message sent later than this after a dictation is not read as its correction. */
const DICTATION_KEPT_MS = 10 * 60_000;
/** Cells of the word diff; past them the two texts are not compared. */
const MAX_DIFF_CELLS = 1_000_000;
const CONTEXT_WORDS = 6;
/** Words a run may only add or only remove; longer is text written or dropped, not a mishearing. */
const MAX_ONE_SIDED_WORDS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;

/** `voice-edits` beside the voice trace folder. */
export function resolveVoiceEditsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(dirname(resolveVoiceTraceDir(env)), "voice-edits");
}

interface Word {
  text: string;
  key: string;
}

function toWords(text: string): Word[] {
  const words: Word[] = [];
  for (const raw of text.normalize("NFC").split(/\s+/)) {
    const word = raw.replace(/^["'“‘([{<]+|[.,;:!?…"'”’)\]}>]+$/g, "");
    if (word) words.push({ text: word, key: word.toLowerCase() });
  }
  return words;
}

interface Swap {
  /** Where the run starts in the dictated and in the sent words. */
  heardAt: number;
  sentAt: number;
  heard: Word[];
  sent: Word[];
}

/** The runs of words that differ, aligned on the longest common subsequence of the rest. */
function diffWords(heard: Word[], sent: Word[]): { runs: Swap[]; kept: number } {
  const columns = sent.length + 1;
  const common = new Uint32Array((heard.length + 1) * columns);
  for (let i = heard.length - 1; i >= 0; i--) {
    for (let j = sent.length - 1; j >= 0; j--) {
      common[i * columns + j] =
        heard[i].key === sent[j].key
          ? common[(i + 1) * columns + j + 1] + 1
          : Math.max(common[(i + 1) * columns + j], common[i * columns + j + 1]);
    }
  }
  const runs: Swap[] = [];
  let run: Swap | null = null;
  let i = 0;
  let j = 0;
  while (i < heard.length || j < sent.length) {
    if (i < heard.length && j < sent.length && heard[i].key === sent[j].key) {
      run = null;
      i++;
      j++;
      continue;
    }
    if (!run) {
      run = { heardAt: i, sentAt: j, heard: [], sent: [] };
      runs.push(run);
    }
    const dropHeard =
      j >= sent.length ||
      (i < heard.length && common[(i + 1) * columns + j] >= common[i * columns + j + 1]);
    if (dropHeard) run.heard.push(heard[i++]);
    else run.sent.push(sent[j++]);
  }
  return { runs, kept: common[0] };
}

/**
 * How many of an edge run's sent words took the place of its heard words, counted from the
 * dictation's side; the rest was typed before or after the dictation. The count whose letters
 * are closest to the heard ones wins. Words left out still show in the context.
 */
function replacingCount(heard: Word[], sent: Word[], fromEnd: boolean): number {
  const letters = (words: Word[]) => {
    const chars = Array.from(words.map((word) => word.key).join(""));
    return fromEnd ? chars.toReversed() : chars;
  };
  const target = letters(heard);
  // One row of the edit distance to `target`, carried over the sent letters a word at a time.
  const row = Uint32Array.from({ length: target.length + 1 }, (_, index) => index);
  let length = 0;
  let count = 0;
  let best = Number.POSITIVE_INFINITY;
  for (let taken = 1; taken <= sent.length; taken++) {
    for (const char of letters([sent[fromEnd ? sent.length - taken : taken - 1]])) {
      let diagonal = row[0];
      row[0] = ++length;
      for (let i = 1; i <= target.length; i++) {
        const above = row[i];
        row[i] = Math.min(above + 1, row[i - 1] + 1, diagonal + (target[i - 1] === char ? 0 : 1));
        diagonal = above;
      }
    }
    if (row[target.length] < best) {
      best = row[target.length];
      count = taken;
    }
    // Longer only adds letters that no heard letter is left for.
    if (length - target.length >= best) break;
  }
  return count;
}

export interface DictationEdit {
  heard: string;
  sent: string;
  /** Up to `CONTEXT_WORDS` words of the sent message on each side. */
  before: string;
  after: string;
}

export type DictationDiff =
  | { rewrite: true; heardWords: number; keptWords: number }
  | { rewrite: false; runs: DictationEdit[] };

function joinWords(words: Word[]): string {
  return words.map((word) => word.text).join(" ");
}

/**
 * What changed between the dictated text and the sent message: words swapped, removed, or added
 * inside the dictation. Words only typed before or after it are not edits of it, nor is a long run
 * only added or only removed. A message that keeps less than half of the dictated words is a
 * rewrite.
 */
export function findDictationEdits(heardText: string, sentText: string): DictationDiff {
  const none: DictationDiff = { rewrite: false, runs: [] };
  if (heardText === sentText) return none;
  const heard = toWords(heardText);
  const sent = toWords(sentText);
  if ((heard.length + 1) * (sent.length + 1) > MAX_DIFF_CELLS) return none;
  const { runs, kept } = diffWords(heard, sent);
  if (kept * 2 < heard.length) return { rewrite: true, heardWords: heard.length, keptWords: kept };
  const edits: DictationEdit[] = [];
  for (const run of runs) {
    const oneSided = run.heard.length === 0 || run.sent.length === 0;
    if (oneSided && run.heard.length + run.sent.length > MAX_ONE_SIDED_WORDS) continue;
    const atStart = run.heardAt === 0;
    const atEnd = run.heardAt + run.heard.length === heard.length;
    let from = run.sentAt;
    let to = run.sentAt + run.sent.length;
    if (run.heard.length === 0) {
      if (atStart || atEnd) continue;
    } else if (run.sent.length > 0 && atEnd) {
      to = from + replacingCount(run.heard, run.sent, false);
    } else if (run.sent.length > 0 && atStart) {
      from = to - replacingCount(run.heard, run.sent, true);
    }
    edits.push({
      heard: joinWords(run.heard),
      sent: joinWords(sent.slice(from, to)),
      before: joinWords(sent.slice(Math.max(0, from - CONTEXT_WORDS), from)),
      after: joinWords(sent.slice(to, to + CONTEXT_WORDS)),
    });
  }
  return { rewrite: false, runs: edits };
}

/** A `!word` of the chat's word files is in what was sent in place. */
function isBlocked(sent: string, blocked: ReadonlySet<string>): boolean {
  const phrase = ` ${sent.toLowerCase()} `;
  return [...blocked].some((word) => phrase.includes(` ${word} `));
}

export interface Dictation {
  /** The text the message box got. */
  text: string;
  /** The speech-to-text model that heard it. */
  model: string;
  /** Word cleanup changed what speech-to-text heard. */
  cleaned: boolean;
}

/** The daemon's word files and the owner's edits of dictated text. One per daemon. */
export class VoiceTermsService {
  /** Each chat's dictations since its last message. */
  private readonly dictations = new Map<string, Array<Dictation & { at: number }>>();
  private readonly store: VoiceTermsStore;
  private readonly editsDir: string;
  private readonly trace: VoiceTraceStore | undefined;
  private readonly logger: pino.Logger;
  private readonly now: () => number;

  constructor(options: {
    store: VoiceTermsStore;
    /** Where the edit files go (`resolveVoiceEditsDir`). */
    editsDir: string;
    /** Its off switch (`features.voiceMode.traceAudio`) stops the capture too. */
    trace?: VoiceTraceStore;
    logger: pino.Logger;
    now?: () => number;
  }) {
    this.store = options.store;
    this.editsDir = options.editsDir;
    this.trace = options.trace;
    this.logger = options.logger;
    this.now = options.now ?? Date.now;
  }

  load(cwd: string | null): Promise<VoiceTerms> {
    return this.store.load(cwd);
  }

  /** A message-box dictation gave the chat's box this text. */
  noteDictation(agentId: string, dictation: Dictation): void {
    const at = this.now();
    let pending = this.dictations.get(agentId);
    // Dictations left unsent for that long were dropped by the owner.
    if (!pending || at - pending[pending.length - 1].at > DICTATION_KEPT_MS) {
      pending = [];
      this.dictations.set(agentId, pending);
    }
    pending.push({ ...dictation, at });
  }

  /** The owner sent a message to the chat. Never throws. */
  async noteSent(
    agentId: string,
    sentText: string,
    readCwd: () => Promise<string | null>,
  ): Promise<void> {
    const pending = this.dictations.get(agentId);
    if (!pending) return;
    this.dictations.delete(agentId);
    const last = pending[pending.length - 1];
    if (this.now() - last.at > DICTATION_KEPT_MS) return;
    if (this.trace?.audioEnabled() === false) return;
    try {
      const diff = findDictationEdits(pending.map(({ text }) => text).join(" "), sentText);
      if (!diff.rewrite && diff.runs.length === 0) return;
      const cwd = await readCwd();
      const { blocked, projectRoot } = await this.store.load(cwd);
      let changes: object = diff;
      if (!diff.rewrite) {
        const runs = diff.runs.filter((run) => !isBlocked(run.sent, blocked));
        if (runs.length === 0) return;
        new VoiceTrace(this.trace, () => agentId).event("terms.edit", { runs: runs.length });
        changes = { runs };
      }
      const at = new Date(this.now());
      await this.append(at, {
        at: at.toISOString(),
        agentId,
        cwd,
        project: projectRoot,
        model: last.model,
        cleaned: pending.some((dictation) => dictation.cleaned),
        ...changes,
      });
    } catch (error) {
      this.logger.warn({ err: error, agentId }, "Could not note the edits of a dictation");
    }
  }

  /** Adds a line to the day's file and deletes the files past the voice trace's keep window. */
  private async append(at: Date, line: object): Promise<void> {
    await mkdir(this.editsDir, { recursive: true });
    const file = join(this.editsDir, `${voiceTraceDay(at)}.jsonl`);
    await appendFile(file, `${JSON.stringify(line)}\n`);
    const keptFrom = new Date(at.getTime() - (VOICE_TRACE_KEEP_DAYS - 1) * DAY_MS);
    const oldestKept = `${voiceTraceDay(keptFrom)}.jsonl`;
    for (const name of await readdir(this.editsDir)) {
      if (DAY_FILE.test(name) && name < oldestKept) {
        await rm(join(this.editsDir, name), { force: true });
      }
    }
  }
}
