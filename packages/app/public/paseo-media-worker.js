// Gives the browser's video player an address with Range support for a file on a host. The page
// that opened the file answers each request; this worker only carries it. The app's side is
// src/media-stream/address.web.ts.
const PREFIX = "/__paseo_media__/";
// A page of the app that has opened no file yet does not listen, and would leave the asker waiting.
const PAGE_TIMEOUT_MS = 10_000;

self.addEventListener("install", (event) => {
  self.skipWaiting();
  // Everything else goes to the network without waking this worker.
  event.addRoutes?.({
    condition: { not: { urlPattern: { pathname: `${PREFIX}*` } } },
    source: "network",
  });
});

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// A page that was reloaded with Shift has no worker until it asks.
self.addEventListener("message", (event) => {
  if (event.data === "claim") event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const { pathname } = new URL(event.request.url);
  if (pathname.startsWith(PREFIX)) {
    event.respondWith(Promise.race([answer(event, pathname.slice(PREFIX.length)), refuseLate()]));
  }
});

function refuseLate() {
  return new Promise((resolve) => {
    setTimeout(() => resolve(new Response(null, { status: 404 })), PAGE_TIMEOUT_MS);
  });
}

/** Asks only the page the player is in, so an address opens nothing in another tab or as a page. */
async function answer(event, path) {
  const page = event.request.mode !== "navigate" && (await self.clients.get(event.clientId));
  if (!page) return new Response(null, { status: 404 });
  const { port1: port, port2 } = new MessageChannel();
  return new Promise((resolve) => {
    let body;
    port.addEventListener("message", ({ data }) => {
      if (data.type === "head") {
        const stream = new ReadableStream(
          {
            start(controller) {
              body = controller;
            },
            pull() {
              port.postMessage("pull");
            },
            cancel() {
              port.postMessage("cancel");
              port.close();
            },
          },
          { highWaterMark: 0 },
        );
        const { status, headers, hasBody } = data;
        resolve(new Response(hasBody ? stream : null, { status, headers }));
      } else if (data.type === "chunk") {
        body.enqueue(data.bytes);
      } else {
        port.close();
        if (data.type === "end") body.close();
        else body.error(new Error("The host stopped sending the file."));
      }
    });
    port.start();
    const { method, headers } = event.request;
    page.postMessage(
      {
        type: "paseo-media",
        path,
        request: { method, range: headers.get("range"), ifRange: headers.get("if-range") },
      },
      [port2],
    );
  });
}
