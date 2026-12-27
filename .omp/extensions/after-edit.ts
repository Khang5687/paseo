// Fork-only (Khang5687/paseo); never upstreamed.
// Oh My Pi loads this in every chat that works in this repo. After an edit it starts the type check
// and the linter in the edited checkout, so they are done before the agent asks for them
// (scripts/fork-after-edit.mjs).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const EDIT_TOOLS = new Set(["edit", "write", "ast_edit"]);
const CHECKED = /[^\s"'`]+\.(?:[cm]?[jt]sx?|json)\b/g;
const SCRIPT = path.join(import.meta.dirname, "../../scripts/fork-after-edit.mjs");

interface ToolResult {
  toolName: string;
  input: Record<string, unknown>;
}

interface ExtensionApi {
  on(event: "tool_result", handler: (event: ToolResult, context: { cwd: string }) => void): void;
}

/** The checkout of this repo that holds `file`. */
function checkoutOf(file: string): string | null {
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (!existsSync(path.join(dir, ".git"))) continue;
    return existsSync(path.join(dir, "packages/protocol/package.json")) ? dir : null;
  }
  return null;
}

/** The files a tool call names: a path, or the `open` headers of an edit. */
function editedFiles({ input }: ToolResult): string[] {
  const headers = String(input.input ?? "").match(/^@{2}:open .+$/gm) ?? [];
  const { content: _content, input: _input, ...named } = input;
  return [...headers, JSON.stringify(named)].flatMap((text) => text.match(CHECKED) ?? []);
}

export default function afterEdit(pi: ExtensionApi): void {
  pi.on("tool_result", (event, { cwd }) => {
    if (!EDIT_TOOLS.has(event.toolName)) return;
    const checkouts = new Set(
      editedFiles(event).map((file) => checkoutOf(path.resolve(cwd, file))),
    );
    for (const checkout of checkouts) {
      if (!checkout) continue;
      const child = spawn("node", [SCRIPT], { cwd: checkout, detached: true, stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
    }
  });
}
