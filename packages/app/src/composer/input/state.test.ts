import { assert as assertProperty, asyncProperty, boolean, constantFrom, record } from "fast-check";
import { describe, expect, it, vi } from "vitest";
import {
  applyDictationTranscript,
  clampComposerInputHeight,
  computeCanStartDictation,
  type MessageInputEnterContext,
  type MessageInputKeyboardActionKind,
  resolveActiveSendBehavior,
  resolveComposerMaxInputHeight,
  resolveComposerSubmitBehavior,
  resolveComposerSurfacePresentation,
  resolveComposerSurfaceText,
  resolveGlyphRailOffset,
  resolvePromptResetKey,
  shouldResetPromptInput,
  resolveMessageInputEnterAction,
  resolveRetainedSelection,
  resolveShouldSubmitOnEnter,
  resolveAlternateSendAction,
  resolveSendNowBehavior,
  runAlternateSendAction,
  runDefaultSendAction,
  type MessageInputEnterAction,
  type SendBehavior,
  runMessageInputKeyboardAction,
  stopRealtimeVoice,
} from "./state";

const connected = { isConnected: true } as never;
const disconnected = { isConnected: false } as never;

it("rule: turning live voice off never stops the work the chat is doing", async () => {
  const composer = record({
    isAgentRunning: boolean(),
    voiceIsForThisChat: boolean(),
    host: constantFrom("answers", "refuses", "away"),
  });
  await assertProperty(
    asyncProperty(composer, async ({ isAgentRunning, voiceIsForThisChat, host }) => {
      const cancelAgent = vi.fn(async () => {
        if (host === "refuses") throw new Error("The agent is busy");
      });
      const stopVoice = vi.fn().mockResolvedValue(undefined);
      // Everything the composer knows, so a stop that reads more than it should shows up here.
      const everything = {
        voice: { stopVoice },
        isRealtimeVoiceForCurrentAgent: voiceIsForThisChat,
        isAgentRunning,
        client: host === "away" ? null : { cancelAgent },
        voiceAgentId: "agent-1",
      };
      await stopRealtimeVoice(everything);
      expect(cancelAgent).not.toHaveBeenCalled();
      expect(stopVoice).toHaveBeenCalledTimes(voiceIsForThisChat ? 1 : 0);
    }),
  );
});

function createDictationKeyboard({
  startsRecording,
  emptyResult = false,
}: {
  startsRecording: boolean;
  emptyResult?: boolean;
}) {
  let isRecording = false;
  const actions: string[] = [];

  return {
    actions,
    press: (action: MessageInputKeyboardActionKind) =>
      runMessageInputKeyboardAction(action, {
        discardEmptyResult: emptyResult
          ? () => {
              actions.push("discard");
            }
          : null,
        focusInput: () => undefined,
        isDictationRecording: () => isRecording,
        markTranscriptForSend: () => actions.push("send transcript"),
        startDictation: () => {
          actions.push("start");
          isRecording = startsRecording;
        },
        confirmDictation: () => {
          actions.push("confirm");
          isRecording = false;
        },
        cancelDictation: () => undefined,
        toggleRealtimeVoice: () => {
          actions.push("voice");
        },
        isRealtimeVoiceActive: false,
        toggleRealtimeVoiceMute: () => undefined,
      }),
  };
}

describe("composer surface presentation", () => {
  it("shows only the input when no voice overlay is active", () => {
    expect(resolveComposerSurfacePresentation(false)).toEqual({
      input: { opacity: 1, pointerEvents: "auto" },
      overlay: { opacity: 0, pointerEvents: "none" },
    });
  });

  it("shows only the voice overlay while voice UI is active", () => {
    expect(resolveComposerSurfacePresentation(true)).toEqual({
      input: { opacity: 0, pointerEvents: "none" },
      overlay: { opacity: 1, pointerEvents: "auto" },
    });
  });
});

describe("computeCanStartDictation", () => {
  it("returns false when socket is disconnected", () => {
    expect(
      computeCanStartDictation({
        client: disconnected,
        isReadyForDictation: true,
        disabled: false,
        dictationUnavailableMessage: null,
      }),
    ).toBe(false);
  });

  it("returns false when isReadyForDictation is explicitly false", () => {
    expect(
      computeCanStartDictation({
        client: connected,
        isReadyForDictation: false,
        disabled: false,
        dictationUnavailableMessage: null,
      }),
    ).toBe(false);
  });

  it("returns true when connected and ready", () => {
    expect(
      computeCanStartDictation({
        client: connected,
        isReadyForDictation: true,
        disabled: false,
        dictationUnavailableMessage: null,
      }),
    ).toBe(true);
  });

  it("falls back to socket connected state when isReadyForDictation is undefined", () => {
    expect(
      computeCanStartDictation({
        client: connected,
        isReadyForDictation: undefined,
        disabled: false,
        dictationUnavailableMessage: null,
      }),
    ).toBe(true);

    expect(
      computeCanStartDictation({
        client: disconnected,
        isReadyForDictation: undefined,
        disabled: false,
        dictationUnavailableMessage: null,
      }),
    ).toBe(false);
  });

  it("returns false when the input is disabled", () => {
    expect(
      computeCanStartDictation({
        client: connected,
        isReadyForDictation: true,
        disabled: true,
        dictationUnavailableMessage: null,
      }),
    ).toBe(false);
  });

  it("returns false when a dictation unavailable message is present", () => {
    expect(
      computeCanStartDictation({
        client: connected,
        isReadyForDictation: true,
        disabled: false,
        dictationUnavailableMessage: "Microphone unavailable",
      }),
    ).toBe(false);
  });

  it("returns false when client is null", () => {
    expect(
      computeCanStartDictation({
        client: null,
        isReadyForDictation: true,
        disabled: false,
        dictationUnavailableMessage: null,
      }),
    ).toBe(false);
  });
});

describe("dictation keyboard behavior", () => {
  it("keeps voice and recording shortcuts from replacing an empty result", () => {
    const keyboard = createDictationKeyboard({ startsRecording: true, emptyResult: true });
    expect(keyboard.press("voice-toggle")).toBe(true);
    expect(keyboard.press("dictation-toggle")).toBe(true);
    expect(keyboard.press("dictation-confirm")).toBe(false);
    expect(keyboard.actions).toEqual([]);
    expect(keyboard.press("dictation-cancel")).toBe(true);
    expect(keyboard.actions).toEqual(["discard"]);
  });

  it("starts dictation again after the previous dictation finishes", () => {
    const keyboard = createDictationKeyboard({ startsRecording: true });

    keyboard.press("dictation-toggle");
    keyboard.press("dictation-toggle");
    keyboard.press("dictation-toggle");

    expect(keyboard.actions).toEqual(["start", "send transcript", "confirm", "start"]);
  });

  it("can retry when starting dictation does not enter the recording state", () => {
    const keyboard = createDictationKeyboard({ startsRecording: false });

    keyboard.press("dictation-toggle");
    keyboard.press("dictation-toggle");

    expect(keyboard.actions).toEqual(["start", "start"]);
  });
});

describe("dictation transcript behavior", () => {
  function transcriptContext(
    actions: string[],
    overrides: Partial<Parameters<typeof applyDictationTranscript>[1]> = {},
  ): Parameters<typeof applyDictationTranscript>[1] {
    return {
      value: "typed context",
      defaultSendBehavior: "interrupt",
      sendNowBehavior: "steer",
      isAgentRunning: false,
      onQueue: undefined,
      replaceText: (text) => actions.push(`replace:${text}`),
      onSubmit: (payload) =>
        actions.push(
          `submit:${payload.text}:${payload.activeTurnBehavior}${payload.spoken ? ":spoken" : ""}`,
        ),
      attachments: [],
      cwd: "/repo",
      autoSend: true,
      isSubmitDisabled: false,
      ...overrides,
    };
  }

  it.each([false, true])(
    "keeps a blocked transcript in the draft (running: %s)",
    (isAgentRunning) => {
      const actions: string[] = [];
      applyDictationTranscript(
        "spoken prompt",
        transcriptContext(actions, {
          defaultSendBehavior: "queue",
          isAgentRunning,
          onQueue: () => actions.push("queue"),
          onSubmit: () => actions.push("submit"),
          replaceText: (text) => actions.push(text),
          isSubmitDisabled: true,
        }),
      );
      expect(actions).toEqual(["typed context spoken prompt"]);
    },
  );

  it("publishes an auto-sent transcript to the composer before submitting it", () => {
    const actions: string[] = [];

    applyDictationTranscript("spoken prompt", transcriptContext(actions));

    expect(actions).toEqual([
      "replace:typed context spoken prompt",
      "submit:typed context spoken prompt:interrupt:spoken",
    ]);
  });

  it("queues an auto-sent transcript as spoken", () => {
    const actions: string[] = [];

    applyDictationTranscript(
      "spoken prompt",
      transcriptContext(actions, {
        defaultSendBehavior: "queue",
        isAgentRunning: true,
        onQueue: (payload) =>
          actions.push(`queue:${payload.text}${payload.spoken ? ":spoken" : ""}`),
      }),
    );

    expect(actions).toEqual([
      "replace:typed context spoken prompt",
      "queue:typed context spoken prompt:spoken",
      "replace:",
    ]);
  });

  it("sends a transcript now when the default queues but this composer cannot", () => {
    const actions: string[] = [];

    applyDictationTranscript(
      "spoken prompt",
      transcriptContext(actions, { defaultSendBehavior: "queue", isAgentRunning: true }),
    );

    expect(actions).toEqual([
      "replace:typed context spoken prompt",
      "submit:typed context spoken prompt:steer:spoken",
    ]);
  });
});

describe("composer send behavior", () => {
  it("sends immediately when queue mode cannot advance past a permission", () => {
    expect(resolveActiveSendBehavior("queue", true, true)).toBe("interrupt");
    expect(resolveActiveSendBehavior("queue", false, true)).toBe("queue");
    expect(resolveActiveSendBehavior("steer", true, true)).toBe("steer");
  });

  it("steers instead of queueing on a host without a message queue, keeping the turn", () => {
    expect(resolveActiveSendBehavior("queue", false, false)).toBe("steer");
    expect(resolveActiveSendBehavior("queue", true, false)).toBe("interrupt");
    expect(resolveActiveSendBehavior("steer", false, false)).toBe("steer");
    expect(resolveActiveSendBehavior("interrupt", false, false)).toBe("interrupt");
  });

  function press(
    action: "default" | "alternate",
    behaviors: { defaultSendBehavior: SendBehavior; alternateSendBehavior: SendBehavior },
    options: { isAgentRunning?: boolean; canQueue?: boolean } = {},
  ): string[] {
    const calls: string[] = [];
    const ctx = {
      ...behaviors,
      isAgentRunning: options.isAgentRunning ?? true,
      onQueue: options.canQueue === false ? undefined : () => undefined,
      handleSendMessage: (activeTurnBehavior: string) => calls.push(`send:${activeTurnBehavior}`),
      handleQueueMessage: () => calls.push("queue"),
    };
    if (action === "default") runDefaultSendAction(ctx);
    else runAlternateSendAction(ctx);
    return calls;
  }

  it.each([
    {
      defaultSendBehavior: "steer",
      alternateSendBehavior: "queue",
      send: "send:steer",
      alt: "queue",
    },
    {
      defaultSendBehavior: "interrupt",
      alternateSendBehavior: "queue",
      send: "send:interrupt",
      alt: "queue",
    },
    {
      defaultSendBehavior: "queue",
      alternateSendBehavior: "steer",
      send: "queue",
      alt: "send:steer",
    },
    {
      defaultSendBehavior: "queue",
      alternateSendBehavior: "interrupt",
      send: "queue",
      alt: "send:interrupt",
    },
    {
      defaultSendBehavior: "steer",
      alternateSendBehavior: "interrupt",
      send: "send:steer",
      alt: "send:interrupt",
    },
    { defaultSendBehavior: "queue", alternateSendBehavior: "queue", send: "queue", alt: "queue" },
  ] as const)(
    "while running, default $defaultSendBehavior does $send and alternate $alternateSendBehavior does $alt",
    ({ defaultSendBehavior, alternateSendBehavior, send, alt }) => {
      const behaviors = { defaultSendBehavior, alternateSendBehavior };
      expect(press("default", behaviors)).toEqual([send]);
      expect(press("alternate", behaviors)).toEqual([alt]);
    },
  );

  it("runs the default send for the alternate while no turn is running", () => {
    const behaviors = {
      defaultSendBehavior: "interrupt",
      alternateSendBehavior: "queue",
    } as const;
    expect(press("alternate", behaviors, { isAgentRunning: false })).toEqual(["send:interrupt"]);
    expect(
      press(
        "alternate",
        { defaultSendBehavior: "queue", alternateSendBehavior: "interrupt" },
        { isAgentRunning: false },
      ),
    ).toEqual(["send:interrupt"]);
  });

  it("sends now instead of queueing when the composer cannot queue, never interrupting by default", () => {
    expect(
      press(
        "default",
        { defaultSendBehavior: "queue", alternateSendBehavior: "steer" },
        { canQueue: false },
      ),
    ).toEqual(["send:steer"]);
    expect(
      press(
        "default",
        { defaultSendBehavior: "queue", alternateSendBehavior: "queue" },
        { canQueue: false },
      ),
    ).toEqual(["send:steer"]);
  });

  it("sends now with the alternate first, then the default, then steer", () => {
    expect(resolveSendNowBehavior({ sendBehavior: "queue", alternateSendBehavior: "steer" })).toBe(
      "steer",
    );
    expect(
      resolveSendNowBehavior({ sendBehavior: "steer", alternateSendBehavior: "interrupt" }),
    ).toBe("interrupt");
    expect(
      resolveSendNowBehavior({ sendBehavior: "interrupt", alternateSendBehavior: "queue" }),
    ).toBe("interrupt");
    expect(resolveSendNowBehavior({ sendBehavior: "queue", alternateSendBehavior: "queue" })).toBe(
      "steer",
    );
  });

  it("offers an alternate action only while a turn runs and the composer can queue", () => {
    const onQueue = () => undefined;
    expect(
      resolveAlternateSendAction({ alternateSendBehavior: "steer", isAgentRunning: true, onQueue }),
    ).toBe("steer");
    expect(
      resolveAlternateSendAction({
        alternateSendBehavior: "queue",
        isAgentRunning: false,
        onQueue,
      }),
    ).toBeNull();
    expect(
      resolveAlternateSendAction({
        alternateSendBehavior: "interrupt",
        isAgentRunning: true,
        onQueue: undefined,
      }),
    ).toBeNull();
  });
});

describe("resolveMessageInputEnterAction", () => {
  function enterContext(
    overrides: Partial<MessageInputEnterContext> = {},
  ): MessageInputEnterContext {
    return {
      submitOnEnter: true,
      sendShortcut: "enter",
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      isAgentRunning: false,
      onQueue: () => undefined,
      ...overrides,
    };
  }

  it("returns null for plain, Shift, and modifier Enter when submit on enter is disabled", () => {
    expect(resolveMessageInputEnterAction(enterContext({ submitOnEnter: false }))).toBeNull();
    expect(
      resolveMessageInputEnterAction(enterContext({ submitOnEnter: false, shiftKey: true })),
    ).toBeNull();
    expect(
      resolveMessageInputEnterAction(enterContext({ submitOnEnter: false, metaKey: true })),
    ).toBeNull();
    expect(
      resolveMessageInputEnterAction(enterContext({ submitOnEnter: false, ctrlKey: true })),
    ).toBeNull();
  });

  it("still returns null when modifier Enter sends and submit on enter is disabled", () => {
    expect(
      resolveMessageInputEnterAction(
        enterContext({ sendShortcut: "mod-enter", submitOnEnter: false, metaKey: true }),
      ),
    ).toBeNull();
    expect(
      resolveMessageInputEnterAction(
        enterContext({ sendShortcut: "mod-enter", submitOnEnter: false }),
      ),
    ).toBeNull();
  });

  it("sends on plain Enter when Enter sends", () => {
    expect(resolveMessageInputEnterAction(enterContext())).toBe("default-send");
  });

  it("returns null for Shift+Enter when Enter sends", () => {
    expect(resolveMessageInputEnterAction(enterContext({ shiftKey: true }))).toBeNull();
  });

  it("returns null for Shift+Cmd+Enter and Shift+Ctrl+Enter so Shift keeps its newline", () => {
    expect(
      resolveMessageInputEnterAction(
        enterContext({ shiftKey: true, metaKey: true, isAgentRunning: true }),
      ),
    ).toBeNull();
    expect(
      resolveMessageInputEnterAction(
        enterContext({ shiftKey: true, ctrlKey: true, isAgentRunning: true }),
      ),
    ).toBeNull();
  });

  it("sends on Cmd+Enter and Ctrl+Enter while idle even with a queue handler", () => {
    expect(resolveMessageInputEnterAction(enterContext({ metaKey: true }))).toBe("default-send");
    expect(resolveMessageInputEnterAction(enterContext({ ctrlKey: true }))).toBe("default-send");
  });

  it("queues on Cmd+Enter and Ctrl+Enter while the agent is running with a queue handler", () => {
    expect(
      resolveMessageInputEnterAction(enterContext({ metaKey: true, isAgentRunning: true })),
    ).toBe("alternate-send");
    expect(
      resolveMessageInputEnterAction(enterContext({ ctrlKey: true, isAgentRunning: true })),
    ).toBe("alternate-send");
  });

  it("sends on Cmd+Enter and Ctrl+Enter while running when no queue handler exists", () => {
    expect(
      resolveMessageInputEnterAction(
        enterContext({ metaKey: true, isAgentRunning: true, onQueue: undefined }),
      ),
    ).toBe("default-send");
    expect(
      resolveMessageInputEnterAction(
        enterContext({ ctrlKey: true, isAgentRunning: true, onQueue: undefined }),
      ),
    ).toBe("default-send");
  });

  it("returns null for plain and Shift+Enter when modifier Enter sends", () => {
    expect(resolveMessageInputEnterAction(enterContext({ sendShortcut: "mod-enter" }))).toBeNull();
    expect(
      resolveMessageInputEnterAction(enterContext({ sendShortcut: "mod-enter", shiftKey: true })),
    ).toBeNull();
  });

  it("returns null for Shift+Cmd+Enter and Shift+Ctrl+Enter when modifier Enter sends", () => {
    expect(
      resolveMessageInputEnterAction(
        enterContext({ sendShortcut: "mod-enter", shiftKey: true, metaKey: true }),
      ),
    ).toBeNull();
    expect(
      resolveMessageInputEnterAction(
        enterContext({ sendShortcut: "mod-enter", shiftKey: true, ctrlKey: true }),
      ),
    ).toBeNull();
  });

  it("sends on Cmd+Enter and Ctrl+Enter while idle when modifier Enter sends", () => {
    expect(
      resolveMessageInputEnterAction(enterContext({ sendShortcut: "mod-enter", metaKey: true })),
    ).toBe("default-send");
    expect(
      resolveMessageInputEnterAction(enterContext({ sendShortcut: "mod-enter", ctrlKey: true })),
    ).toBe("default-send");
  });

  it("uses the default action on modifier Enter while running when modifier Enter sends", () => {
    expect(
      resolveMessageInputEnterAction(
        enterContext({ sendShortcut: "mod-enter", metaKey: true, isAgentRunning: true }),
      ),
    ).toBe("default-send");
    expect(
      resolveMessageInputEnterAction(
        enterContext({ sendShortcut: "mod-enter", ctrlKey: true, isAgentRunning: true }),
      ),
    ).toBe("default-send");
  });

  describe("composed with the send actions", () => {
    function runEnter(
      enterAction: MessageInputEnterAction | null,
      behaviors: { defaultSendBehavior: SendBehavior; alternateSendBehavior: SendBehavior },
      isAgentRunning: boolean,
    ): string[] {
      const calls: string[] = [];
      const ctx = {
        ...behaviors,
        isAgentRunning,
        onQueue: () => undefined,
        handleSendMessage: (activeTurnBehavior: string) => calls.push(`send:${activeTurnBehavior}`),
        handleQueueMessage: () => calls.push("queue"),
      };
      if (enterAction === "alternate-send") runAlternateSendAction(ctx);
      if (enterAction === "default-send") runDefaultSendAction(ctx);
      return calls;
    }

    const queueThenSteer = {
      defaultSendBehavior: "queue",
      alternateSendBehavior: "steer",
    } as const;

    it("queues on Enter and steers on Cmd+Enter when Enter sends", () => {
      expect(
        runEnter(
          resolveMessageInputEnterAction(enterContext({ isAgentRunning: true })),
          queueThenSteer,
          true,
        ),
      ).toEqual(["queue"]);
      expect(
        runEnter(
          resolveMessageInputEnterAction(enterContext({ metaKey: true, isAgentRunning: true })),
          queueThenSteer,
          true,
        ),
      ).toEqual(["send:steer"]);
    });

    it("runs the default send on Cmd+Enter and inserts a new line on Enter when modifier Enter sends", () => {
      expect(
        runEnter(
          resolveMessageInputEnterAction(
            enterContext({ sendShortcut: "mod-enter", isAgentRunning: true }),
          ),
          queueThenSteer,
          true,
        ),
      ).toEqual([]);
      expect(
        runEnter(
          resolveMessageInputEnterAction(
            enterContext({ sendShortcut: "mod-enter", metaKey: true, isAgentRunning: true }),
          ),
          queueThenSteer,
          true,
        ),
      ).toEqual(["queue"]);
    });

    it("sends on Cmd+Enter while idle when modifier Enter sends and the default queues", () => {
      expect(
        runEnter(
          resolveMessageInputEnterAction(
            enterContext({ sendShortcut: "mod-enter", metaKey: true, isAgentRunning: false }),
          ),
          queueThenSteer,
          false,
        ),
      ).toEqual(["send:steer"]);
    });
  });
});

describe("stopRealtimeVoice", () => {
  // The composer's full state during a run; ending voice must ignore the run fields.
  function runningContext(client: { cancelAgent: () => Promise<unknown> } | null) {
    const stopVoice = vi.fn().mockResolvedValue(undefined);
    return {
      stopVoice,
      ctx: {
        voice: { stopVoice },
        isRealtimeVoiceForCurrentAgent: true,
        isAgentRunning: true,
        client,
        voiceAgentId: "agent-1",
      },
    };
  }

  it("ends voice without cancelling the running agent", async () => {
    const cancelAgent = vi.fn().mockResolvedValue(undefined);
    const { ctx, stopVoice } = runningContext({ cancelAgent });

    await stopRealtimeVoice(ctx);

    expect(cancelAgent).not.toHaveBeenCalled();
    expect(stopVoice).toHaveBeenCalledTimes(1);
  });

  it("ends voice during a run while the host is unreachable", async () => {
    const { ctx, stopVoice } = runningContext(null);

    await stopRealtimeVoice(ctx);

    expect(stopVoice).toHaveBeenCalledTimes(1);
  });
});

describe("composer surface text", () => {
  it("measures a new nonempty replacement before it reaches the editing handle", () => {
    const replacement = {
      kind: "replace" as const,
      key: "draft:2",
      documentKey: "draft",
      text: "First\nSecond\nThird",
    };
    expect(resolveComposerSurfaceText("Short draft", replacement, "draft:1")).toBe(
      replacement.text,
    );
  });

  it("keeps live typing once the replacement is applied", () => {
    const replacement = {
      kind: "replace" as const,
      key: "draft:2",
      documentKey: "draft",
      text: "First\nSecond\nThird",
    };
    expect(resolveComposerSurfaceText("Edited live draft", replacement, "draft:2")).toBe(
      "Edited live draft",
    );
  });

  it("keeps the live buffer when the initial publication is already applied", () => {
    const replacement = {
      kind: "initial" as const,
      key: "draft:0",
      documentKey: "draft",
      text: "Stale publication",
    };
    expect(resolveComposerSurfaceText("Live edited draft", replacement, "draft:0")).toBe(
      "Live edited draft",
    );
  });
});

describe("prompt reset key", () => {
  it("reloads the editor, dropping its undo history, when a draft loads", () => {
    const hydrated = {
      kind: "hydrated" as const,
      key: "agent:1",
      documentKey: "agent",
      text: "Saved draft",
    };
    expect(resolvePromptResetKey("agent:0", hydrated)).toBe("agent:1");
  });

  it("keeps undo history when the composer rewrites the text being edited", () => {
    const replaced = {
      kind: "replace" as const,
      key: "agent:2",
      documentKey: "agent",
      text: "Rewritten",
    };
    expect(resolvePromptResetKey("agent:1", replaced)).toBe("agent:1");
  });
});

describe("retained selection", () => {
  it("keeps a caret that fits and clamps one that no longer does", () => {
    expect(resolveRetainedSelection({ start: 4, end: 17 }, 40)).toEqual({ start: 4, end: 17 });
    expect(resolveRetainedSelection({ start: 4, end: 17 }, 10)).toEqual({ start: 4, end: 10 });
    expect(resolveRetainedSelection({ start: 12, end: 17 }, 10)).toEqual({ start: 10, end: 10 });
    expect(resolveRetainedSelection({ start: -1, end: 3 }, 10)).toEqual({ start: 0, end: 3 });
  });
});

describe("fullscreen glyph rail", () => {
  it.each([
    { controlSize: 28, glyphIconSize: 16 },
    { controlSize: 44, glyphIconSize: 20 },
  ])("puts the visible fullscreen edge on the text rail ($controlSize)", (geometry) => {
    const offset = resolveGlyphRailOffset(geometry);
    // Maximize2 and Minimize2 reach x21 in a 24-unit viewBox, with a 2-unit stroke.
    const inkInset =
      (geometry.controlSize - geometry.glyphIconSize) / 2 + (geometry.glyphIconSize * 2) / 24;
    expect(offset + inkInset).toBeCloseTo(0);
  });
});

describe("composer max input height", () => {
  const wide = { windowHeight: 900, compact: false, minHeight: 46 };
  const phone = { windowHeight: 844, compact: true, minHeight: 30 };

  it("defaults to a third of a desktop window and 160px on a phone", () => {
    expect(resolveComposerMaxInputHeight({ ...wide, preferredHeight: null })).toBe(300);
    expect(resolveComposerMaxInputHeight({ ...phone, preferredHeight: null })).toBe(160);
  });

  it("never defaults a short desktop window below the phone cap", () => {
    expect(
      resolveComposerMaxInputHeight({ ...wide, windowHeight: 360, preferredHeight: null }),
    ).toBe(160);
  });

  it("uses a dragged size, held between one line and 80% of the window", () => {
    expect(resolveComposerMaxInputHeight({ ...wide, preferredHeight: 500 })).toBe(500);
    expect(resolveComposerMaxInputHeight({ ...wide, preferredHeight: 10 })).toBe(46);
    expect(resolveComposerMaxInputHeight({ ...wide, preferredHeight: 2000 })).toBe(720);
    expect(resolveComposerMaxInputHeight({ ...phone, preferredHeight: 900 })).toBe(675);
  });

  it("refits a size saved in a taller window", () => {
    expect(
      resolveComposerMaxInputHeight({ ...wide, windowHeight: 500, preferredHeight: 700 }),
    ).toBe(400);
  });

  it("clamps a drag to the same bounds", () => {
    const bounds = { windowHeight: 900, minHeight: 46 };
    expect(clampComposerInputHeight(250.4, bounds)).toBe(250);
    expect(clampComposerInputHeight(-80, bounds)).toBe(46);
    expect(clampComposerInputHeight(5000, bounds)).toBe(720);
  });

  it("only applies the floor before the window has a height", () => {
    expect(clampComposerInputHeight(5000, { windowHeight: 0, minHeight: 46 })).toBe(5000);
    expect(resolveComposerMaxInputHeight({ ...wide, windowHeight: 0, preferredHeight: null })).toBe(
      160,
    );
  });
});

describe("resolveComposerSubmitBehavior", () => {
  it("sets submitBehavior to submit only on non-web desktop when Enter sends", () => {
    expect(resolveComposerSubmitBehavior(true, "enter", false)).toBe("submit");
    expect(resolveComposerSubmitBehavior(true, "enter", true)).toBeUndefined();
    expect(resolveComposerSubmitBehavior(true, "mod-enter", false)).toBeUndefined();
    expect(resolveComposerSubmitBehavior(false, "enter", false)).toBeUndefined();
  });
});

describe("resolveShouldSubmitOnEnter", () => {
  it("enables Enter-to-send for desktop web and GPUI when a hardware keyboard is present", () => {
    expect(
      resolveShouldSubmitOnEnter({
        supportsConfigurableComposerSendKeys: true,
        hasHardwareKeyboard: true,
        isElectron: false,
      }),
    ).toBe(true);
  });

  it("enables Enter-to-send for Electron even when pointer/hardware presence reports false", () => {
    expect(
      resolveShouldSubmitOnEnter({
        supportsConfigurableComposerSendKeys: true,
        hasHardwareKeyboard: false,
        isElectron: true,
      }),
    ).toBe(true);
  });

  it("keeps Enter as newline on touch-only web without a hardware keyboard", () => {
    expect(
      resolveShouldSubmitOnEnter({
        supportsConfigurableComposerSendKeys: true,
        hasHardwareKeyboard: false,
        isElectron: false,
      }),
    ).toBe(false);
  });

  it("disables configurable Enter-to-send on native iOS/Android regardless of width or keyboard", () => {
    expect(
      resolveShouldSubmitOnEnter({
        supportsConfigurableComposerSendKeys: false,
        hasHardwareKeyboard: true,
        isElectron: false,
      }),
    ).toBe(false);
    expect(
      resolveShouldSubmitOnEnter({
        supportsConfigurableComposerSendKeys: false,
        hasHardwareKeyboard: false,
        isElectron: false,
      }),
    ).toBe(false);
  });
});

describe("resetting the prompt input", () => {
  const empty = { kind: "hydrated", text: "", key: "a:1", documentKey: "a" } as const;

  it("keeps the freshly mounted empty native input when hydration confirms it", () => {
    expect(shouldResetPromptInput("", empty, true)).toBe(false);
    expect(shouldResetPromptInput("", empty, false)).toBe(true);
  });

  it("resets prior sizing when hydration clears text or the user explicitly clears", () => {
    expect(shouldResetPromptInput("two\nlines", empty, true)).toBe(true);
    expect(shouldResetPromptInput("", { ...empty, kind: "replace" }, true)).toBe(true);
    expect(shouldResetPromptInput("old", { ...empty, kind: "initial" }, true)).toBe(false);
    expect(shouldResetPromptInput("old", { ...empty, text: "loaded" }, true)).toBe(false);
  });
});
