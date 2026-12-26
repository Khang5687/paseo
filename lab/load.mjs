// load.mjs <variant> <agentId>: another client that always has three requests for pages of the chat open.
import { connect } from "./host.mjs";

const [variant, agentId] = process.argv.slice(2);
const client = await connect(variant);
async function ask() {
  for (;;) {
    let cursor;
    for (let page = 0; page < 10; page += 1) {
      const result = await client.fetchAgentTimeline(agentId, {
        direction: cursor ? "before" : "tail",
        limit: 200,
        timeout: 120_000,
        ...(cursor ? { cursor } : {}),
      });
      cursor = result.startCursor ?? undefined;
      if (!cursor) break;
    }
  }
}
await Promise.all([ask(), ask(), ask()]);
