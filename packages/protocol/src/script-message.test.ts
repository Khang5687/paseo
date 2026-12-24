import { describe, expect, it } from "vitest";
import { unwrapScriptMessage } from "./script-message.js";

describe("unwrapScriptMessage", () => {
  it("gives the words of a script's message", () => {
    expect(
      unwrapScriptMessage(
        '<system-agent-home kind="script">\n#1 is READY.\n\nMore.\n</system-agent-home>',
      ),
    ).toBe("#1 is READY.\n\nMore.");
  });

  it("leaves a message that only quotes the tag alone", () => {
    expect(
      unwrapScriptMessage("Why does <system-agent-home>x</system-agent-home> show?"),
    ).toBeNull();
  });
});
