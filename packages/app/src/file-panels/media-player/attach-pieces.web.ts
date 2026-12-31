import type {
  HlsConfig,
  Loader,
  LoaderCallbacks,
  LoaderConfiguration,
  LoaderContext,
  LoaderStats,
} from "hls.js/light";
import { formatPieceList, PIECE_LIST_NAME, type CopyPieces } from "@/media-stream/copy-pieces";

/** hls.js resolves the pieces against an address, though it never asks the network for one. */
const BASE = "https://pieces.invalid/";
const BUFFER_AHEAD_SECONDS = 20;
const BUFFER_BEHIND_SECONDS = 30;

/** Plays pieces the page has in a player that takes only one address. Returns how to stop. */
export function attachPieces(
  element: HTMLMediaElement,
  input: { pieces: CopyPieces; startAt: number; onError(): void },
): () => void {
  const { pieces, startAt, onError } = input;
  let detach = () => {};
  let active = true;
  // What played before closes with its address.
  element.removeAttribute("src");
  element.load();
  const attach = async () => {
    // Loaded late: most people never play a small copy, and it is 120 KB.
    const { default: Hls } = await import("hls.js/light");
    if (!active) return;
    if (!Hls.isSupported()) throw new Error("This browser cannot play pieces.");
    const hls = new Hls({
      loader: createPieceLoader(pieces),
      enableWorker: false,
      startPosition: startAt,
      maxBufferLength: BUFFER_AHEAD_SECONDS,
      maxMaxBufferLength: BUFFER_AHEAD_SECONDS,
      backBufferLength: BUFFER_BEHIND_SECONDS,
      // The pieces are asked for again where they are read.
      fragLoadPolicy: ONE_TRY,
    });
    hls.on(Hls.Events.ERROR, (_event, { fatal }) => {
      if (fatal) onError();
    });
    hls.loadSource(`${BASE}${PIECE_LIST_NAME}`);
    hls.attachMedia(element);
    detach = () => hls.destroy();
  };
  attach().catch(() => {
    if (active) onError();
  });
  return () => {
    active = false;
    detach();
  };
}

const ONE_TRY: HlsConfig["fragLoadPolicy"] = {
  default: {
    maxTimeToFirstByteMs: Infinity,
    maxLoadTimeMs: Infinity,
    timeoutRetry: null,
    errorRetry: null,
  },
};

function createPieceLoader(pieces: CopyPieces) {
  return class PieceLoader implements Loader<LoaderContext> {
    context: LoaderContext | null = null;
    readonly stats: LoaderStats = {
      aborted: false,
      loaded: 0,
      retry: 0,
      total: 0,
      chunkCount: 0,
      bwEstimate: 0,
      loading: { start: 0, first: 0, end: 0 },
      parsing: { start: 0, end: 0 },
      buffering: { start: 0, first: 0, end: 0 },
    };
    private over = false;

    load(
      context: LoaderContext,
      _config: LoaderConfiguration,
      callbacks: LoaderCallbacks<LoaderContext>,
    ): void {
      void this.answer(context, callbacks);
    }

    abort(): void {
      this.over = true;
      this.stats.aborted = true;
    }

    destroy(): void {
      this.over = true;
    }

    private async answer(
      context: LoaderContext,
      callbacks: LoaderCallbacks<LoaderContext>,
    ): Promise<void> {
      this.context = context;
      const { stats } = this;
      const { url } = context;
      stats.loading.start = performance.now();
      let data: string | ArrayBuffer;
      try {
        data = await this.read(url.slice(BASE.length));
      } catch (error) {
        if (!this.over) callbacks.onError({ code: 0, text: String(error) }, context, null, stats);
        return;
      }
      if (this.over) return;
      stats.loading.first = stats.loading.end = performance.now();
      stats.loaded = stats.total = typeof data === "string" ? data.length : data.byteLength;
      callbacks.onSuccess({ url, data, code: 200 }, stats, context, null);
    }

    private async read(name: string): Promise<string | ArrayBuffer> {
      if (name === PIECE_LIST_NAME) return formatPieceList(pieces.durationSeconds);
      const piece = await pieces.readPiece(Number.parseInt(name, 10));
      // hls.js may hand its bytes on, and the page keeps these for a jump back.
      return piece.slice().buffer;
    }
  };
}
