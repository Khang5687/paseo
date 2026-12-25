// Both sides send at once, so the notes about arrived pieces land between the pieces of the other
// side's own big messages.
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  integer,
  record,
} from "fast-check";
import { expect, test } from "vitest";
import { FrameTransport, type TransportFrame } from "./frame-transport.js";
import { createNodeDeflateRawCodec } from "./node-frame-codec.js";

interface Side {
  transport: FrameTransport;
  got: string[];
  notes: number;
  failures: unknown[];
}

const FRAME = 1024;
const NOTE_KIND = 3;

/** Two ends with a wire that hands over one frame at a time, in order. */
function connect(compress: boolean, reports: boolean): { client: Side; daemon: Side } {
  const make = (other: () => Side): Side => {
    let wire = Promise.resolve();
    const side: Side = {
      got: [],
      notes: 0,
      failures: [],
      transport: new FrameTransport({
        frameBytes: FRAME,
        minCompressBytes: 256,
        send: (frame) => {
          const copy = typeof frame === "string" ? frame : frame.slice();
          if (typeof copy !== "string" && copy.byteLength === 4 && copy[2] === NOTE_KIND)
            side.notes += 1;
          const before = wire;
          const carry = async () => {
            await before;
            await new Promise((resolve) => setImmediate(resolve));
            try {
              await other().transport.receive(copy);
            } catch (error) {
              other().failures.push(error);
            }
          };
          wire = carry();
          return wire;
        },
        deliver: (frame: TransportFrame) =>
          side.got.push(typeof frame === "string" ? frame : new TextDecoder().decode(frame)),
        onProtocolError: (error) => side.failures.push(error),
        onFailure: (error) => side.failures.push(error),
      }),
    };
    side.transport.enabled = true;
    side.transport.background = true;
    if (compress) side.transport.codec = createNodeDeflateRawCodec();
    return side;
  };
  const client: Side = make(() => daemon);
  const daemon: Side = make(() => client);
  daemon.transport.reportsProgress = reports;
  return { client, daemon };
}

const messages = array(
  record({ size: integer({ min: 0, max: 9 * FRAME }), binary: boolean(), background: boolean() }),
  { minLength: 1, maxLength: 6 },
);

test("rule: whatever both sides send at once, every message arrives whole and the link lives", async () => {
  let seen = 0;
  await assertProperty(
    asyncProperty(messages, messages, boolean(), boolean(), async (up, down, compress, reports) => {
      const { client, daemon } = connect(compress, reports);
      const text = (size: number, index: number) =>
        Array.from({ length: size }, (_, at) =>
          String.fromCharCode(97 + ((at * 7 + index + (at >> 3)) % 26)),
        ).join("");
      const sendAll = (side: Side, list: typeof up, isDaemon: boolean) =>
        list.map((message, index) => {
          const body = `m${index}:${text(message.size, index)}`;
          return side.transport.send(message.binary ? new TextEncoder().encode(body) : body, {
            background: isDaemon && message.background,
          });
        });
      await Promise.all([...sendAll(client, up, false), ...sendAll(daemon, down, true)]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const bodies = (list: typeof up) =>
        list.map(({ size }, index) => `m${index}:${text(size, index)}`);
      expect([...client.failures, ...daemon.failures]).toEqual([]);
      expect(daemon.got).toEqual(bodies(up));
      expect(client.got.toSorted()).toEqual(bodies(down).toSorted());
      expect(client.notes).toBe(0);
      if (!reports) expect(daemon.notes).toBe(0);
      seen += daemon.notes;
    }),
    { numRuns: 200 },
  );
  expect(seen).toBeGreaterThan(0);
}, 120_000);
