import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  oneof,
  string,
} from "fast-check";
import { describe, expect, it } from "vitest";
import { createHeadlessTerminalEmulator } from "./headless-terminal.js";
import { resolveTerminalPalette } from "./terminal-palette.js";
import { cursorColAfter } from "./test-utils/emulator-cursor.js";

const EMOJI_ROW = "A😀👍❤️👋🏽🇰🇷👨‍👩‍👧B";
// A, six two-column emoji clusters, B.
const EMOJI_ROW_END_COL = 1 + 6 * 2 + 1;

async function createEmulator(replies: string[] = []) {
  return createHeadlessTerminalEmulator({
    rows: 4,
    cols: 20,
    palette: resolveTerminalPalette(undefined),
    callbacks: {
      onWritePty: (data) => replies.push(data),
      onTitleChange: () => {},
      onCommandFinished: () => {},
    },
  });
}

// Vietnamese, emoji and Chinese take one or two columns, so a wide one can miss the last column.
const word = oneof(
  string({ unit: "grapheme-ascii", minLength: 1, maxLength: 60 }).map((text) =>
    text.replaceAll(" ", "-"),
  ),
  constantFrom("https://a.b/c?d=1&e=%2F", "Đổi", "màu", "😀", "中文字", "--flag=1"),
);
const printedLine = array(word, { maxLength: 12 }).map((words) => words.join(" "));

it("rule: every line a command printed comes back whole, however narrow the screen", async () => {
  const size = integer({ min: 2, max: 90 });
  await assertProperty(
    asyncProperty(array(printedLine, { minLength: 1, maxLength: 5 }), size, async (lines, cols) => {
      const terminal = await createHeadlessTerminalEmulator({
        rows: 4,
        cols,
        palette: resolveTerminalPalette(undefined),
        callbacks: { onWritePty: () => {}, onTitleChange: () => {}, onCommandFinished: () => {} },
      });
      try {
        terminal.write([...lines, "end"].join("\r\n"));
        const captured = terminal.captureLines({ joinWrapped: true, stripAnsi: true });
        expect(captured.lines.slice(0, lines.length + 1)).toEqual([...lines, "end"]);
      } finally {
        terminal.dispose();
      }
    }),
  );
});

describe("createHeadlessTerminalEmulator", () => {
  it("gives each emoji cluster one two-column cell", async () => {
    expect(await cursorColAfter(EMOJI_ROW)).toBe(EMOJI_ROW_END_COL);
  });

  it("keeps ASCII and CJK widths", async () => {
    expect(await cursorColAfter("ABC")).toBe(3);
    expect(await cursorColAfter("中文")).toBe(4);
  });

  it("answers a private DECXCPR cursor query with the page number", async () => {
    const replies: string[] = [];
    const terminal = await createEmulator(replies);
    try {
      terminal.write("\x1b[?6n");

      expect(replies).toEqual(["\x1b[?1;1;1R"]);
    } finally {
      terminal.dispose();
    }
  });

  it("answers a Kitty keyboard query exactly once", async () => {
    const replies: string[] = [];
    const terminal = await createEmulator(replies);
    try {
      terminal.write("\x1b[>1u\x1b[?u");

      expect(replies).toEqual(["\x1b[?1u"]);
    } finally {
      terminal.dispose();
    }
  });

  it.each([
    ["OSC 4", "\x1b]4;1;?\x07"],
    ["OSC 4 terminated by ST", "\x1b]4;1;?\x1b\\"],
    ["OSC 21", "\x1b]21;foreground=?\x07"],
    ["XTVERSION", "\x1b[>q"],
  ])("sends no reply to an %s query", async (_name, query) => {
    const replies: string[] = [];
    const terminal = await createEmulator(replies);
    try {
      // The status report answers last, so anything the query replied with is already in.
      terminal.write(`${query}\x1b[5n`);

      expect(replies).toEqual(["\x1b[0n"]);
    } finally {
      terminal.dispose();
    }
  });

  it.each([10, 11, 12])(
    "ends the OSC %i color reply with ST for a BEL-terminated query",
    async (code) => {
      const replies: string[] = [];
      const terminal = await createEmulator(replies);
      try {
        terminal.write(`\x1b]${code};?\x07`);

        expect(replies).toHaveLength(1);
        expect(replies[0]).toMatch(new RegExp(`^\\x1b\\]${code};rgb:[0-9a-f/]+\\x1b\\\\$`));
      } finally {
        terminal.dispose();
      }
    },
  );

  it("reports the input modes the program enabled for replay", async () => {
    const terminal = await createEmulator();
    try {
      expect(terminal.getInputModePreamble()).toBe("");

      terminal.write("\x1b[>1u");

      expect(terminal.getInputModePreamble()).toBe("\x1b[=1;1u");
    } finally {
      terminal.dispose();
    }
  });

  it("captures the requested rows, padding blank trailing rows", async () => {
    const terminal = await createEmulator();
    try {
      terminal.write("one\r\ntwo   \r\n");

      expect(terminal.captureLines()).toEqual({ lines: ["one", "two", "", ""], totalLines: 4 });
      expect(terminal.captureLines({ start: -3, end: 99 }).lines).toEqual(["two", "", ""]);
      expect(terminal.captureLines({ start: 2, end: 1 }).lines).toEqual([]);
    } finally {
      terminal.dispose();
    }
  });

  it("joins the rows the screen wrapped when a capture asks for it", async () => {
    const terminal = await createEmulator();
    try {
      // The emulator is 20 columns wide. The space at the wrap belongs to the text.
      const url = `https://example.com/${"a".repeat(30)}?b=1`;
      const sentence = "press the button now to go on";
      terminal.write(`${url}\r\n${sentence}\r\n  end`);

      const wrapped = terminal.captureLines();
      expect(wrapped.lines).not.toContain(url);
      const joined = terminal.captureLines({ joinWrapped: true });
      expect(joined.lines.filter((line) => line !== "")).toEqual([url, sentence, "  end"]);
      expect(joined.totalLines).toBe(wrapped.totalLines);
    } finally {
      terminal.dispose();
    }
  });

  it("returns the last logical output lines without blank lines around them", async () => {
    const terminal = await createEmulator();
    try {
      const wrapped = "x".repeat(25);
      terminal.write(`\r\n\r\nfirst\r\n${wrapped}\r\nlast\r\n\r\n`);

      expect(terminal.extractLastOutputLines(2)).toEqual([wrapped, "last"]);
      expect(terminal.extractLastOutputLines(10)).toEqual(["first", wrapped, "last"]);
    } finally {
      terminal.dispose();
    }
  });

  it("reports a color scheme change only while the program asked for reports", async () => {
    const terminal = await createEmulator();
    try {
      const light = resolveTerminalPalette({ background: "#ffffff", foreground: "#000000" });
      const dark = resolveTerminalPalette(undefined);

      expect(terminal.setPalette(light)).toEqual({});
      terminal.write("\x1b[?2031h");

      expect(terminal.setPalette(dark)).toEqual({ report: "\x1b[?997;1n" });
      expect(terminal.setPalette(dark)).toEqual({});
      terminal.write("\x1b[?2031l");
      expect(terminal.setPalette(light)).toEqual({});
    } finally {
      terminal.dispose();
    }
  });
});

describe("retained history", () => {
  async function retainedAfterPrinting(lines: number): Promise<number> {
    const terminal = await createEmulator();
    try {
      terminal.write("line\r\n".repeat(lines));
      return terminal.getRetainedHistoryLines();
    } finally {
      terminal.dispose();
    }
  }

  // libghostty-vt drops history a page at a time, so a full history keeps a little under the limit.
  it("keeps a page-pruned history just under the scrollback limit", async () => {
    const retained = await retainedAfterPrinting(12_050);

    expect(retained).toBeGreaterThanOrEqual(9_500);
    expect(retained).toBeLessThanOrEqual(10_000);
  });

  it("prunes nothing before the limit", async () => {
    expect(await retainedAfterPrinting(3_000)).toBe(2_997);
  });
});

describe("recovery after a WASM trap", () => {
  it("replays no input modes from the screen it lost", async () => {
    const terminal = await createHeadlessTerminalEmulator({
      rows: 4,
      cols: 20,
      palette: resolveTerminalPalette(undefined),
      callbacks: {
        onWritePty: () => {
          throw new WebAssembly.RuntimeError("unreachable");
        },
        onTitleChange: () => {},
        onCommandFinished: () => {},
      },
    });
    try {
      terminal.write("\x1b[>1u");
      expect(terminal.getInputModePreamble()).toBe("\x1b[=1;1u");

      // The reply to this query traps; the Kitty flags set above go with the old screen.
      terminal.write("\x1b[5n\x1b[>2u");

      expect(terminal.getInputModePreamble()).toBe("");
    } finally {
      terminal.dispose();
    }
  });
});
