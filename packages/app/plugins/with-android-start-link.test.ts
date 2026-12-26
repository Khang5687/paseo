import { expect, it } from "vitest";

const { configureStartLink } = require("./with-android-start-link");

const TEMPLATE = `class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
  }
}
`;

it("takes the link tapped now and forgets an old one before the activity hands it on, once", () => {
  const result = configureStartLink(TEMPLATE);
  expect(result).toBe(`class MainActivity : ReactActivity() {
  override fun onNewIntent(intent: android.content.Intent) {
    setIntent(intent)
    super.onNewIntent(intent)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    val isFromRecents = (intent.flags and android.content.Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
    if (savedInstanceState != null || isFromRecents) intent.data = null
    super.onCreate(null)
  }
}
`);
  expect(configureStartLink(result)).toBe(result);
});

it("fails prebuild when the template has no place for it, or another plugin took it", () => {
  expect(() => configureStartLink("changed template")).toThrow("super.onCreate(null)");
  const taken = TEMPLATE.replace("{\n", "{\n  override fun onNewIntent(intent: Intent) {}\n");
  expect(() => configureStartLink(taken)).toThrow("already has an onNewIntent");
});
