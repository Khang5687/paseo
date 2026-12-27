import { useEffect, useRef, useState } from "react";
import { parseSceneRuntimeMessage } from "./runtime/messages";
import type { SceneViewProps } from "./scene-view-types";

// The scene in a sandboxed iframe: scripts only, no same origin, so the page cannot reach the app.
// The page (~600 KB) loads through `import()`, so it stays out of the web entry chunk.
let loadedHtml: string | null = null;
let htmlLoad: Promise<string> | null = null;

function loadSceneHtml(): Promise<string> {
  htmlLoad ??= import("./runtime/html.gen").then(
    ({ sceneRuntimeHtml }) => {
      loadedHtml = sceneRuntimeHtml;
      return sceneRuntimeHtml;
    },
    (error: unknown) => {
      htmlLoad = null;
      throw error;
    },
  );
  return htmlLoad;
}

const IFRAME_STYLE = {
  display: "block",
  width: "100%",
  height: "100%",
  border: 0,
  background: "transparent",
} as const;

export function SceneView({ sendRef, onMessage }: SceneViewProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [html, setHtml] = useState(loadedHtml);

  useEffect(() => {
    if (html !== null) return;
    let cancelled = false;
    async function load() {
      try {
        const loaded = await loadSceneHtml();
        if (!cancelled) setHtml(loaded);
      } catch {
        // Leaves the street's window dark; the next mount tries again.
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [html]);

  useEffect(() => {
    sendRef.current = (message) => {
      iframeRef.current?.contentWindow?.postMessage(message, "*");
    };
    return () => {
      sendRef.current = null;
    };
  }, [sendRef]);

  useEffect(() => {
    function receive(event: MessageEvent): void {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const message = parseSceneRuntimeMessage(event.data);
      if (message) onMessage(message);
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [onMessage]);

  if (html === null) return null;
  return (
    <iframe
      ref={iframeRef}
      title=""
      tabIndex={-1}
      aria-hidden
      data-testid="board-scene-frame"
      sandbox="allow-scripts"
      srcDoc={html}
      style={IFRAME_STYLE}
    />
  );
}
