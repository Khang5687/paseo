// A plain pipe between the phone and the host that notes when each WebSocket message passed. It changes nothing.
// It runs as its own process: android.mjs stands still while adb works, and the pipe must not.
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { PORT } from "./words.mjs";

export const WIRE_PORT = 6813;
const NOTES = "/tmp/out/wire.jsonl";
/** ms, the same in every process of this machine. */
export const clockNow = () => performance.timeOrigin + performance.now();
/** [ms, "ask" | "answer", request ID, bytes, message type]; an answer's time is that of its last byte. */
export const passedSince = (start) =>
  readFileSync(NOTES, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter(([at]) => at >= start);

function reader(direction) {
  let rest = Buffer.alloc(0);
  let isOpen = false;
  return (chunk) => {
    const at = clockNow();
    rest = rest.length > 0 ? Buffer.concat([rest, chunk]) : chunk;
    if (!isOpen) {
      const end = rest.indexOf("\r\n\r\n");
      if (end < 0) return;
      if (!rest.subarray(0, end).toString("latin1").toLowerCase().includes("websocket")) return;
      isOpen = true;
      rest = rest.subarray(end + 4);
    }
    while (rest.length >= 2) {
      const isMasked = (rest[1] & 128) !== 0;
      let size = rest[1] & 127;
      let head = 2;
      if (size === 126) {
        if (rest.length < 4) return;
        size = rest.readUInt16BE(2);
        head = 4;
      } else if (size === 127) {
        if (rest.length < 10) return;
        size = Number(rest.readBigUInt64BE(2));
        head = 10;
      }
      const mask = isMasked ? rest.subarray(head, head + 4) : null;
      if (isMasked) head += 4;
      if (rest.length < head + size) return;
      const opcode = rest[0] & 15;
      const body = rest.subarray(head, head + size);
      rest = rest.subarray(head + size);
      if (opcode > 2) continue;
      const look = (from, to) => {
        const part = Buffer.from(body.subarray(from, to));
        if (mask) for (let i = 0; i < part.length; i += 1) part[i] ^= mask[(from + i) & 3];
        return part.toString("latin1");
      };
      const text = look(0, 800) + (size > 800 ? look(Math.max(800, size - 600), size) : "");
      const id = /"requestId":"([^"]+)"/.exec(text)?.[1] ?? null;
      const type = [...text.matchAll(/"type":"([a-z_.]+)"/g)].find(([, name]) => name !== "session")?.[1] ?? `opcode ${opcode}`;
      appendFileSync(NOTES, `${JSON.stringify([at, direction, id, size, type])}\n`);
    }
  };
}

export function startWire() {
  writeFileSync(NOTES, "");
  const child = spawn(process.execPath, [import.meta.filename, "pipe"], { stdio: "inherit" });
  child.on("exit", (code) => console.log("FAILED the pipe ended", code));
  process.on("exit", () => child.kill());
}
function pipe() {
  createServer((phone) => {
    const host = connect(PORT, "127.0.0.1");
    for (const socket of [phone, host]) socket.setNoDelay(true);
    const asks = reader("ask");
    const answers = reader("answer");
    phone.on("data", (chunk) => (host.write(chunk), asks(chunk)));
    host.on("data", (chunk) => (phone.write(chunk), answers(chunk)));
    for (const [one, other] of [
      [phone, host],
      [host, phone],
    ]) {
      one.on("close", () => other.destroy());
      one.on("error", () => other.destroy());
    }
  }).listen(WIRE_PORT, "127.0.0.1");
}
if (process.argv[2] === "pipe") pipe();
