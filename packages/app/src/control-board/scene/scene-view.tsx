import { useCallback, useEffect, useRef } from "react";
import { StyleSheet } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { sceneRuntimeHtml } from "./runtime/html.gen";
import { parseSceneRuntimeMessage, sceneInjection } from "./runtime/messages";
import type { SceneViewProps } from "./scene-view-types";

// The scene in a WebView. The page never navigates; anything but the first load of the inert
// document is refused. iOS and Android may kill the page at any time: the host remounts this view.
const SOURCE = { html: sceneRuntimeHtml, baseUrl: "about:blank" };
const ORIGIN_WHITELIST = ["*"];

function allowNavigation(request: { url: string }): boolean {
  return request.url.startsWith("about:");
}

export function SceneView({ sendRef, onMessage, onGone }: SceneViewProps) {
  const webViewRef = useRef<WebView | null>(null);

  useEffect(() => {
    sendRef.current = (message) => {
      webViewRef.current?.injectJavaScript(sceneInjection(message));
    };
    return () => {
      sendRef.current = null;
    };
  }, [sendRef]);

  const handleMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let value: unknown;
      try {
        value = JSON.parse(event.nativeEvent.data);
      } catch {
        return;
      }
      const message = parseSceneRuntimeMessage(value);
      if (message) onMessage(message);
    },
    [onMessage],
  );

  return (
    <WebView
      ref={webViewRef}
      testID="board-scene-webview"
      source={SOURCE}
      originWhitelist={ORIGIN_WHITELIST}
      onShouldStartLoadWithRequest={allowNavigation}
      onMessage={handleMessage}
      onContentProcessDidTerminate={onGone}
      onRenderProcessGone={onGone}
      javaScriptEnabled
      domStorageEnabled={false}
      cacheEnabled={false}
      incognito
      setSupportMultipleWindows={false}
      scrollEnabled={false}
      bounces={false}
      overScrollMode="never"
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      style={styles.web}
      containerStyle={styles.web}
    />
  );
}

const styles = StyleSheet.create({
  web: {
    flex: 1,
    backgroundColor: "transparent",
  },
});
