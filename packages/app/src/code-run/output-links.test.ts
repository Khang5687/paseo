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
