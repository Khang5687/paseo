import {
  array,
  assert as assertProperty,
  constantFrom,
  integer,
  oneof,
  property,
  string,
  tuple,
} from "fast-check";
import { expect, test } from "vitest";
import { splitOutputLinks } from "./output-links";

const urls = (output: string) =>
  splitOutputLinks(output)
    .filter((segment) => segment.isUrl)
    .map((segment) => segment.text);

test("finds a long sign-in address whole and keeps the text around it", () => {
  const url = `https://accounts.google.com/o/oauth2/v2/auth?client_id=309-n24.apps.googleusercontent.com&redirect_uri=http%3A%2F%2F127.0.0.1%3A47613%2F&state=p1_${"a".repeat(400)}`;
  const output = `1. Open this link:\n\n   ${url}\n\n2. Sign in.`;
  expect(urls(output)).toEqual([url]);
  expect(
    splitOutputLinks(output)
      .map((segment) => segment.text)
      .join(""),
  ).toBe(output);
});

test("rule: every address in the output is one whole link, and no word of the output is lost", () => {
  const signs = constantFrom(..."abcdef0123456789_-%&=/?+#~,:.@", "://");
  // Without `size` no string gets longer than 10.
  const query = string({ unit: signs, maxLength: 500, size: "max" });
  const host = constantFrom("accounts.google.com", "127.0.0.1:47613", "localhost:8081", "paseo.sh");
  const address = tuple(
    constantFrom("http", "https"),
    host,
    query,
    integer({ min: 0, max: 9 }),
  ).map(([scheme, name, rest, last]) => `${scheme}://${name}/${rest}${last}`);
  const words = oneof(
    constantFrom("See", "(", "Đổi màu 🙂", "1. Open this link:", "http://", "a.b.c", "'x'", ""),
    string({ maxLength: 20 }).filter((text) => !text.includes("://")),
  );
  const around = constantFrom(" ", "\n", "\n\n   ");
  const run = property(array(tuple(words, around, address, around)), (parts) => {
    const output = parts.flat().join("");
    expect(urls(output)).toEqual(parts.map(([, , link]) => link));
    const segments = splitOutputLinks(output);
    expect(segments.map((segment) => segment.text).join("")).toBe(output);
    for (const { text, start } of segments) expect(output.startsWith(text, start)).toBe(true);
  });
  assertProperty(run);
});

test("leaves the punctuation around an address out", () => {
  expect(urls('See https://paseo.sh/docs. (http://127.0.0.1:8080/), "https://a.b/c?d=1"')).toEqual([
    "https://paseo.sh/docs",
    "http://127.0.0.1:8080/",
    "https://a.b/c?d=1",
  ]);
});

test("output without an address stays one piece", () => {
  expect(splitOutputLinks("done\nhttps:// is not an address")).toEqual([
    { text: "done\nhttps:// is not an address", start: 0, isUrl: false },
  ]);
  expect(splitOutputLinks("")).toEqual([]);
});
