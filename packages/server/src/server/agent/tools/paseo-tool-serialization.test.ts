import { expect, test } from "vitest";
import { addModelVisibleStructuredContent } from "./paseo-tool-serialization.js";

test("emits compact JSON without duplicate *_ids= header lines", () => {
  const result = addModelVisibleStructuredContent({
    content: [],
    structuredContent: {
      providers: [
        { id: "claude", label: "Claude" },
        { id: "zai", label: "ZAI" },
      ],
      totalCount: 2,
      hasMore: false,
    },
  });

  expect(result.content).toHaveLength(1);
  const text = result.content[0]?.type === "text" ? result.content[0].text : "";
  // The fork sends the JSON alone, with no header lines.
  expect(text).toBe(
    '{"providers":[{"id":"claude","label":"Claude"},{"id":"zai","label":"ZAI"}],"totalCount":2,"hasMore":false}',
  );
});
