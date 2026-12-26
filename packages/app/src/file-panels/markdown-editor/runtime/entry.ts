import { createLiveMarkdownEditor, type LiveMarkdownEditor } from "../controller";
import {
  parseMarkdownEditorHostMessage,
  type MarkdownEditorHostMessage,
  type MarkdownEditorRuntimeMessage,
} from "./messages";

declare global {
  interface Window {
    ReactNativeWebView?: {
      postMessage?: (data: string) => void;
    };
    __PASEO_MARKDOWN_EDITOR_RECEIVE__?: (message: unknown) => void;
  }
}

function sendToHost(message: MarkdownEditorRuntimeMessage): void {
  window.ReactNativeWebView?.postMessage?.(JSON.stringify(message));
  if (window.parent !== window) window.parent.postMessage(message, "*");
}

let editor: LiveMarkdownEditor | null = null;
/** Counts the user's edits; see the revision rule in `./messages`. */
let revision = 0;
const imageWaiters = new Map<string, ((url: string | null) => void)[]>();

function loadImage(src: string): Promise<string | null> {
  // Not Promise.withResolvers: the page runs in WebViews back to iOS 15.
  return new Promise((resolve) => {
    const waiters = imageWaiters.get(src);
    if (waiters) {
      waiters.push(resolve);
      return;
    }
    imageWaiters.set(src, [resolve]);
    sendToHost({ type: "loadImage", src });
  });
}

function receive(value: unknown): void {
  const message: MarkdownEditorHostMessage | null = parseMarkdownEditorHostMessage(value);
  if (!message) return;
  switch (message.type) {
    case "init":
      if (editor) return;
      editor = createLiveMarkdownEditor(document.getElementById("editor")!, {
        content: message.content,
        docPath: message.docPath,
        appearance: message.appearance,
        layout: message.layout,
        labels: message.labels,
        language: message.language,
        onChange: (content) => {
          revision += 1;
          sendToHost({ type: "change", content, revision });
        },
        loadImage,
        openFile: (path, fragment) => sendToHost({ type: "openFile", path, fragment }),
        openExternal: (url) => sendToHost({ type: "openExternal", url }),
      });
      document.body.style.background = message.appearance.tokens["--ome-bg"] ?? "";
      sendToHost({ type: "ready" });
      return;
    case "setContent":
      if (message.revision === revision) editor?.setContent(message.content);
      return;
    case "setAppearance":
      editor?.setAppearance(message.appearance);
      document.body.style.background = message.appearance.tokens["--ome-bg"] ?? "";
      return;
    case "setLayout":
      editor?.setLayout(message.layout);
      return;
    case "image": {
      const waiters = imageWaiters.get(message.src) ?? [];
      imageWaiters.delete(message.src);
      for (const resolve of waiters) resolve(message.url);
      return;
    }
  }
}

window.__PASEO_MARKDOWN_EDITOR_RECEIVE__ = receive;
window.addEventListener("message", (event) => {
  if (event.source === window.parent && window.parent !== window) receive(event.data);
});

sendToHost({ type: "bridgeReady" });
