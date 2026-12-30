import type { PluginServerContext } from "@getpaseo/plugin/server";
import { discover, fetchUsage, inputSchema } from "./server/usage.js";

// Paseo passes `host` to a built-in: its own environment, with the variables it keeps from child
// processes. A copy installed as a directory plugin gets none and reads its process environment.
export default function contribute(
  server: PluginServerContext,
  { env }: { env: NodeJS.ProcessEnv } = { env: process.env },
) {
  server.registerUsageSource({
    // The marketplace plugin already registers "openrouter".
    id: "openrouter-host",
    label: "OpenRouter",
    icon: "icon.svg",
    input: inputSchema,
    discover: (scope) => discover(scope, env),
    fetch: (input) => fetchUsage(input, fetch, env),
  });
  return () => {};
}
