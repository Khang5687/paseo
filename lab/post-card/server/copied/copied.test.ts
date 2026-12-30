import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { URL, fileURLToPath } from "node:url";

/** Paseo refuses an import from outside a plugin's folder, so these files of the send card are copies. */
const COPIES = {
  client: ["edit-view.tsx", "learn-switch.tsx", "open-place.ts", "review-parts.tsx", "styles.ts", "work-list.tsx"],
  server: ["caller.ts", "caller.test.ts", "callers.json", "digest.ts", "owner-edits.ts", "owner-edits.test.ts"],
  shared: ["changed-words.ts", "changed-words.test.ts", "notes.ts", "notes.test.ts"],
};
const SEND_CARD = join(homedir(), "working/projects/chatbridge/paseo-plugin");

test("the copies are the send card's files", { skip: !existsSync(SEND_CARD) && "no chatbridge on this machine" }, () => {
  for (const [side, names] of Object.entries(COPIES)) {
    for (const name of names) {
      const here = fileURLToPath(new URL(`../../${side}/copied/${name}`, import.meta.url));
      const there = join(SEND_CARD, side, name);
      const newer = statSync(here).mtimeMs > statSync(there).mtimeMs ? "this copy" : "chatbridge's";
      assert.ok(
        readFileSync(here).equals(readFileSync(there)),
        `${side}/copied/${name} differs from chatbridge's; ${newer} is newer. Change it there, then copy it here.`,
      );
    }
  }
});
