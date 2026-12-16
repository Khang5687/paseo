import { z } from "zod";
import { KEYBOARD_BAR_COMMANDS } from "../format-commands";
import { SLASH_COMMANDS, type SlashCommandId } from "../slash-commands";

/*
 * The phone's editor runs in a WebView. The app and the page talk in these messages: the app sends
 * them with `injectJavaScript`, the page answers with `ReactNativeWebView.postMessage`.
 *
 * Every user edit carries the page's `revision`. Content the app sends names the newest revision
 * it had seen; the page drops it when the user typed since, so a late echo never undoes typing.
 */

const Appearance = z.object({
  colorScheme: z.enum(["light", "dark"]),
  tokens: z.record(z.string(), z.string()),
});

const Layout = z.object({
  compact: z.boolean(),
  keyboardBar: z.boolean(),
  linkButton: z.boolean(),
});

const slashIds = SLASH_COMMANDS.map((command) => command.id) as [
  SlashCommandId,
  ...SlashCommandId[],
];

const Labels = z.object({
  addRow: z.string(),
  addColumn: z.string(),
  newColumn: z.string(),
  checkbox: z.string(),
  openLink: z.string(),
  slash: z.record(z.enum(slashIds), z.string()),
  bar: z.record(z.enum(KEYBOARD_BAR_COMMANDS), z.string()),
});

const Language = z.enum(["en", "zh", "ja", "ko"]);
const Revision = z.number().int().nonnegative();

const HostMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("init"),
    content: z.string(),
    docPath: z.string().nullable(),
    appearance: Appearance,
    layout: Layout,
    labels: Labels,
    language: Language,
  }),
  z.object({ type: z.literal("setContent"), content: z.string(), revision: Revision }),
  z.object({ type: z.literal("setAppearance"), appearance: Appearance }),
  z.object({ type: z.literal("setLayout"), layout: Layout }),
  z.object({ type: z.literal("image"), src: z.string(), url: z.string().nullable() }),
]);

const RuntimeMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("bridgeReady") }),
  z.object({ type: z.literal("ready") }),
  z.object({ type: z.literal("change"), content: z.string(), revision: Revision }),
  z.object({ type: z.literal("loadImage"), src: z.string() }),
  z.object({ type: z.literal("openFile"), path: z.string(), fragment: z.string().nullable() }),
  z.object({ type: z.literal("openExternal"), url: z.string() }),
]);

export type MarkdownEditorHostMessage = z.infer<typeof HostMessage>;
export type MarkdownEditorRuntimeMessage = z.infer<typeof RuntimeMessage>;

export function parseMarkdownEditorHostMessage(value: unknown): MarkdownEditorHostMessage | null {
  const parsed = HostMessage.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parseMarkdownEditorRuntimeMessage(
  value: unknown,
): MarkdownEditorRuntimeMessage | null {
  const parsed = RuntimeMessage.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** A script that hands `message` to the page; safe inside the page's inline script. */
export function markdownEditorInjection(message: MarkdownEditorHostMessage): string {
  const payload = JSON.stringify(message)
    .replace(/<\/script/gi, "<\\/script")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  return `window.__PASEO_MARKDOWN_EDITOR_RECEIVE__ && window.__PASEO_MARKDOWN_EDITOR_RECEIVE__(${payload}); true;`;
}
