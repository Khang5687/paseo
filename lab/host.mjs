// Lab only. A client of the lab's host.
import { randomUUID } from "node:crypto";

export async function connect(module, left = 60) {
  const { DaemonClient } = await import(module);
  const client = new DaemonClient({
    url: "ws://127.0.0.1:6812/ws",
    clientId: `lab-${randomUUID()}`,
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
    return connect(module, left - 1);
  }
}
