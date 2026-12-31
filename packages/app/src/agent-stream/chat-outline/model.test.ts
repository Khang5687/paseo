import {
  array,
  assert as assertProperty,
  integer,
  nat,
  property,
  record,
  string,
  uniqueArray,
} from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { StreamItem } from "@/types/stream";
import {
  findCurrentMessage,
  listOutlineMessages,
  readLoadedPrompts,
  readOutlineText,
  resolveListOffset,
} from "./messages";
import { keepPromptIndex, PromptIndex } from "./prompt-index";
import {
  moveScrub,
  placeScrubTrack,
  positionAtOffset,
  scrubOffset,
  scrubPosition,
  type ScrubAnchor,
  type ScrubTrack,
} from "./scrub";
import {
  CHAT_OUTLINE_MAX_TICKS,
  computeOutlineListPopoverPosition,
  computeOutlineListScrollTop,
  computeOutlineListVirtualSlice,
  createActivePromptPublisher,
  isLongChatOutline,
  isTouchOutlinePress,
  OUTLINE_MAGNIFY_RADIUS,
  promptTickMagnification,
  resolveActiveChatOutlineTick,
  resolveActivePromptSeq,
  resolveChatOutlineTickRange,
  resolveOutlineListCenterIndex,
  resolveTickRepresentativePromptIndex,
  resolveWheelScrollDeltaY,
  shouldAcceptPromptIndexEpoch,
  type ChatOutlinePrompt,
} from "./model";

describe("chat outline prompt index epoch", () => {
  it("accepts only the authoritative timeline epoch", () => {
    expect(shouldAcceptPromptIndexEpoch("epoch-2", "epoch-2")).toBe(true);
    expect(shouldAcceptPromptIndexEpoch("epoch-2", "epoch-1")).toBe(false);
  });
});

function prompt(seq: number): ChatOutlinePrompt {
  return { seq, timestamp: new Date(seq).toISOString(), preview: `prompt ${seq}` };
}

describe("promptTickMagnification", () => {
  it("peaks under the pointer and decays to nothing at the radius", () => {
    expect(promptTickMagnification(0)).toBe(1);
    expect(promptTickMagnification(OUTLINE_MAGNIFY_RADIUS)).toBe(0);
    expect(promptTickMagnification(OUTLINE_MAGNIFY_RADIUS + 10)).toBe(0);
  });

  it("falls off monotonically and symmetrically around the pointer", () => {
    const above = [0, 1, 2, 3].map((distance) => promptTickMagnification(distance));
    const below = [0, -1, -2, -3].map((distance) => promptTickMagnification(distance));

    expect(above).toEqual(below);
    expect(above).toEqual([...above].sort((left, right) => right - left));
  });
});

describe("resolveActivePromptSeq", () => {
  const prompts = [prompt(2), prompt(9), prompt(20)];

  it("marks the prompt whose turn the reading position sits in", () => {
    expect(resolveActivePromptSeq(prompts, 9)).toBe(9);
    expect(resolveActivePromptSeq(prompts, 14)).toBe(9);
    expect(resolveActivePromptSeq(prompts, 20)).toBe(20);
    expect(resolveActivePromptSeq(prompts, 99)).toBe(20);
  });

  it("marks nothing above the first prompt or without a reading position", () => {
    expect(resolveActivePromptSeq(prompts, 1)).toBeNull();
    expect(resolveActivePromptSeq(prompts, null)).toBeNull();
    expect(resolveActivePromptSeq([], 42)).toBeNull();
  });
});

describe("createActivePromptPublisher", () => {
  it("notifies subscribers only when the active prompt changes", () => {
    const publisher = createActivePromptPublisher();
    let notifications = 0;
    const unsubscribe = publisher.subscribe(() => {
      notifications += 1;
    });

    publisher.publish(9);
    publisher.publish(9);
    publisher.publish(20);
    unsubscribe();
    publisher.publish(null);

    expect(notifications).toBe(2);
    expect(publisher.getActiveSeq()).toBeNull();
  });
});

describe("long chat outline threshold and tick mapping", () => {
  it("switches to the 24-tick outline only above 24 prompts", () => {
    expect(CHAT_OUTLINE_MAX_TICKS).toBe(24);
    expect(isLongChatOutline(2)).toBe(false);
    expect(isLongChatOutline(24)).toBe(false);
    expect(isLongChatOutline(25)).toBe(true);
    expect(isLongChatOutline(150)).toBe(true);
  });

  it("partitions prompts across 24 ticks with zero gaps or overlaps", () => {
    for (const totalPrompts of [25, 40, 150, 500]) {
      const ranges = Array.from({ length: CHAT_OUTLINE_MAX_TICKS }, (_, tickIndex) =>
        resolveChatOutlineTickRange(tickIndex, totalPrompts),
      );
      expect(ranges[0]?.start).toBe(0);
      expect(ranges[ranges.length - 1]?.end).toBe(totalPrompts);
      for (let tickIndex = 0; tickIndex < ranges.length; tickIndex += 1) {
        const range = ranges[tickIndex]!;
        expect(range.end).toBeGreaterThan(range.start);
        if (tickIndex > 0) {
          expect(range.start).toBe(ranges[tickIndex - 1]!.end);
        }
      }
    }

    // Check exact tick 6 of 24 (index 5) at 150 prompts: [31, 37) => 1-based prompts 32..37
    expect(resolveChatOutlineTickRange(5, 150)).toEqual({
      tickIndex: 5,
      start: 31,
      end: 37,
    });
  });

  it("maps every active prompt index to its enclosing tick across boundary counts", () => {
    for (const totalPrompts of [25, 40, 150, 500]) {
      for (let promptIndex = 0; promptIndex < totalPrompts; promptIndex += 1) {
        const tickIndex = resolveActiveChatOutlineTick(promptIndex, totalPrompts);
        expect(tickIndex).not.toBeNull();
        const range = resolveChatOutlineTickRange(tickIndex!, totalPrompts);
        expect(promptIndex).toBeGreaterThanOrEqual(range.start);
        expect(promptIndex).toBeLessThan(range.end);
      }
    }

    expect(resolveActiveChatOutlineTick(-1, 150)).toBeNull();
    expect(resolveActiveChatOutlineTick(150, 150)).toBeNull();
    expect(resolveActiveChatOutlineTick(0, 0)).toBeNull();
  });

  it("picks a deterministic representative prompt inside each tick range", () => {
    expect(resolveTickRepresentativePromptIndex(0, 150)).toBe(0);
    expect(resolveTickRepresentativePromptIndex(23, 150)).toBe(149);
    expect(resolveTickRepresentativePromptIndex(5, 150)).toBe(33);
    expect(resolveTickRepresentativePromptIndex(0, 0)).toBeNull();

    for (let tickIndex = 0; tickIndex < CHAT_OUTLINE_MAX_TICKS; tickIndex += 1) {
      const range = resolveChatOutlineTickRange(tickIndex, 150);
      const rep = resolveTickRepresentativePromptIndex(tickIndex, 150)!;
      expect(rep).toBeGreaterThanOrEqual(range.start);
      expect(rep).toBeLessThan(range.end);
    }
  });
});

describe("outline list centering, clamping, and windowing", () => {
  it("centers the hovered tick range inside the 11-row window and clamps at both ends", () => {
    const range5 = resolveChatOutlineTickRange(5, 150);
    expect(resolveOutlineListCenterIndex(range5)).toBe(33.5);
    expect(
      computeOutlineListScrollTop({
        targetPromptIndex: resolveOutlineListCenterIndex(range5),
        promptCount: 150,
      }),
    ).toBe(29 * 28);

    expect(
      computeOutlineListScrollTop({
        targetPromptIndex: 0,
        promptCount: 150,
      }),
    ).toBe(0);

    expect(
      computeOutlineListScrollTop({
        targetPromptIndex: 149,
        promptCount: 150,
      }),
    ).toBe((150 - 11) * 28);

    // Short pane (listHeight = 224): maxScrollTop keeps the final prompt completely in view.
    expect(
      computeOutlineListScrollTop({
        targetPromptIndex: 149,
        promptCount: 150,
        listHeight: 224,
      }),
    ).toBe(150 * 28 + 8 - 224);
  });

  it("normalizes wheel deltaY across pixel, line, and page deltaModes", () => {
    expect(resolveWheelScrollDeltaY({ deltaY: 42, deltaMode: 0 })).toBe(42);
    expect(resolveWheelScrollDeltaY({ deltaY: 3, deltaMode: 1 })).toBe(3 * 28);
    expect(resolveWheelScrollDeltaY({ deltaY: 1, deltaMode: 2, viewportHeight: 224 })).toBe(224);
  });

  it("treats touch taps as list-openers while letting mouse, trackpad, and keyboard jump", () => {
    expect(isTouchOutlinePress({ nativeEvent: { pointerType: "touch", detail: 1 } }, true)).toBe(
      true,
    );
    expect(isTouchOutlinePress({ nativeEvent: { pointerType: "mouse", detail: 1 } }, false)).toBe(
      false,
    );
    expect(isTouchOutlinePress({ nativeEvent: { pointerType: "", detail: 1 } }, false)).toBe(true);
    expect(isTouchOutlinePress({ nativeEvent: { pointerType: "", detail: 0 } }, false)).toBe(false);
    expect(isTouchOutlinePress({ nativeEvent: { pointerType: "", detail: 1 } }, true)).toBe(false);
  });

  it("positions the popover 4px past the rail and clamps 8px inside the chat viewport", () => {
    expect(
      computeOutlineListPopoverPosition({
        railRect: { right: 44, top: 204, height: 192 },
        viewportRect: { top: 0, bottom: 600, right: 1000 },
      }),
    ).toEqual({
      left: 48,
      top: 142,
      height: 316,
    });

    // Near top edge: clamps to top + 8
    expect(
      computeOutlineListPopoverPosition({
        railRect: { right: 44, top: 20, height: 192 },
        viewportRect: { top: 0, bottom: 600, right: 1000 },
      }).top,
    ).toBe(8);

    // Near bottom edge: clamps to bottom - height - 8
    expect(
      computeOutlineListPopoverPosition({
        railRect: { right: 44, top: 480, height: 192 },
        viewportRect: { top: 100, bottom: 600, right: 1000 },
      }),
    ).toEqual({
      left: 48,
      top: 600 - 316 - 8,
      height: 316,
    });

    // Split right pane: keeps left relative to the right pane's rail
    expect(
      computeOutlineListPopoverPosition({
        railRect: { right: 700, top: 204, height: 192 },
        viewportRect: { top: 0, bottom: 600, right: 1576 },
      }).left,
    ).toBe(704);
  });

  it("windows 500+ prompts to a small slice covering the viewport plus overscan", () => {
    const slice = computeOutlineListVirtualSlice({
      scrollTop: 29 * 28,
      viewportHeight: 316,
      itemCount: 500,
    });
    expect(slice.totalHeight).toBe(500 * 28);
    expect(slice.startIndex).toBeLessThanOrEqual(28);
    expect(slice.endIndex).toBeGreaterThanOrEqual(41);
    expect(slice.endIndex - slice.startIndex).toBeLessThan(30);
  });
});

describe("the words of an outline message", () => {
  it("knows a script's message and takes the envelope off, also when the preview cut its end", () => {
    expect(
      readOutlineText(
        '<system-agent-home kind="script">\nFork build finished\n</system-agent-home>',
      ),
    ).toEqual({ text: "Fork build finished", fromScript: true });
    expect(readOutlineText('<system-agent-home kind="script">\nFork build fin…')).toEqual({
      text: "Fork build fin…",
      fromScript: true,
    });
    expect(readOutlineText("[agent-watchdog] The job is done").fromScript).toBe(true);
  });

  it("keeps a message that only talks about a script", () => {
    const text = 'Why does <system-agent-home kind="script"> show up here?';
    expect(readOutlineText(text)).toEqual({ text, fromScript: false });
  });

  it.each([
    "<spoken_input>\ncheck the build\n</spoken_input>\n<instruction>This message was spoken by the user</instruction>",
    "<spoken_input> check the build </spoken_input> <instr…",
    "<spoken_input> check the build </spoken_input>",
  ])("shows what was said and not the note that it was spoken: %s", (raw) => {
    expect(readOutlineText(raw).text).toBe("check the build");
  });

  // The host's preview of a message of answers, its line breaks collapsed.
  it.each([
    "Q5 (Theme) dark <spoken_input> Q6 (Font) mono </spoken_input> Q7 (Icons) round",
    "<spoken_input> Q5 (Theme) dark </spoken_input> Q6 (Font) mono <spoken_input> Q7 (Icons) round </spoken_input>",
  ])("shows every answer of a partly spoken message: %s", (raw) => {
    expect(readOutlineText(raw).text).toBe("Q5 (Theme) dark Q6 (Font) mono Q7 (Icons) round");
  });

  it("keeps a message that only talks about the spoken tag", () => {
    const text = "(note) why does <spoken_input> show up here?";
    expect(readOutlineText(text)).toEqual({ text, fromScript: false });
  });

  it("is one line of at most 120 letters", () => {
    assertProperty(
      property(string({ maxLength: 2000, size: "max" }), (raw) => {
        const { text } = readOutlineText(raw);
        expect(text.length).toBeLessThanOrEqual(120);
        expect(text).not.toMatch(/\n/);
      }),
    );
  });
});

const ascendingSeqs = uniqueArray(integer({ min: 1, max: 5000 }), {
  minLength: 1,
  maxLength: 400,
  size: "max",
}).map((seqs) => seqs.sort((left, right) => left - right));

function withSeq(seq: number) {
  return { seq };
}

function seqOf(message: { seq: number }): number {
  return message.seq;
}

function lastAtOrBefore(seqs: readonly number[], reading: number): number {
  return seqs.findLastIndex((seq) => seq <= reading);
}

describe("the list of outline messages", () => {
  it("has every message once, in order, and numbers only what it is sure of", () => {
    assertProperty(
      property(ascendingSeqs, nat(), nat(), (seqs, indexedEnd, loadedStart) => {
        const indexed = seqs.slice(0, indexedEnd % (seqs.length + 1));
        const loaded = seqs.slice(loadedStart % (seqs.length + 1));
        const known = new Set([...indexed, ...loaded]);
        const isWhole = loaded.length + indexed.length >= seqs.length;
        const messages = listOutlineMessages({
          indexed: indexed.map(prompt),
          loaded: loaded.map(prompt),
          complete: isWhole,
        });
        expect(messages.map(seqOf)).toEqual(seqs.filter(known.has, known));
        for (const { seq, number } of messages) {
          if (isWhole) expect(number).toBe(seqs.indexOf(seq) + 1);
          else expect([seqs.indexOf(seq) + 1, null]).toContain(number);
        }
      }),
    );
  });

  it("shows the words of the loaded row, for the host cuts its own", () => {
    const text = 'Read <system-agent-home kind="script"> in the notes';
    const [message] = listOutlineMessages({
      indexed: [{ ...prompt(7), preview: "Read <system" }],
      loaded: [{ ...prompt(7), preview: text }],
      complete: true,
    });
    expect(message).toMatchObject({ seq: 7, number: 1, text });
  });

  it("takes only the prompts of this history from the loaded rows", () => {
    const row = (id: string, seq: number, epoch: string): StreamItem => ({
      id,
      kind: "user_message",
      text: id,
      timestamp: new Date(seq),
      timelineCursor: { epoch, seq, anchorSeq: seq },
    });
    const sending: StreamItem = {
      id: "sending",
      kind: "user_message",
      text: "sending",
      timestamp: new Date(9),
    };
    const reply: StreamItem = { ...row("reply", 3, "b"), kind: "assistant_message" } as StreamItem;
    expect(
      readLoadedPrompts([row("old", 1, "a"), row("mine", 2, "b"), reply, sending], "b"),
    ).toEqual([{ seq: 2, timestamp: new Date(2).toISOString(), preview: "mine" }]);
  });

  it("marks the last message at or before the row being read", () => {
    assertProperty(
      property(ascendingSeqs, integer({ min: 0, max: 5001 }), (seqs, reading) => {
        const messages = seqs.map(withSeq);
        const last = lastAtOrBefore(seqs, reading);
        expect(findCurrentMessage(messages, reading)).toBe(Math.max(0, last));
        expect(findCurrentMessage(messages, null)).toBe(seqs.length - 1);
      }),
    );
    expect(findCurrentMessage([], 4)).toBe(-1);
  });

  it("opens with the current row on screen and never past an end", () => {
    assertProperty(
      property(
        integer({ min: 1, max: 600 }),
        nat(),
        integer({ min: 56, max: 120 }),
        integer({ min: 200, max: 1000 }),
        (count, pick, rowHeight, height) => {
          const index = pick % count;
          const offset = resolveListOffset({ index, count, rowHeight, height });
          expect(offset).toBeGreaterThanOrEqual(0);
          expect(offset).toBeLessThanOrEqual(Math.max(0, count * rowHeight - height));
          expect(index * rowHeight).toBeGreaterThanOrEqual(offset);
          expect((index + 1) * rowHeight).toBeLessThanOrEqual(offset + height);
        },
      ),
    );
  });
});

describe("a drag through the messages", () => {
  const tracks = record({
    count: integer({ min: 2, max: 2000 }),
    travel: integer({ min: 96, max: 360 }),
  });

  it("maps a message to its place on the track and back", () => {
    assertProperty(
      property(tracks, nat(), (track, pick) => {
        const index = pick % track.count;
        const offset = scrubOffset(index, track);
        expect(offset).toBeGreaterThanOrEqual(0);
        expect(offset).toBeLessThanOrEqual(track.travel);
        expect(Math.round(positionAtOffset(offset, track))).toBe(index);
      }),
    );
  });

  it("goes from the first message to the last along the track, and stops at both ends", () => {
    assertProperty(
      property(tracks, (track) => {
        const first = { position: 0, y: 0, fine: false };
        expect(scrubPosition(first, track, 0)).toBe(0);
        expect(scrubPosition(first, track, track.travel)).toBeCloseTo(track.count - 1, 6);
        expect(scrubPosition(first, track, track.travel * 3)).toBe(track.count - 1);
        expect(scrubPosition(first, track, -50)).toBe(0);
      }),
    );
  });

  it("does not move the message when the finger goes between big and small steps", () => {
    assertProperty(
      property(
        tracks,
        array(
          record({
            y: integer({ min: -400, max: 400 }),
            away: integer({ min: -60, max: 200 }),
          }),
          { maxLength: 40, size: "max" },
        ),
        (track, fingers) => {
          let anchor = { position: (track.count - 1) / 2, y: 0, fine: false };
          for (const finger of fingers) {
            const before = scrubPosition(anchor, track, finger.y);
            anchor = moveScrub(anchor, track, finger);
            expect(scrubPosition(anchor, track, finger.y)).toBeCloseTo(before, 6);
          }
        },
      ),
    );
  });

  it("keeps small steps until the finger is clearly back, so its border does not flicker", () => {
    assertProperty(
      property(tracks, integer({ min: 49, max: 72 }), integer({ min: 0, max: 48 }), (...input) => {
        const [track, border, back] = input;
        const start = { position: 0, y: 0, fine: false };
        const isFine = (from: ScrubAnchor, away: number) =>
          moveScrub(from, track, { y: 0, away }).fine;
        expect(isFine(start, border)).toBe(false);
        const small = moveScrub(start, track, { y: 0, away: 73 });
        expect(small.fine).toBe(true);
        expect(isFine(small, border)).toBe(true);
        expect(isFine(small, back)).toBe(false);
      }),
    );
  });

  it("reaches every message with small steps, however long the chat is", () => {
    const reachEach = (track: ScrubTrack) => {
      const start = { position: 0, y: 0, fine: false };
      let anchor = moveScrub(start, track, { y: 0, away: 100 });
      const seen = new Set<number>();
      for (let y = 0; y <= track.count * 400; y += 4) {
        anchor = moveScrub(anchor, track, { y, away: 100 });
        const index = Math.round(scrubPosition(anchor, track, y));
        seen.add(index);
        if (index === track.count - 1) break;
      }
      expect(seen.size).toBe(track.count);
    };
    for (const count of [2, 5, 24, 312, 2000]) reachEach({ count, travel: 320 });
  });

  it("keeps its track under the header and over the arrow, and gives up without room", () => {
    assertProperty(
      property(integer({ min: 0, max: 1400 }), (height) => {
        const track = placeScrubTrack({ height, topInset: 100, bottomInset: 80 });
        if (!track) {
          expect(height - 180 - 44).toBeLessThan(96);
          return;
        }
        // Shorter than this, a drag is no better than the list.
        expect(track.travel).toBeGreaterThanOrEqual(96);
        expect(track.travel).toBeLessThanOrEqual(320);
        expect(track.top).toBeGreaterThanOrEqual(100);
        expect(track.top + track.travel + 44).toBe(height - 80);
      }),
    );
  });
});

describe("the kept prompt index", () => {
  const settled = (index: PromptIndex) =>
    vi.waitFor(() => expect(index.getState().status).not.toBe("loading"));

  it("asks once, and again only when messages can be missing", async () => {
    const fetch = vi.fn(async () => ({
      requestId: "r",
      agentId: "a",
      epoch: "e",
      prompts: [prompt(1), prompt(5)],
      error: null,
    }));
    const index = new PromptIndex(fetch);
    index.need([prompt(5)]);
    expect(fetch).not.toHaveBeenCalled();

    index.follow({ epoch: "e", rewindSeq: null });
    index.need([prompt(5)]);
    index.need([prompt(5)]);
    await settled(index);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(index.getState()).toEqual({ status: "ready", prompts: [prompt(1), prompt(5)] });

    index.need([prompt(5), prompt(9)]);
    expect(fetch).toHaveBeenCalledTimes(1);
    index.need([prompt(9)]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(index.getState().prompts).toHaveLength(2);
  });

  it("drops an answer about a history that a rewind replaced", async () => {
    const answer = Promise.resolve({
      requestId: "r",
      agentId: "a",
      epoch: "e",
      prompts: [prompt(7)],
      error: null,
    });
    const index = new PromptIndex(() => answer);
    index.follow({ epoch: "e", rewindSeq: null });
    index.need([]);
    index.follow({ epoch: "e", rewindSeq: 3 });
    await answer;
    expect(index.getState()).toEqual({ status: "idle", prompts: [] });
  });

  it("refuses an answer about another history", async () => {
    const index = new PromptIndex(async () => ({
      requestId: "r",
      agentId: "a",
      epoch: "older",
      prompts: [prompt(7)],
      error: null,
    }));
    index.follow({ epoch: "e", rewindSeq: null });
    index.need([]);
    await settled(index);
    expect(index.getState().prompts).toEqual([]);
  });

  it("keeps what it had when a refresh fails, and can ask again", async () => {
    let isDown = false;
    const index = new PromptIndex(async () => {
      if (isDown) throw new Error("disconnected");
      return { requestId: "r", agentId: "a", epoch: "e", prompts: [prompt(1)], error: null };
    });
    index.follow({ epoch: "e", rewindSeq: null });
    index.need([]);
    await settled(index);
    isDown = true;
    index.need([prompt(4)]);
    await settled(index);
    expect(index.getState()).toEqual({ status: "failed", prompts: [prompt(1)] });
    isDown = false;
    index.need([prompt(4)]);
    await settled(index);
    expect(index.getState().status).toBe("ready");
  });

  it("is the same one when a chat is opened again, for the last chats only", () => {
    const create = () => new PromptIndex(() => Promise.reject(new Error("unused")));
    const first = keepPromptIndex("chat-0", create);
    expect(keepPromptIndex("chat-0", create)).toBe(first);
    for (let chat = 1; chat <= 20; chat += 1) keepPromptIndex(`chat-${chat}`, create);
    expect(keepPromptIndex("chat-0", create)).not.toBe(first);
  });

  it("forgets the chat that was opened longest ago, not the newest or one opened again", () => {
    const create = () => new PromptIndex(() => Promise.reject(new Error("unused")));
    const chats = Array.from({ length: 20 }, (_, chat) => keepPromptIndex(`kept-${chat}`, create));
    keepPromptIndex("kept-0", create);
    const newest = keepPromptIndex("kept-20", create);
    expect(keepPromptIndex("kept-20", create)).toBe(newest);
    expect(keepPromptIndex("kept-0", create)).toBe(chats[0]);
    expect(keepPromptIndex("kept-19", create)).toBe(chats[19]);
    expect(keepPromptIndex("kept-1", create)).not.toBe(chats[1]);
  });
});
