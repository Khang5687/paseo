import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { createTempDirSync, removeTempDirSync } from "../../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { openDaemonDatabase } from "../../../database/index.js";
import { SearchThread } from "./search-thread.js";
import { LOCAL_HOST, messageSearchSchema } from "./store.js";

it("fails the search when its thread cannot read the index, and starts a new thread for the next", async () => {
  const home = createTempDirSync("paseo-search-thread-", { cleanup: "manual" });
  onTestFinished(() => removeTempDirSync(home));
  const file = path.join(home, "messages.db");
  const thread = new SearchThread(file);
  const search = () =>
    thread.run("matchAgents", { match: '"parser"', contains: [] }, {}, LOCAL_HOST);
  const [first, second] = await Promise.allSettled([search(), search()]);
  expect([first.status, second.status]).toEqual(["rejected", "rejected"]);

  const database = openDaemonDatabase({
    path: file,
    modules: [messageSearchSchema],
    logger: createTestLogger(),
  });
  expect(await search()).toEqual([]);
  await thread.close();
  database.close();
});
