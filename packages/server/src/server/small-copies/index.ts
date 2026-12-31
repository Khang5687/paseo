import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type pino from "pino";
import { ffmpegPieceMaker, PIECE_SECONDS, type PieceMaker, type PieceRun } from "./ffmpeg.js";

const MAX_FOLDER_BYTES = 1024 ** 3;
const MAX_MEMORY_BYTES = 1024 ** 3;
const CHECK_MS = 100;
/** Five minutes. A run ends by itself, so none outlives a daemon that crashed for long. */
const MAX_RUN_PIECES = 150;
/** A piece the running process reaches sooner is not worth a new process, which needs about this. */
const NEW_RUN_MS = 2000;
/** Some players ask for the next few pieces at once. */
const PIECES_ASKED_AT_ONCE = 3;
const UNWATCHED_MS = 30_000;
const PIECE_TIMEOUT_MS = 25_000;
const MAX_REMEMBERED = 200;

export interface CopySource {
  /** Resolved, and allowed for whoever asks. */
  file: string;
  revision: string;
  size: number;
}

export interface CopyDescription {
  durationSeconds: number;
}

/** Another viewing took the only process, so this one has no more pieces to come. */
export class SmallCopyTakenError extends Error {
  constructor() {
    super("The host makes a small copy for another viewing now.");
    this.name = "SmallCopyTakenError";
  }
}

/** The player jumped elsewhere while this piece was not made yet. */
export class SmallCopyOvertakenError extends Error {
  constructor() {
    super("The player asked for another part of the video since.");
    this.name = "SmallCopyOvertakenError";
  }
}

export interface SmallCopiesOptions {
  paseoHome: string;
  logger: pino.Logger;
  maker?: PieceMaker;
  maxFolderBytes?: number;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

interface ActiveRun {
  key: string;
  viewing: string;
  /** Which request it was started for. */
  request: number;
  process: PieceRun;
  startedAt: number;
  first: number;
  /** The pieces from `first` up to this one are whole. */
  next: number;
  lastAskedAt: number;
  over: boolean;
}

/**
 * Small copies of videos for slow links, cut into pieces that a player asks for one by one. One
 * ffmpeg process makes pieces for the whole host: the newest viewing has it, and it ends when
 * nobody asks any more. Pieces stay in a folder of limited size.
 */
export class SmallCopies {
  private readonly folder: string;
  private readonly maker: PieceMaker;
  private readonly maxFolderBytes: number;
  private readonly now: () => number;
  private readonly wait: (ms: number) => Promise<void>;
  private readonly descriptions = new Map<string, Promise<CopyDescription | null>>();
  /** Viewings that lost the process to a newer one. */
  private readonly passed = new Set<string>();
  private run: ActiveRun | null = null;
  private requests = 0;
  /** Runs start and end one after another. */
  private switching: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(private readonly options: SmallCopiesOptions) {
    this.folder = path.join(options.paseoHome, "cache", "small-copies");
    this.maker = options.maker ?? ffmpegPieceMaker;
    this.maxFolderBytes = options.maxFolderBytes ?? MAX_FOLDER_BYTES;
    this.now = options.now ?? Date.now;
    this.wait = options.wait ?? sleep;
  }

  /** Null when the video gets no copy: no ffmpeg here, or the original is small enough. */
  describe(source: CopySource): Promise<CopyDescription | null> {
    const key = copyKey(source);
    const known = this.descriptions.get(key);
    if (known) return known;
    const description = this.maker.probe(source.file, source.size).catch((error) => {
      this.options.logger.warn({ err: error }, "Could not read a video for its small copy");
      return null;
    });
    this.descriptions.set(key, description);
    // ffmpeg may be installed later.
    void description.then((found) => found ?? this.descriptions.delete(key));
    forgetOldest(this.descriptions, MAX_REMEMBERED);
    return description;
  }

  /**
   * One piece, made now if it has to be. `viewing` is one opened player. Rejects with
   * `SmallCopyTakenError` when a newer one has the process, and with `SmallCopyOvertakenError` when
   * the same one has jumped away since.
   */
  async readPiece(source: CopySource, index: number, viewing: string): Promise<Buffer> {
    this.requests += 1;
    const request = this.requests;
    const description = await this.describe(source);
    if (!description || index * PIECE_SECONDS >= description.durationSeconds) {
      throw new Error("There is no such piece.");
    }
    const key = copyKey(source);
    const file = this.pieceFile(key, index);
    const deadline = this.now() + PIECE_TIMEOUT_MS;
    for (;;) {
      if (this.run?.key === key) this.run.lastAskedAt = this.now();
      const bytes = await readIfThere(file);
      if (bytes) return bytes;
      if (this.now() > deadline) throw new Error("The host took too long to make this piece.");
      if (!this.isComing(key, index)) {
        const last = Math.ceil(description.durationSeconds / PIECE_SECONDS);
        await this.exclusively(() => this.start({ source, key, index, last, viewing, request }));
      }
      await this.wait(CHECK_MS);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.exclusively(() => this.stop());
  }

  private pieceFile(key: string, index: number): string {
    return path.join(this.folder, key, `${index}.ts`);
  }

  private isComing(key: string, index: number): boolean {
    const { run } = this;
    if (run?.key !== key || run.over || index < run.next) return false;
    if (index < run.next + PIECES_ASKED_AT_ONCE) return true;
    const msPerPiece = (this.now() - run.startedAt) / (run.next - run.first);
    return (index - run.next) * msPerPiece < NEW_RUN_MS;
  }

  private async start(wanted: {
    source: CopySource;
    key: string;
    index: number;
    last: number;
    viewing: string;
    request: number;
  }): Promise<void> {
    const { source, key, index, last, viewing, request } = wanted;
    if (this.closed) throw new Error("The daemon is stopping.");
    // Somebody else who waited here may have started what this one needs.
    if (this.isComing(key, index) || (await exists(this.pieceFile(key, index)))) return;
    const { run } = this;
    // Else the two would end each other's process again and again.
    if (run && !run.over && run.viewing === viewing && run.request > request) {
      throw new SmallCopyOvertakenError();
    }
    if (run && !run.over && run.viewing !== viewing) {
      if (this.passed.has(viewing)) throw new SmallCopyTakenError();
      this.passed.add(run.viewing);
      forgetOldest(this.passed, MAX_REMEMBERED);
    }
    if (run?.over && run.key === key && run.first === index && run.next === index) {
      throw new Error("The host could not make this piece.");
    }
    this.passed.delete(viewing);
    await this.stop();
    const folder = path.join(this.folder, key);
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    await this.trimFolder();
    let end = index + 1;
    while (end < Math.min(last, index + MAX_RUN_PIECES)) {
      if (await exists(this.pieceFile(key, end))) break;
      end += 1;
    }
    const process = await this.maker.run({
      file: source.file,
      folder,
      first: index,
      count: end - index,
      isLast: end === last,
    });
    const started: ActiveRun = {
      key,
      viewing,
      request,
      process,
      startedAt: this.now(),
      first: index,
      next: index,
      lastAskedAt: this.now(),
      over: false,
    };
    this.run = started;
    void this.watch(started);
  }

  /** Follows how far the process is, and ends it when nobody watches or it grows too big. */
  private async watch(run: ActiveRun): Promise<void> {
    let exit: { code: number | null } | null = null;
    const noteExit = async () => {
      exit = { code: await run.process.ended };
    };
    void noteExit();
    while (this.run === run) {
      // Asked before the files, so none that came just before the end is missed.
      const over = exit as { code: number | null } | null;
      while (await exists(this.pieceFile(run.key, run.next))) run.next += 1;
      if (over) {
        run.over = true;
        if (over.code !== 0) {
          this.options.logger.warn({ ...over, piece: run.next }, "A small copy ended early");
        }
        return;
      }
      const unwatched = this.now() - run.lastAskedAt > UNWATCHED_MS;
      if (unwatched || (await usesTooMuchMemory(run.process.pid))) {
        await this.exclusively(async () => {
          if (this.run === run) await this.stop();
        });
        return;
      }
      await this.wait(CHECK_MS);
    }
  }

  private async stop(): Promise<void> {
    const { run } = this;
    this.run = null;
    if (!run || run.over) return;
    run.over = true;
    run.process.kill();
    await run.process.ended;
  }

  private exclusively<T>(work: () => Promise<T>): Promise<T> {
    const result = this.switching.then(work);
    this.switching = result.catch(() => undefined);
    return result;
  }

  /** Drops the oldest pieces until a whole new run fits too. */
  private async trimFolder(): Promise<void> {
    const pieces: { file: string; bytes: number; madeAt: number }[] = [];
    for (const name of await fs.readdir(this.folder)) {
      if (!/^[0-9a-f]{32}$/.test(name)) continue;
      const folder = path.join(this.folder, name);
      for (const piece of await fs.readdir(folder)) {
        const file = path.join(folder, piece);
        const stat = await statOrNull(file);
        if (stat?.isFile()) pieces.push({ file, bytes: stat.size, madeAt: stat.mtimeMs });
      }
    }
    let bytes = pieces.reduce((sum, piece) => sum + piece.bytes, 0);
    const left = this.maxFolderBytes - this.maker.maxPieceBytes * MAX_RUN_PIECES;
    for (const piece of pieces.toSorted((a, b) => a.madeAt - b.madeAt)) {
      if (bytes <= left) return;
      await fs.rm(piece.file, { force: true });
      bytes -= piece.bytes;
    }
  }
}

function copyKey({ file, revision }: CopySource): string {
  return createHash("sha256").update(`${file}\0${revision}`).digest("hex").slice(0, 32);
}

function forgetOldest(remembered: Map<string, unknown> | Set<string>, max: number): void {
  for (const key of remembered.keys()) {
    if (remembered.size <= max) return;
    remembered.delete(key);
  }
}

async function readIfThere(file: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function statOrNull(file: string) {
  return fs.stat(file).catch(() => null);
}

async function exists(file: string): Promise<boolean> {
  return (await statOrNull(file)) !== null;
}

/** Linux only; elsewhere the limit on the size of the picture has to do. */
async function usesTooMuchMemory(pid: number | null): Promise<boolean> {
  if (process.platform !== "linux" || pid === null) return false;
  const status = await fs.readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
  return Number(/^VmRSS:\s+(\d+) kB$/m.exec(status)?.[1] ?? 0) * 1024 > MAX_MEMORY_BYTES;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
