import { PluginFileDeletedError, type PluginFile } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { MEDIA_PREVIEW_MAX_BYTES } from "../catalog";
import type { OpenFileStream } from "../file/handle";
import type { MediaMoment } from "./types";

export type MediaUrlState =
  | { status: "loading" }
  | { status: "ready"; url: string }
  | { status: "unplayable" }
  | { status: "error"; error: Error };

/**
 * The URL a player plays the file from, replaced when the file changes on disk or its stream
 * breaks. It streams the file where the host and this device can, and else reads all of it first.
 *
 * A broken stream is opened anew once, and again only after it played on or the host came back:
 * a file the device cannot play would otherwise load without end.
 */
export function useMediaUrl(input: {
  file: PluginFile;
  openStream: OpenFileStream;
  moment: MediaMoment;
  connected: boolean;
}): { media: MediaUrlState; reportUnplayable(url: string): void } {
  const { file, openStream, moment, connected } = input;
  const [media, setMedia] = useState<MediaUrlState>({ status: "loading" });
  const reopen = useRef<(url: string) => boolean>(() => false);
  const handleConnected = useRef(() => {});

  useEffect(() => {
    let generation = 0;
    let active = true;
    let releaseStream: (() => void) | null = null;
    let streamUrl: string | null = null;
    let reopenedAt: number | null = null;
    let broken = false;

    const load = async () => {
      const current = ++generation;
      let release: (() => void) | null = null;
      let next: MediaUrlState;
      try {
        // Without a worker or a socket on the device the file can still be read whole.
        const stream = await openStream().catch(() => null);
        if (stream) {
          release = stream.release;
          next = { status: "ready", url: stream.url };
        } else if (file.size > MEDIA_PREVIEW_MAX_BYTES) {
          next = { status: "unplayable" };
        } else {
          next = { status: "ready", url: await file.url() };
        }
      } catch (error) {
        next = {
          status: "error",
          error: error instanceof Error ? error : new Error(String(error)),
        };
      }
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

    reopen.current = (url) => {
      if (url !== streamUrl) return false;
      broken = moment.time === reopenedAt;
      if (broken) return false;
      reopenedAt = moment.time;
      void load();
      return true;
    };
    handleConnected.current = () => {
      reopenedAt = null;
      if (broken) void load();
    };
    setMedia({ status: "loading" });
    void load();
    const unwatch = file.watch((event) => {
      if (event.type === "changed") {
        void load();
        return;
      }
      generation += 1;
      setMedia({ status: "error", error: new PluginFileDeletedError() });
    });
    return () => {
      active = false;
      unwatch();
      releaseStream?.();
    };
  }, [file, moment, openStream]);

  useEffect(() => {
    if (connected) handleConnected.current();
  }, [connected]);

  const reportUnplayable = useCallback((url: string) => {
    if (reopen.current(url)) return;
    setMedia((current) =>
      current.status === "ready" && current.url === url ? { status: "unplayable" } : current,
    );
  }, []);
  return { media, reportUnplayable };
}
