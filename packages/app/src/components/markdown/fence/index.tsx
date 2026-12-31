import { createContext, useContext, useMemo, type ReactElement, type ReactNode } from "react";
import { isWeb } from "@/constants/platform";
import { endsInOpenFence } from "../streaming-stabilize";
import { mermaidCodeFenceRenderer } from "./mermaid";
import {
  codeFencePhase,
  createCodeFenceRegistry,
  type CodeFencePhase,
  type CodeFenceRegistry,
  type CodeFenceRenderer,
} from "./registry";
import { splitCodeFences, type CodeFenceSegment, type DrawPlainFence } from "./split";

export type { CodeFence, CodeFencePhase, CodeFenceRegistry, CodeFenceRenderer } from "./registry";
export type { DrawPlainFence, PlainFence } from "./split";
export { FencedCodeBlock } from "./code-block";
export { FenceDrawing } from "./drawing";

/** The built-in renderers plus a surface's own. */
export function createSurfaceCodeFenceRegistry(
  additions: readonly CodeFenceRenderer[] = [],
): CodeFenceRegistry {
  return createCodeFenceRegistry([...additions, mermaidCodeFenceRenderer]);
}

/** The renderers of the Markdown below. Provide another registry to add renderers to a surface. */
export const CodeFenceRegistryContext = createContext(createSurfaceCodeFenceRegistry());

const NO_RENDERERS = createCodeFenceRegistry([]);

const InOpenFenceContext = createContext(false);

/**
 * What to draw for one Markdown document, in order. An engine that can replace a code block itself
 * asks `useRenderedCodeFence` for each of its blocks, and gets the document whole but for the
 * fences `drawPlainFence` takes. Pass a stable `drawPlainFence`; a new one splits again.
 */
export function useCodeFenceSegments(
  markdown: string,
  streaming: boolean,
  drawPlainFence: DrawPlainFence | null = null,
): CodeFenceSegment[] {
  const surfaceRegistry = useContext(CodeFenceRegistryContext);
  const registry = isWeb ? NO_RENDERERS : surfaceRegistry;
  return useMemo(
    () => splitCodeFences(markdown, { registry, streaming, drawPlainFence }),
    [markdown, registry, streaming, drawPlainFence],
  );
}

/** Tells `useRenderedCodeFence` which document its block belongs to. */
export function CodeFenceDocument({
  markdown,
  streaming,
  children,
}: {
  markdown: string;
  streaming: boolean;
  children: ReactNode;
}) {
  // Splitting already phased the fences of engines that cannot replace a code block.
  const inOpenFence = useMemo(
    () => isWeb && streaming && endsInOpenFence(markdown),
    [markdown, streaming],
  );
  return <InOpenFenceContext.Provider value={inOpenFence}>{children}</InOpenFenceContext.Provider>;
}

/**
 * The phase of a code block of the surrounding document, and the element that replaces it, or
 * `null` to keep it.
 */
export function useRenderedCodeFence({
  code,
  language,
  endsDocument,
}: {
  code: string;
  language: string;
  endsDocument: boolean;
}): { phase: CodeFencePhase; element: ReactElement | null } {
  const registry = useContext(CodeFenceRegistryContext);
  const inOpenFence = useContext(InOpenFenceContext);
  const phase = codeFencePhase({ inOpenFence, endsDocument });
  const element = registry.render({
    // The web engine keeps the final line ending that the other engines' fences never had.
    code: code.replace(/\r?\n$/, ""),
    language,
    phase,
  });
  return { phase, element };
}
