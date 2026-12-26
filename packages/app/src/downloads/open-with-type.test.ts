import { describe, expect, it } from "vitest";
import { openWithType } from "./open-with-type";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

describe("openWithType", () => {
  it.each([
    ["a Word file the host only knows as bytes", "application/octet-stream", DOCX, DOCX],
    ["a PDF", "application/pdf", "application/pdf", "application/pdf"],
    ["a type only the host knows", "font/woff2", null, "font/woff2"],
    ["TypeScript, which Android takes for a video", "text/plain", "video/mp2ts", "text/plain"],
    ["Markdown, which few apps claim", "text/markdown", "text/markdown", "text/plain"],
    ["a web page", "text/html", "text/html", "text/html"],
    ["bytes nobody can name", "application/octet-stream", null, "*/*"],
    ["nothing known", null, null, "*/*"],
  ])("%s", (_name, hostType, typeByName, expected) => {
    expect(openWithType(hostType, typeByName)).toBe(expected);
  });
});
