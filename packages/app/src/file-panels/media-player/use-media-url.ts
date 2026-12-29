import { PluginFileDeletedError, type PluginFile } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CopyPieces } from "@/media-stream/copy-pieces";
import { MEDIA_PREVIEW_MAX_BYTES } from "../catalog";
import type { FileMedia, SmallCopy } from "../file/handle";
import { QualityChoice, type Quality, type QualityMode, type QualityState } from "./quality";
import type { MediaMoment } from "./types";

export type MediaUrlState =
  | { status: "loading" }
  | { status: "ready"; url: string; pieces?: CopyPieces }
  | { status: "unplayable" }
  | { status: "error"; error: Error };

/** Below this a link may be too slow for a phone's own videos, so ask for a small copy first. */
const SLOW_LINK = 30_000_000;
const SMALL_COPY_WAIT_MS = 1000;

/**
 * What a player plays the file from, replaced when the file changes on disk, its stream breaks or
 * the quality changes. It streams the file where the host and this device can, and else reads all
 * of it first.
 *
 * A broken stream is opened anew once, and again only after it played on or the host came back:
 * a file the device cannot play would otherwise load without end.
 */
export function useMediaUrl(input: {
  file: PluginFile;
  source: FileMedia;
  moment: MediaMoment;
  connected: boolean;
}): {
  media: MediaUrlState;
  reportUnplayable(url: string): void;
  /** Null when the file has one quality only. */
  quality: QualityState | null;
  chooseQuality(mode: QualityMode): void;
} {
  const { file, source, moment, connected } = input;
  const [media, setMedia] = useState<MediaUrlState>({ status: "loading" });
  const [quality, setQuality] = useState<QualityState | null>(null);
  const reopen = useRef<(url: string) => boolean>(() => false);
  const choose = useRef<(mode: QualityMode) => void>(() => {});
  const handleConnected = useRef(() => {});
  const isConnected = useRef(connected);

  useEffect(() => {
    let generation = 0;
    let version = 0;
    let active = true;
    let releaseStream: (() => void) | null = null;
    let streamUrl: string | null = null;
    let reopenedAt: number | null = null;
    let broken = false;
    let opened: Quality | null = null;
    let smallCopy: SmallCopy | null = null;
    let stopMeasuring = () => {};

    const choice = new QualityChoice((state) => {
      setQuality(state);
      if (opened === null || opened === choice.playing) return;
      reopenedAt = null;
      void load();
    });

    const open = async (): Promise<{ next: MediaUrlState; release: (() => void) | null }> => {
      if (smallCopy && choice.playing === "small") {
        const { url, pieces, release } = await smallCopy.open(() => choice.giveUpSmall());
        return { next: { status: "ready", url, pieces }, release };
      }
      // Without a worker or a socket on the device the file can still be read whole.
      const stream = await source.openStream().catch(() => null);
      if (stream) return { next: { status: "ready", url: stream.url }, release: stream.release };
      if (file.size > MEDIA_PREVIEW_MAX_BYTES) {
        return { next: { status: "unplayable" }, release: null };
      }
      return { next: { status: "ready", url: await file.url() }, release: null };
    };

    const load = async () => {
      const current = ++generation;
      opened = choice.playing;
      let result: Awaited<ReturnType<typeof open>>;
      try {
        result = await open();
      } catch (error) {
        if (!active || current !== generation) return;
        if (opened === "small") {
          choice.giveUpSmall();
          return;
        }
        const failure = error instanceof Error ? error : new Error(String(error));
        result = { next: { status: "error", error: failure }, release: null };
      }
      const { next, release } = result;
      if (!active || current !== generation) {
        release?.();
        return;
      }
      releaseStream?.();
      releaseStream = release;
      broken = false;
      streamUrl = release && next.status === "ready" ? next.url : null;
      setMedia(next);
    };

    const findSmallCopy = async () => {
      const current = version;
      const found = await source.findSmallCopy().catch(() => null);
      if (!active || current !== version) return;
      stopMeasuring();
      smallCopy = found;
      const speed = () => found?.pace.speed() ?? null;
      stopMeasuring = found?.pace.subscribe(() => choice.linkMeasured(speed())) ?? stopMeasuring;
      choice.offer(found?.originalSpeed ?? null, speed());
    };

    const start = async () => {
      const current = ++version;
      generation += 1;
      opened = null;
      smallCopy = null;
      const found = findSmallCopy();
      if ((source.linkSpeed() ?? Infinity) < SLOW_LINK) {
        await Promise.race([
          found,
          new Promise((resolve) => setTimeout(resolve, SMALL_COPY_WAIT_MS)),
        ]);
      }
      if (active && current === version) await load();
    };

    reopen.current = (url) => {
      if (url !== streamUrl) return false;
      broken = moment.time === reopenedAt;
      if (broken && opened === "small" && isConnected.current) {
        choice.giveUpSmall();
        return true;
      }
      if (broken) return false;
      reopenedAt = moment.time;
      void load();
      return true;
    };
    choose.current = (mode) => choice.choose(mode, smallCopy?.pace.speed() ?? null);
    handleConnected.current = () => {
      reopenedAt = null;
      if (broken) void load();
    };
    setMedia({ status: "loading" });
    setQuality(null);
    void start();
    const unwatch = file.watch((event) => {
      if (event.type === "changed") {
        void start();
        return;
      }
      version += 1;
      generation += 1;
      setMedia({ status: "error", error: new PluginFileDeletedError() });
    });
    return () => {
      active = false;
      unwatch();
      stopMeasuring();
      releaseStream?.();
    };
  }, [file, moment, source]);

  useEffect(() => {
    isConnected.current = connected;
    if (connected) handleConnected.current();
  }, [connected]);

  const reportUnplayable = useCallback((url: string) => {
    if (reopen.current(url)) return;
    setMedia((current) =>
      current.status === "ready" && current.url === url ? { status: "unplayable" } : current,
    );
  }, []);
  const chooseQuality = useCallback((mode: QualityMode) => choose.current(mode), []);
  return { media, reportUnplayable, quality, chooseQuality };
}
