import { createContext } from "react";

/** Shared streaming state for Markdown sub-renderers (pending links, fences, Mermaid diagrams). */
export const MarkdownStreamingContext = createContext(false);
