import { describe, expect, it } from "vitest";
import {
  markdownEditorInjection,
  parseMarkdownEditorHostMessage,
  parseMarkdownEditorRuntimeMessage,
} from "./messages";
import { markdownEditorRuntimeHtml } from "./html.gen";

describe("markdown editor runtime messages", () => {
  it("accepts edits with a revision and rejects malformed ones", () => {
    expect(
      parseMarkdownEditorRuntimeMessage({ type: "change", content: "a", revision: 3 }),
    ).toEqual({ type: "change", content: "a", revision: 3 });
    expect(parseMarkdownEditorRuntimeMessage({ type: "change", content: "a" })).toBeNull();
    expect(
      parseMarkdownEditorRuntimeMessage({ type: "change", content: "a", revision: 1.5 }),
    ).toBeNull();
    expect(parseMarkdownEditorRuntimeMessage({ type: "navigate", url: "x" })).toBeNull();
  });

  it("rejects an init without every label", () => {
    expect(
      parseMarkdownEditorHostMessage({
        type: "init",
        content: "",
        docPath: null,
        appearance: { colorScheme: "dark", tokens: {} },
        layout: { compact: true, keyboardBar: true, linkButton: true },
        labels: { addRow: "Row" },
        language: "en",
      }),
    ).toBeNull();
  });

  it("injects content that cannot end the page's script", () => {
    const injection = markdownEditorInjection({
      type: "setContent",
      content: "</script><script>alert(1)</script>\u2028",
      revision: 0,
    });
    expect(injection).not.toMatch(/<\/script/i);
    expect(injection).not.toContain("\u2028");
    const payload = injection.slice(
      injection.indexOf("(", injection.indexOf("&&")) + 1,
      -"); true;".length,
    );
    expect(parseMarkdownEditorHostMessage(JSON.parse(payload))).toEqual({
      type: "setContent",
      content: "</script><script>alert(1)</script>\u2028",
      revision: 0,
    });
  });
});

describe("markdown editor runtime document", () => {
  it("ships a policy that loads nothing but images", () => {
    expect(markdownEditorRuntimeHtml).toContain("default-src 'none'");
    expect(markdownEditorRuntimeHtml).toContain("connect-src 'none'");
    expect(markdownEditorRuntimeHtml).toContain("img-src data: blob: https:;");
    expect(markdownEditorRuntimeHtml).toContain("font-src 'none'");
    expect(markdownEditorRuntimeHtml).toContain("frame-src 'none'");
    expect(markdownEditorRuntimeHtml).toContain("form-action 'none'");
  });
});
