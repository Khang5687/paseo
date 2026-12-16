import type { FileEditorModel } from "../source/editor/model";
import type {
  LiveMarkdownAppearance,
  LiveMarkdownLabels,
  LiveMarkdownLanguage,
  LiveMarkdownLayout,
} from "./controller";

/** The platform view of the live editor: the app's page on web, a WebView on the phone. */
export interface LiveMarkdownViewProps {
  model: FileEditorModel;
  docPath: string | null;
  /** Hidden while Source shows; a hidden editor catches up when it shows again. */
  active: boolean;
  appearance: LiveMarkdownAppearance;
  layout: LiveMarkdownLayout;
  labels: LiveMarkdownLabels;
  language: LiveMarkdownLanguage;
  loadImage(src: string): Promise<string | null>;
  onOpenFile(path: string, fragment: string | null): void;
  onOpenExternal(url: string): void;
  /** The editor shows the file. */
  onReady(): void;
}
