import type { EditorState } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";

export type LinkTarget =
  | { kind: "external"; url: string }
  | { kind: "file"; path: string; fragment: string | null };

// Two letters at least: `C:` starts a Windows path.
const EXTERNAL = /^[a-z][a-z0-9+.-]+:/i;
const WINDOWS_DRIVE = /^[A-Za-z]:(?=\/)/;
const UNSAFE = /^(javascript|vbscript|data|file):/i;

function normalize(path: string): string {
  const drive = WINDOWS_DRIVE.exec(path)?.[0] ?? "";
  const parts: string[] = [];
  for (const part of path.slice(drive.length).split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "." && part !== "") parts.push(part);
  }
  return `${drive}/${parts.join("/")}`;
}

/**
 * Where a link written in the document at `docPath` goes: an outside URL, or a file resolved
 * against the document's folder. Null for a link to a place in the same document, a link that
 * could run script, or a relative link in a document with no path.
 */
export function resolveLinkTarget(href: string, docPath: string | null): LinkTarget | null {
  const trimmed = href.trim().replace(/^<|>$/g, "");
  if (!trimmed || trimmed.startsWith("#")) return null;
  if (UNSAFE.test(trimmed)) return null;
  if (EXTERNAL.test(trimmed)) return { kind: "external", url: trimmed };
  const hash = trimmed.indexOf("#");
  const rawPath = hash === -1 ? trimmed : trimmed.slice(0, hash);
  const rawFragment = hash === -1 ? null : trimmed.slice(hash + 1);
  let path: string;
  let fragment: string | null;
  try {
    path = decodeURIComponent(rawPath);
    fragment = rawFragment ? decodeURIComponent(rawFragment) : null;
  } catch {
    return null;
  }
  if (path.startsWith("/") || WINDOWS_DRIVE.test(path)) {
    return { kind: "file", path: normalize(path), fragment };
  }
  if (!docPath) return null;
  const folder = docPath.slice(0, docPath.lastIndexOf("/") + 1);
  return { kind: "file", path: normalize(`${folder}${path}`), fragment };
}

/** The target written in the link under the cursor, for `[text](target)`, `<url>` and bare URLs. */
export function linkHrefAt(state: EditorState): string | null {
  const selection = state.selection.main;
  if (!selection.empty) return null;
  const tree = syntaxTree(state);
  for (const side of [-1, 1] as const) {
    for (
      let node: SyntaxNode | null = tree.resolveInner(selection.head, side);
      node;
      node = node.parent
    ) {
      if (node.name === "Link" || node.name === "Autolink") {
        const url = node.getChild("URL");
        return url ? state.sliceDoc(url.from, url.to) : null;
      }
      if (node.name === "URL") return state.sliceDoc(node.from, node.to);
    }
  }
  return null;
}
