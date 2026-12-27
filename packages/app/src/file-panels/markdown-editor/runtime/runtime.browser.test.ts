import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { markdownEditorRuntimeHtml } from "./html.gen";
import {
  parseMarkdownEditorRuntimeMessage,
  type MarkdownEditorHostMessage,
  type MarkdownEditorRuntimeMessage,
} from "./messages";

const mounted: { frame: HTMLIFrameElement; stop: () => void }[] = [];

afterEach(() => {
  for (const { frame, stop } of mounted.splice(0)) {
    stop();
    frame.remove();
  }
});

/** The runtime page in a sandboxed frame, as the WebView holds it, with every message it sends. */
async function mountRuntime() {
  const frame = document.createElement("iframe");
  frame.sandbox.add("allow-scripts");
  frame.style.cssText = "width:600px;height:400px;border:0;";
  const messages: MarkdownEditorRuntimeMessage[] = [];
  const receive = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return;
    const message = parseMarkdownEditorRuntimeMessage(event.data);
    if (message) messages.push(message);
  };
  window.addEventListener("message", receive);
  mounted.push({ frame, stop: () => window.removeEventListener("message", receive) });
  frame.srcdoc = markdownEditorRuntimeHtml;
  document.body.append(frame);
  await expect.poll(() => messages.some((message) => message.type === "bridgeReady")).toBe(true);
  const send = (message: MarkdownEditorHostMessage) =>
    frame.contentWindow!.postMessage(message, "*");
  return { frame, messages, send };
}

function init(content: string): MarkdownEditorHostMessage {
  return {
    type: "init",
    content,
    docPath: "/repo/notes/today.md",
    appearance: { colorScheme: "dark", tokens: { "--ome-bg": "#101010" } },
    layout: { compact: true, keyboardBar: true, linkButton: true },
    labels: {
      addRow: "Row",
      addColumn: "Column",
      newColumn: "New",
      checkbox: "Checkbox",
      openLink: "Open link",
      slash: {
        heading: "Heading",
        list: "List",
        checkbox: "Checkbox list",
        table: "Table",
        code: "Code block",
        link: "Link",
        quote: "Quote",
      },
      bar: {
        bold: "Bold",
        italic: "Italic",
        list: "List",
        checkbox: "Checkbox",
        slash: "Insert",
        undo: "Undo",
        hide: "Hide keyboard",
      },
    },
    language: "en",
  };
}

const changes = (messages: MarkdownEditorRuntimeMessage[]) =>
  messages.flatMap((message) => (message.type === "change" ? [message] : []));

const hasReady = (messages: MarkdownEditorRuntimeMessage[]) =>
  messages.some((message) => message.type === "ready");

const askedForImage = (messages: MarkdownEditorRuntimeMessage[], src: string) =>
  messages.some((message) => message.type === "loadImage" && message.src === src);

describe("markdown editor runtime page", () => {
  it("starts from init, sends typed edits with a rising revision, and asks for images", async () => {
    const { frame, messages, send } = await mountRuntime();
    send(init("Hello\n\n![chart](chart.png)\n"));
    await expect.poll(() => hasReady(messages)).toBe(true);
    await expect.poll(() => askedForImage(messages, "chart.png")).toBe(true);

    await userEvent.click(frame, { position: { x: 300, y: 300 } });
    await userEvent.keyboard("{Control>}{Home}{/Control}{End}!");
    await expect
      .poll(() => changes(messages).at(-1)?.content)
      .toBe("Hello!\n\n![chart](chart.png)\n");
    const revisions = changes(messages).map((message) => message.revision);
    expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
    expect(revisions[0]).toBeGreaterThan(0);
  });

  it("takes outside content at the current revision and drops content from an older one", async () => {
    const { messages, send } = await mountRuntime();
    send(init("first\n"));
    await expect.poll(() => hasReady(messages)).toBe(true);
    send({ type: "setContent", content: "stale\n\n![s](stale.png)\n", revision: 5 });
    send({ type: "setContent", content: "second\n\n![p](probe.png)\n", revision: 0 });
    // The page asks for an image once it shows the content that holds it.
    await expect.poll(() => askedForImage(messages, "probe.png")).toBe(true);
    expect(askedForImage(messages, "stale.png")).toBe(false);
    // A change would mean the page echoed outside content back as an edit.
    expect(changes(messages)).toEqual([]);
  });
});
