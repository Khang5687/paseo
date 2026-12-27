// Preloaded with NODE_OPTIONS=--require into every Node process of a test daemon, and the program
// of the ones the test starts itself; Node runs the file once either way. Appends one line per process to PRIVATE_ENV_LOG:
// which of the watched variables it was started with. Names only.
const { appendFileSync } = require("node:fs");
const { isMainThread } = require("node:worker_threads");

const NAMES = [
  "ELEVENLABS_API_KEY",
  "MISTRAL_VIBE_API_KEY",
  "OPENROUTER_API_KEY",
  "PASEO_PRIVATE_ENV",
  "OPENAI_API_KEY",
];

function record(command) {
  const line = {
    command,
    names: NAMES.filter((name) => process.env[name] !== undefined),
    overlay: process.env.OPENROUTER_API_KEY === "test-overlay",
  };
  appendFileSync(process.env.PRIVATE_ENV_LOG, `${JSON.stringify(line)}\n`);
}

if (process.env.PRIVATE_ENV_LOG) {
  const command = `${isMainThread ? "" : "thread "}${process.argv.slice(1).join(" ")}`;
  record(command);
  // Lets a test ask the supervisor and the daemon what their environment holds by now.
  if (isMainThread && /supervisor-entrypoint|daemon-worker/.test(command)) {
    process.on("SIGUSR2", () => record(`now ${command}`));
  }
}

// `node private-env-probe.cjs omp`: enough of OMP's RPC mode for a session to reach its MCP servers.
if (
  process.argv[1] === __filename &&
  process.argv[2] === "omp" &&
  process.argv.includes("--mode")
) {
  const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  send({
    type: "ready",
    protocolVersion: 1,
    supportedProtocolVersions: [1],
    maxFrameBytes: 1048576,
    maxReassembledFrameBytes: 67108864,
  });
  require("node:readline")
    .createInterface({ input: process.stdin })
    .on("line", (line) => {
      const { id, type } = JSON.parse(line);
      const data = { models: [{ provider: "probe", id: "model", name: "Model" }] };
      send({ id, type: "response", command: type, success: true, data });
    });
}
