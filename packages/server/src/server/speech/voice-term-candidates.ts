// New words for the word files (`voice-terms.ts`), taken from the owner's own fixes: a dictation
// lands in the message box, the owner swaps a name, and sends. The swapped words, never the
// message, are appended to `$PASEO_HOME/voice-terms/candidates.jsonl` for a review. Nothing is
// added to a word file here.

import { appendFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type pino from "pino";

import { VoiceTrace, type VoiceTraceStore } from "../session/voice/voice-trace.js";
import type { VoiceTerms, VoiceTermsStore } from "./voice-terms.js";

/** A message sent later than this after a dictation is not read as its correction. */
const DICTATION_KEPT_MS = 10 * 60_000;
/** More swapped words than this is a rewrite. */
const MAX_SWAPPED_WORDS = 3;
/** Cells of the word diff; past them the two texts are not compared. */
const MAX_DIFF_CELLS = 1_000_000;

// Everyday words: a swap to one of these is a rewording, not a name speech-to-text got wrong.
const COMMON_WORDS = new Set(
  `a about above across act add after again against ago agree ah all allow almost alone along
already also alright although always am among an and another answer any anyone anything app are
area around as ask at away back bad be because become been before begin behind being believe
below best better between big bit black both box branch break bring bug build but button buy by
call came can cancel card care carry case cause change chat check child choose city clean clear
click close code come commit company complete config continue copy correct cost could count
course cover create cut daily data date day deal dear decide deep delete did different do doc
does done door down draft draw drive drop during each early easy eat edit eight either else end
enough enter error even evening ever every everyone everything exactly example expect face fact
fail fall family far fast feel few field figure file fill final find fine finish first fit five
fix folder follow food for force form forward found four free friend from front full fun further
future game gave general get girl give go goes gone good got great green ground group grow guess
had half hand happen happy hard has have he head hear heard help her here hers herself hey hi
hide high him himself his hold home hope hour house how however huge human hundred i idea if
important in include information inside instead interest into is issue it item its itself job
join just keep kept key kid kind knew know land large last late later lead learn least leave
left less let letter level lie life light like likely line link list listen little live local
log long look lose lot love low machine made main major make man many map mark matter may maybe
me mean measure meet member men merge message middle might mind mine minute miss mode model
moment money month more morning most mother mouth move movie much music must my myself name near
nearly need never new news next nice night nine no none nor north not note nothing now number
of off offer office often oh ok okay old on once one only onto open or order other others our
ours out outside over own page pair paper parent part party pass past pay people per perhaps
person phone photo pick picture piece place plan play please point poor possible post power pr
present press pretty price probably problem process product program project pull push put
quality question quick quickly quiet quite rate rather reach read ready real really reason
receive record red release remain remember remove repeat replace reply report request require
rest result return review right rise road rock role room rule run safe said same save saw say
school screen search season second see seem seen sell send sense sent serve server service set
seven several shall she short should show side sign simple simply since sing sir sister sit
site six size sleep slow small so social some someone something sometimes son soon sorry sort
sound source south space speak special spend stand star start state stay step still stop store
story street strong study stuff subject such suddenly suggest summer sun support sure surface
system table take talk tap task teach team tell ten term test text than thank thanks that the
their theirs them themselves then there these they thing think third this those though thought
thousand three through throughout thus time tiny to today together told tomorrow tonight too
took tool top total touch toward town trade tree trial trip trouble true try turn twelve twenty
two type uh um under understand unit until up update upon us use used user usually value various
version very video view visit voice wait walk wall want war watch water way we wear week weight
well went were west what whatever when where whether which while white who whole whom whose why
wide wife will win window wish with within without woman women wonder wood word work world
worry would write wrong wrote yeah year yellow yes yesterday yet you young your yours yourself`
    .split(/\s+/)
    .filter(Boolean),
);

function isCommonWord(word: string): boolean {
  const base = word.replace(/(n['’]t|['’](s|re|ve|ll|d|m))$/, "");
  return [
    word,
    base,
    base.replace(/s$/, ""),
    base.replace(/es$/, ""),
    base.replace(/ies$/, "y"),
    base.replace(/d$/, ""),
    base.replace(/ed$/, ""),
    base.replace(/ing$/, ""),
    base.replace(/ing$/, "e"),
    base.replace(/ly$/, ""),
  ].some((form) => COMMON_WORDS.has(form));
}

/** A name or odd word: not a number, path, URL, flag, identifier or everyday word. */
function isNameLike(word: string): boolean {
  if (!/\p{L}/u.test(word) || /^[\p{N}\p{Sc}]/u.test(word)) return false;
  if (/[\\/@_=<>|`]|^[-.~]|\.\p{L}/u.test(word)) return false;
  return !isCommonWord(word.toLowerCase());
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
      run = { heard: [], sent: [] };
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
 * The names the owner put in place of what was heard: up to `MAX_SWAPPED_WORDS` words, in a
 * message that otherwise keeps at least half of the dictation.
 */
export function findNameSwaps(
  heardText: string,
  sentText: string,
): Array<{ heard: string; sent: string }> {
  if (heardText === sentText) return [];
  const heard = toWords(heardText);
  const sent = toWords(sentText);
  if ((heard.length + 1) * (sent.length + 1) > MAX_DIFF_CELLS) return [];
  const { runs, kept } = diffWords(heard, sent);
  if (kept * 2 < heard.length) return [];
  // Words only added or only removed are not swaps.
  const swaps = runs.filter((run) => run.heard.length > 0 && run.sent.length > 0);
  const swapped = swaps.reduce((total, run) => total + run.heard.length, 0);
  if (swapped > MAX_SWAPPED_WORDS) return [];
  return swaps
    .filter(
      (run) =>
        run.sent.length <= MAX_SWAPPED_WORDS && run.sent.every((word) => isNameLike(word.text)),
    )
    .map((run) => ({
      heard: run.heard.map((word) => word.text).join(" "),
      sent: run.sent.map((word) => word.text).join(" "),
    }));
}

/** The daemon's word files and the candidates for them. One per daemon. */
export class VoiceTermsService {
  private readonly lastDictation = new Map<string, { text: string; at: number }>();
  private readonly store: VoiceTermsStore;
  private readonly file: string;
  private readonly trace: VoiceTraceStore | undefined;
  private readonly logger: pino.Logger;
  private readonly now: () => number;

  constructor(options: {
    store: VoiceTermsStore;
    paseoHome: string;
    trace?: VoiceTraceStore;
    logger: pino.Logger;
    now?: () => number;
  }) {
    this.store = options.store;
    this.file = join(options.paseoHome, "voice-terms", "candidates.jsonl");
    this.trace = options.trace;
    this.logger = options.logger;
    this.now = options.now ?? Date.now;
  }

  load(cwd: string | null): Promise<VoiceTerms> {
    return this.store.load(cwd);
  }

  /** The text a message-box dictation gave the chat's box. */
  noteDictation(agentId: string, text: string): void {
    this.lastDictation.set(agentId, { text, at: this.now() });
  }

  /** The owner sent a message to the chat. Never throws. */
  async noteSent(
    agentId: string,
    sentText: string,
    readCwd: () => Promise<string | null>,
  ): Promise<void> {
    const dictation = this.lastDictation.get(agentId);
    if (!dictation) return;
    this.lastDictation.delete(agentId);
    if (this.now() - dictation.at > DICTATION_KEPT_MS) return;
    try {
      const swaps = findNameSwaps(dictation.text, sentText);
      if (swaps.length === 0) return;
      const cwd = await readCwd();
      const { blocked, projectRoot } = await this.store.load(cwd);
      const trace = new VoiceTrace(this.trace, () => agentId);
      const lines: string[] = [];
      for (const { heard, sent } of swaps) {
        if (blocked.has(sent.toLowerCase())) continue;
        trace.event("terms.candidate", { heard, sent });
        const at = new Date(this.now()).toISOString();
        lines.push(`${JSON.stringify({ at, agentId, cwd, heard, sent, project: projectRoot })}\n`);
      }
      if (lines.length === 0) return;
      await mkdir(dirname(this.file), { recursive: true });
      await appendFile(this.file, lines.join(""));
    } catch (error) {
      this.logger.warn({ err: error, agentId }, "Could not note a voice word candidate");
    }
  }
}
