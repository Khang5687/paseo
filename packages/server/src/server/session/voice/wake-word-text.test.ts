import { describe, expect, it } from "vitest";
import { dropWakeWord } from "./wake-word-text.js";

describe("dropWakeWord", () => {
  it("drops a leading wake word the way STT writes it", () => {
    expect(dropWakeWord("Hey Jarvis, list chats.")).toBe("list chats.");
    expect(dropWakeWord("Hey, Jarvis! Go to fitup")).toBe("Go to fitup");
    expect(dropWakeWord("hi jarvis stop")).toBe("stop");
  });

  it("leaves nothing when only the wake word was said", () => {
    expect(dropWakeWord("Hey Jarvis.")).toBe("");
  });

  it("keeps Jarvis as a name, and other greetings", () => {
    expect(dropWakeWord("Jarvis is the name of the bot")).toBe("Jarvis is the name of the bot");
    expect(dropWakeWord("Hey Jarvisson, hello")).toBe("Hey Jarvisson, hello");
    expect(dropWakeWord("Hey Davis, list chats")).toBe("Hey Davis, list chats");
    expect(dropWakeWord("Tell Jarvis hey Jarvis")).toBe("Tell Jarvis hey Jarvis");
  });
});
