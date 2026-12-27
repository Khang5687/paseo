import { useEffect, useRef } from "react";
import { createLiveMarkdownEditor, type LiveMarkdownEditor } from "./controller";
import type { LiveMarkdownViewProps } from "./types";

export const LIVE_MARKDOWN_EDITOR_SUPPORTED: boolean = true;

/** The editor in the app's own page, bound to the panel's buffer. */
export function LiveMarkdownView(props: LiveMarkdownViewProps) {
  const { model, active, appearance, layout } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<LiveMarkdownEditor | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const latest = useRef(props);
  latest.current = props;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const initial = latest.current;
    const editor = createLiveMarkdownEditor(host, {
      content: model.getSnapshot().content,
      docPath: initial.docPath,
      appearance: initial.appearance,
      layout: initial.layout,
      labels: initial.labels,
      language: initial.language,
      onChange: (content) => model.edit(content),
      onSave: () => void model.save(),
      loadImage: (src) => latest.current.loadImage(src),
      openFile: (path, fragment) => latest.current.onOpenFile(path, fragment),
      openExternal: (url) => latest.current.onOpenExternal(url),
    });
    editorRef.current = editor;
    // Edits reach the buffer synchronously, so the buffer differs from the editor only when the
    // file changed outside it. A hidden editor skips those and catches up when it shows.
    const unsubscribe = model.subscribe(() => {
      if (activeRef.current) editor.setContent(model.getSnapshot().content);
    });
    initial.onReady();
    return () => {
      unsubscribe();
      editor.destroy();
      editorRef.current = null;
    };
  }, [model]);

  useEffect(() => {
    if (active) editorRef.current?.setContent(model.getSnapshot().content);
  }, [active, model]);

  useEffect(() => {
    editorRef.current?.setAppearance(appearance);
  }, [appearance]);

  useEffect(() => {
    editorRef.current?.setLayout(layout);
  }, [layout]);

  return <div ref={hostRef} data-testid="markdown-live-editor" style={HOST_STYLE} />;
}

// Sticky keeps CodeMirror's scrollIntoView inside the editor; see the Source editor's host.
const HOST_STYLE = {
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  overflow: "hidden",
  position: "sticky",
  display: "flex",
  flexDirection: "column",
} as const;
