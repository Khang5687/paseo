import { expect, it } from "vitest";

const { configureOldStartLink } = require("./with-android-old-start-link");

it("forgets the old link before the activity hands its intent on, once", () => {
  const source =
    "  override fun onCreate(savedInstanceState: Bundle?) {\n    super.onCreate(null)\n  }\n";
  const result = configureOldStartLink(source);
  expect(result).toBe(
    "  override fun onCreate(savedInstanceState: Bundle?) {\n    if (savedInstanceState != null) intent?.data = null\n    super.onCreate(null)\n  }\n",
  );
  expect(configureOldStartLink(result)).toBe(result);
});

it("fails prebuild when the template has no place for it", () => {
  expect(() => configureOldStartLink("changed template")).toThrow("super.onCreate(null)");
});
