import assert from "node:assert/strict";
import { test } from "node:test";
import type { PostCard } from "../shared/post";
import { bracesText } from "./wording";

test("one yes for a note as it stands says when it goes out, and how old the ask is", () => {
  const now = Date.now();
  const note = { text: "{b}", start: 0, end: 3 };
  const asked = (over: Partial<PostCard>) => bracesText({ site: "xda", askedAt: now, notBefore: null, ...over } as PostCard, [note], now);
  assert.equal(asked({}), "Post it now, with {b}, as it stands? The agent will not see it.");
  assert.match(asked({ notBefore: now + 60_000 }), /^Post it at .*\d\d:\d\d, with/);
  assert.match(asked({ askedAt: now - 48 * 3600_000 }), /^Asked 2 days ago\. Post it now, with/);
});
