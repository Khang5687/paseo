import { useCallback, useEffect, useRef } from "react";
import { StyleSheet } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { useHtmlPreviewNavigationGuard } from "../html-preview-navigation";
import { markdownEditorRuntimeHtml } from "./runtime/html.gen";
import {
  markdownEditorInjection,
  parseMarkdownEditorRuntimeMessage,
  type MarkdownEditorHostMessage,
} from "./runtime/messages";
import type { LiveMarkdownViewProps } from "./types";

export const LIVE_MARKDOWN_EDITOR_SUPPORTED: boolean = true;

// See html-preview.tsx: an inert base URL and a whitelist that sends every scheme through the
// navigation guard. The editor page never navigates; links go to the app as messages.
const SOURCE = { html: markdownEditorRuntimeHtml, baseUrl: "about:blank" };
const ORIGIN_WHITELIST = ["*"];

/**
 * The editor in a WebView, bound to the panel's buffer. iOS replaces the WebView of a hidden panel,
 * so the page can start over at any time: each `bridgeReady` gets the buffer as it is now.
 */
export function LiveMarkdownView(props: LiveMarkdownViewProps) {
  const { model, active, appearance, layout } = props;
  const webViewRef = useRef<WebView | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const activeRef = useRef(active);
  activeRef.current = active;
  // What the page shows, and the newest edit revision the app has seen from it.
  const page = useRef({ ready: false, revision: 0, content: "" });
  const allowNavigation = useHtmlPreviewNavigationGuard(markdownEditorRuntimeHtml);

  const send = useCallback((message: MarkdownEditorHostMessage) => {
    webViewRef.current?.injectJavaScript(markdownEditorInjection(message));
  }, []);

  const pushContent = useCallback(() => {
    const content = model.getSnapshot().content;
    if (!page.current.ready || !activeRef.current || content === page.current.content) return;
    page.current.content = content;
    send({ type: "setContent", content, revision: page.current.revision });
  }, [model, send]);

  useEffect(() => model.subscribe(pushContent), [model, pushContent]);
  useEffect(() => {
    if (active) pushContent();
  }, [active, pushContent]);
  useEffect(() => {
    if (page.current.ready) send({ type: "setAppearance", appearance });
  }, [appearance, send]);
  useEffect(() => {
    if (page.current.ready) send({ type: "setLayout", layout });
  }, [layout, send]);

  const handleMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let value: unknown;
      try {
        value = JSON.parse(event.nativeEvent.data);
      } catch {
        return;
      }
      const message = parseMarkdownEditorRuntimeMessage(value);
      if (!message) return;
      const current = latest.current;
      switch (message.type) {
        case "bridgeReady": {
          const content = model.getSnapshot().content;
          page.current = { ready: false, revision: 0, content };
          send({
            type: "init",
            content,
            docPath: current.docPath,
            appearance: current.appearance,
            layout: current.layout,
            labels: current.labels,
            language: current.language,
          });
          return;
        }
        case "ready":
          page.current.ready = true;
          current.onReady();
          pushContent();
          return;
        case "change":
          page.current.revision = message.revision;
          page.current.content = message.content;
          model.edit(message.content);
          return;
        case "loadImage":
          current.loadImage(message.src).then(
            (url) => send({ type: "image", src: message.src, url }),
            () => send({ type: "image", src: message.src, url: null }),
          );
          return;
        case "openFile":
          current.onOpenFile(message.path, message.fragment);
          return;
        case "openExternal":
          current.onOpenExternal(message.url);
          return;
      }
    },
    [model, pushContent, send],
  );

  return (
    <WebView
      ref={webViewRef}
      testID="markdown-live-editor"
      style={[styles.webView, { backgroundColor: appearance.tokens["--ome-bg"] }]}
      source={SOURCE}
      originWhitelist={ORIGIN_WHITELIST}
      onShouldStartLoadWithRequest={allowNavigation}
      onMessage={handleMessage}
      // The editor scrolls inside its own page; the WebView itself stays put.
      scrollEnabled={false}
      bounces={false}
      // The editor draws its own bar above the keyboard, and opens the keyboard on a tap.
      hideKeyboardAccessoryView
      keyboardDisplayRequiresUserAction={false}
      automaticallyAdjustContentInsets={false}
      setSupportMultipleWindows={false}
      javaScriptCanOpenWindowsAutomatically={false}
      allowsLinkPreview={false}
      domStorageEnabled={false}
      thirdPartyCookiesEnabled={false}
      cacheEnabled={false}
      incognito
      javaScriptEnabled
    />
  );
}

const styles = StyleSheet.create({
  webView: { flex: 1 },
});
