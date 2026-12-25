import {
  DiffOpcode,
  materializeDiffFile,
  type DiffBegin,
  type DiffFrame,
} from "@getpaseo/protocol/binary-frames/diff";
import type { ParsedDiffFile } from "@getpaseo/protocol/messages";
import type { DiffEntry, DiffState } from "./index.js";

/**
 * Owns revision assembly. End, rather than a local body count, commits the snapshot. Until the
 * first commit the files are published as they arrive; a later revision stays private to its End.
 * A stream of the first screen only never commits: each revision is published as the start of a load.
 */
export class DiffStream {
  private pending: {
    begin: DiffBegin;
    announced: DiffEntry[];
    files: Map<string, ParsedDiffFile>;
  } | null = null;
  private committed: Extract<DiffState, { phase: "ready" }> | null = null;
  /** The lines of the last revision that ended, for a stream of the first screen only. */
  private kept = new Map<string, ParsedDiffFile>();
  constructor(
    private publish: (state: DiffState) => void,
    private firstScreenOnly = false,
  ) {}
  receive(frame: DiffFrame): void {
    if (frame.opcode === DiffOpcode.Begin) return this.begin(frame);
    const pending = this.pending;
    if (!pending || frame.revision !== pending.begin.revision) return;
    if (frame.opcode === DiffOpcode.Bodies) {
      for (const body of frame.files) {
        if (pending.files.has(body.path)) throw new Error("Duplicate diff body");
        const entry = pending.begin.entries.find((candidate) => candidate.path === body.path);
        if (!entry?.body) throw new Error("Unexpected diff body");
        pending.files.set(body.path, materializeDiffFile(entry, body, false));
      }
      this.publishArrivals();
      return;
    }
    if (this.firstScreenOnly && !frame.error) {
      // A file that grew too large to send is listed without a body, like one that did not change.
      const dropped = frame.omitted.filter((path) => pending.files.delete(path));
      this.kept = pending.files;
      if (dropped.length > 0) this.publishArrivals();
      return;
    }
    this.pending = null;
    if (frame.error) {
      this.committed = null;
      this.kept = new Map();
      this.publish({ phase: "error", revision: frame.revision, error: frame.error });
      return;
    }
    const previous = new Map(this.committed?.files.map((file) => [file.path, file]));
    const omitted = new Set(frame.omitted);
    for (const path of omitted)
      if (!pending.begin.entries.some((entry) => entry.path === path))
        throw new Error("Unknown omitted diff path");
    const files = pending.begin.entries.map((entry) => {
      const old = previous.get(entry.path);
      const arrived = omitted.has(entry.path) ? undefined : pending.files.get(entry.path);
      if (entry.content === "text" && !omitted.has(entry.path) && entry.body && !arrived)
        throw new Error(`Missing diff body: ${entry.path}`);
      if (
        entry.content === "text" &&
        !entry.body &&
        !omitted.has(entry.path) &&
        (!old || pending.begin.baseRevision === 0)
      )
        throw new Error(`Missing inherited diff: ${entry.path}`);
      let file = arrived ?? materializeDiffFile(entry, null, omitted.has(entry.path));
      if (entry.content === "text" && !entry.body && !omitted.has(entry.path) && old)
        file = { ...file, hunks: old.hunks, status: old.status };
      return old && sameFile(old, file) ? old : file;
    });
    const { revision, baseSha, headSha, mergeBaseSha } = pending.begin;
    this.committed = {
      phase: "ready",
      revision,
      resolved: { baseSha, headSha, mergeBaseSha },
      files,
      diffTooLarge: frame.diffTooLarge,
    };
    this.publish(this.committed);
  }
  private begin(frame: DiffBegin): void {
    if (
      !this.firstScreenOnly &&
      frame.baseRevision !== 0 &&
      frame.baseRevision !== this.committed?.revision
    )
      throw new Error("Unknown diff base revision");
    if (new Set(frame.entries.map((entry) => entry.path)).size !== frame.entries.length)
      throw new Error("Duplicate diff entry");
    this.pending = {
      begin: frame,
      announced: frame.entries.map(({ body: _body, ...entry }) => entry),
      files: this.firstScreenOnly ? this.unchangedFiles(frame) : new Map(),
    };
    this.publishArrivals();
  }
  /** A text entry without a body is as it was in the revision before; any other has no lines. */
  private unchangedFiles(begin: DiffBegin): Map<string, ParsedDiffFile> {
    const files = new Map<string, ParsedDiffFile>();
    for (const entry of begin.entries) {
      const isUnchanged = entry.content === "text" && !entry.body;
      const file = isUnchanged ? this.kept.get(entry.path) : undefined;
      if (file) files.set(entry.path, file);
    }
    return files;
  }
  private publishArrivals(): void {
    if (this.committed || !this.pending) return;
    this.publish({
      phase: "loading",
      revision: this.pending.begin.revision,
      entries: this.pending.announced,
      files: [...this.pending.files.values()],
    });
  }
}
function sameFile(a: ParsedDiffFile, b: ParsedDiffFile): boolean {
  if (
    a.path !== b.path ||
    a.oldPath !== b.oldPath ||
    a.isNew !== b.isNew ||
    a.isDeleted !== b.isDeleted ||
    a.additions !== b.additions ||
    a.deletions !== b.deletions ||
    a.status !== b.status
  )
    return false;
  if (a.hunks === b.hunks) return true;
  return JSON.stringify(a.hunks) === JSON.stringify(b.hunks);
}
