import { AppState } from "react-native";
import { paseoLoopback, type LoopbackRequest } from "../../modules/paseo-loopback";
import { MediaAddressBook, type FindMediaFile, type MediaAddress } from "./address-book";
import { answerMediaRequest, type MediaAnswer } from "./answer";

type Loopback = NonNullable<typeof paseoLoopback>;

/** False in a phone app built before the module. */
export const canServeMedia: boolean = paseoLoopback !== null;

const book = new MediaAddressBook();
let listening = false;

/**
 * An address on the phone itself, `http://127.0.0.1:<port>/<key>/`, for the system's own player.
 * The native module only accepts connections and moves bytes; every answer is made here.
 */
export async function openMediaAddress(find: FindMediaFile): Promise<MediaAddress> {
  const loopback = paseoLoopback;
  if (!loopback) throw new Error("This app cannot serve media.");
  if (!listening) {
    listening = true;
    loopback.addListener("onRequest", (request) => void serve(loopback, request));
    AppState.addEventListener("change", (state) => {
      // iOS can take the socket away while the app is in the background, and says nothing.
      if (state === "active" && book.size > 0) void reviveListener(loopback);
    });
  }
  const key = book.add(find);
  try {
    const port = await loopback.start(false);
    return {
      base: `http://127.0.0.1:${port}/${key}/`,
      close() {
        book.remove(key);
        if (book.size === 0) loopback.stop();
      },
    };
  } catch (error) {
    book.remove(key);
    throw error;
  }
}

async function reviveListener(loopback: Loopback): Promise<void> {
  await loopback.start(true).catch(() => undefined);
  // The last player may have closed meanwhile.
  if (book.size === 0) loopback.stop();
}

async function serve(loopback: Loopback, { id, head }: LoopbackRequest): Promise<void> {
  try {
    const { path, ...request } = parseRequestHead(head);
    const { status, headers, body } = answerMediaRequest(await book.find(path), request);
    if (!(await loopback.send(id, formatAnswerHead(status, headers))) || !body) return;
    for await (const chunk of body) {
      // False once the player has gone, which is how it jumps: it opens another connection.
      if (!(await loopback.send(id, chunk))) return;
    }
  } catch {
    // The connection closes short of its length, and the player asks again or reports it.
  } finally {
    loopback.end(id);
  }
}

function parseRequestHead(head: string) {
  const [requestLine = "", ...lines] = head.split("\r\n");
  const [method = "", target = ""] = requestLine.split(" ");
  const headers = new Map(
    lines.map((line) => {
      const colon = line.indexOf(":");
      return [line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()] as const;
    }),
  );
  return {
    path: target.slice(1),
    method,
    range: headers.get("range") ?? null,
    ifRange: headers.get("if-range") ?? null,
  };
}

function formatAnswerHead(status: number, headers: MediaAnswer["headers"]): Uint8Array {
  const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`);
  return new TextEncoder().encode(
    `HTTP/1.1 ${status} ${status < 400 ? "OK" : "Error"}\r\n${lines.join("")}connection: close\r\n\r\n`,
  );
}
