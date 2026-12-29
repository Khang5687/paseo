// @vitest-environment jsdom

import type { PluginFile } from "@getpaseo/plugin/client";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { FileMedia, SmallCopy } from "../file/handle";
import type { MediaMoment } from "./types";
import { useMediaUrl } from "./use-media-url";

/** A video of 10 Mbit/s on another host. */
function createVideo(link: { speedMbit: number | null; offers?: boolean }) {
  let count = 0;
  let speed = link.speedMbit;
  let measured = () => {};
  let change = () => {};
  const open = new Set<string>();
  const openUrl = (name: string) => {
    count += 1;
    const url = `${name}/${count}`;
    open.add(url);
    return { url, release: () => void open.delete(url) };
  };
  let refuse = () => {};
  const copy: SmallCopy = {
    originalSpeed: 10_000_000,
    pace: {
      speed: () => speed && speed * 1_000_000,
      subscribe(listener) {
        measured = listener;
        return () => {};
      },
    },
    async open(onRefused) {
      refuse = onRefused;
      return openUrl("small");
    },
  };
  const source: FileMedia = {
    linkSpeed: () => speed && speed * 1_000_000,
    openStream: async () => openUrl("full"),
    findSmallCopy: async () => (link.offers === false ? null : copy),
  };
  const file = {
    size: 1000,
    watch(listener: (event: { type: "changed" }) => void) {
      change = () => listener({ type: "changed" });
      return () => {};
    },
  } as unknown as PluginFile;
  const moment: MediaMoment = { file: null, time: 0, playing: false };
  const { result, rerender } = renderHook(
    (props: { connected: boolean }) => useMediaUrl({ file, source, moment, ...props }),
    { initialProps: { connected: true } },
  );
  const url = () => (result.current.media.status === "ready" ? result.current.media.url : null);
  return {
    result,
    open,
    moment,
    url,
    plays: (expected: string) => waitFor(() => expect(url()).toBe(expected)),
    measure(mbit: number) {
      speed = mbit;
      act(measured);
    },
    refuse: () => act(() => refuse()),
    change: () => act(() => change()),
    fail: () => act(() => result.current.reportUnplayable(url()!)),
    setConnected: (connected: boolean) => rerender({ connected }),
  };
}

describe("useMediaUrl", () => {
  it("starts with the small copy on a slow link, without opening the original first", async () => {
    const video = createVideo({ speedMbit: 2 });
    await video.plays("small/1");
    expect(video.result.current.quality).toEqual({ mode: "auto", playing: "small" });
  });

  it("changes to the small copy when the link turns out slow, and closes the original", async () => {
    const video = createVideo({ speedMbit: null });
    await video.plays("full/1");
    video.measure(2);
    await video.plays("small/2");
    expect([...video.open]).toEqual(["small/2"]);
  });

  it("goes on with the original when the host stops making the small copy", async () => {
    const video = createVideo({ speedMbit: 2 });
    await video.plays("small/1");
    video.refuse();
    await video.plays("full/2");
    expect(video.result.current.quality).toEqual({ mode: "auto", playing: "full" });
  });

  it("goes on with the original when this device cannot play the small copy", async () => {
    const video = createVideo({ speedMbit: 2 });
    await video.plays("small/1");
    video.fail();
    await video.plays("small/2");
    video.fail();
    await video.plays("full/3");
  });

  it("keeps the small copy when the connection was lost for long", async () => {
    const video = createVideo({ speedMbit: 2 });
    await video.plays("small/1");
    video.setConnected(false);
    video.fail();
    await video.plays("small/2");
    video.fail();
    expect(video.result.current.media.status).toBe("unplayable");
    video.setConnected(true);
    await video.plays("small/3");
  });

  it("plays what the user chooses, also after the file changed", async () => {
    const video = createVideo({ speedMbit: 2 });
    await video.plays("small/1");
    act(() => video.result.current.chooseQuality("full"));
    await video.plays("full/2");
    video.change();
    await video.plays("full/3");
    expect(video.result.current.quality).toEqual({ mode: "full", playing: "full" });
  });

  it("offers no choice for a file without a small copy", async () => {
    const video = createVideo({ speedMbit: 2, offers: false });
    await video.plays("full/1");
    expect(video.result.current.quality).toBeNull();
  });
});
