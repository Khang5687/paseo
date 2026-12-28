// Lab only. The chats of world.mjs, and what the fake agent-home says about two of them. Writes /tmp/world.json.
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

const { DaemonClient } = await import(process.argv[2]);
async function connect(left = 60) {
  const client = new DaemonClient({
    url: "ws://127.0.0.1:6812/ws",
    clientId: `seed-${randomUUID()}`,
    clientType: "cli",
    appVersion: "0.99.0",
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
    return client;
  } catch (error) {
    if (left === 0) throw error;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return connect(left - 1);
  }
}
const client = await connect();
const { seedWorld } = await import("/tmp/lab/world.mjs");
const world = await seedWorld(client, "/tmp/lab-projects");
mkdirSync("/tmp/lab-agent-home", { recursive: true });
writeFileSync(`/tmp/lab-agent-home/handover-${world.id("Release manager")}`, JSON.stringify(world.check(["Manager", "Same project"])));
writeFileSync(`/tmp/lab-agent-home/handover-${world.id("School manager")}`, JSON.stringify(world.check()));
const serverId = client.getLastServerInfoMessage()?.serverId;
if (!serverId) throw new Error("the daemon did not say its server id");
writeFileSync("/tmp/world.json", JSON.stringify({ serverId, chats: world.chats }));
console.log(serverId, world.chats);
await client.close();
process.exit(0);
