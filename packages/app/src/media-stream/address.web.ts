import { MediaAddressBook, type FindMediaFile, type MediaAddress } from "./address-book";
import { answerMediaRequest, type MediaRequest } from "./answer";

// public/paseo-media-worker.js, in browsers and in the desktop app.
const WORKER_URL = "/paseo-media-worker.js";
const PREFIX = "/__paseo_media__/";
const WORKER_TIMEOUT_MS = 10_000;

/** Browsers give a page a service worker only over https or from localhost. */
export const canServeMedia: boolean =
  typeof window !== "undefined" && window.isSecureContext && "serviceWorker" in navigator;

const book = new MediaAddressBook();

if (canServeMedia) {
  navigator.serviceWorker.addEventListener("message", handleMessage);
  navigator.serviceWorker.startMessages();
}

export async function openMediaAddress(find: FindMediaFile): Promise<MediaAddress> {
  await startWorker();
  const key = book.add(find);
  return { base: `${PREFIX}${key}/`, close: () => book.remove(key) };
}

async function startWorker(): Promise<void> {
  const { serviceWorker } = navigator;
  if (serviceWorker.controller) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("The media worker did not start.")),
      WORKER_TIMEOUT_MS,
    );
    serviceWorker.addEventListener(
      "controllerchange",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    claimPage().catch(reject);
  });
}

async function claimPage(): Promise<void> {
  const { serviceWorker } = navigator;
  await serviceWorker.register(WORKER_URL);
  const { active } = await serviceWorker.ready;
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- not a window
  if (!serviceWorker.controller) active?.postMessage("claim");
}

function handleMessage(event: MessageEvent): void {
  const port = event.ports[0];
  if (event.data?.type !== "paseo-media" || !port) return;
  const { path, request } = event.data as { path: string; request: MediaRequest };
  void answer(port, path, request);
}

async function answer(port: MessagePort, path: string, request: MediaRequest): Promise<void> {
  const file = await book.find(path).catch(() => null);
  const { status, headers, body } = answerMediaRequest(file, request);
  port.postMessage({ type: "head", status, headers, hasBody: body !== null });
  if (!body) return;
  const chunks = body[Symbol.asyncIterator]();
  port.addEventListener("message", ({ data }) => {
    if (data === "cancel") {
      port.close();
      void chunks.return?.();
      return;
    }
    void sendNext(port, chunks);
  });
  port.start();
}

async function sendNext(port: MessagePort, chunks: AsyncIterator<Uint8Array>): Promise<void> {
  try {
    const { done, value } = await chunks.next();
    if (done) {
      port.postMessage({ type: "end" });
      return;
    }
    // Copied, because the page keeps its own bytes for a player that asks again.
    const bytes = value.slice();
    port.postMessage({ type: "chunk", bytes }, [bytes.buffer]);
  } catch {
    port.postMessage({ type: "failed" });
  }
}
