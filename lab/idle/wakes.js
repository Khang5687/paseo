// Lab only, never shipped. The first import of the app: says what wakes the page by itself, and how often.
// With RECORD off it only answers the lab, so the processor time measured with it is the app's own.
const RECORD = false;
const PlainWebSocket = globalThis.WebSocket;
const plainTimeout = globalThis.setTimeout;
let log = null;
const fresh = () => ({
  since: performance.now(),
  timers: {},
  frames: {},
  news: {},
  sent: {},
  fetched: {},
  commits: 0,
  causes: {},
});
const add = (table, key, ms = 0, size = 0) => {
  const row = (table[key] ??= [0, 0, 0]);
  row[0] += 1;
  row[1] += ms;
  row[2] += size;
};
/** Who asked for the timer: the first callers outside this file. */
const callers = () =>
  String(new Error().stack)
    .split("\n")
    .slice(3, 8)
    .map((line) =>
      line
        .trim()
        .replace(/^at /, "")
        .replace(/address at |https?:\/\/[^/]+|_expo\/static\/js\/web\//g, ""),
    )
    .join(" < ");
const timed = (table, key, run) =>
  function (...args) {
    if (!log) return run.apply(this, args);
    const start = performance.now();
    try {
      return run.apply(this, args);
    } finally {
      if (log) add(log[table], key, performance.now() - start);
    }
  };
if (RECORD) {
  for (const kind of ["setInterval", "setTimeout"]) {
    const plain = globalThis[kind];
    globalThis[kind] = function (run, ms, ...rest) {
      if (typeof run !== "function") return plain(run, ms, ...rest);
      const key = `${kind} ${Math.round(ms ?? 0)} ${run.name} | ${callers()}`;
      return plain(timed("timers", key, run), ms, ...rest);
    };
  }
  const plainFrame = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (run) =>
    plainFrame(timed("frames", `${run.name} | ${callers()}`, run));
  const kindOf = (data) => {
    if (typeof data !== "string") return "binary";
    const types = data.slice(0, 600).match(/"(?:type|kind)":"[^"]+"/g);
    if (!types) return data.slice(0, 20);
    return types
      .slice(0, 4)
      .map((found) => found.split('"')[3])
      .join("/");
  };
  const sizeOf = (data) => data.length ?? data.byteLength ?? data.size ?? 0;
  globalThis.WebSocket = class extends PlainWebSocket {
    constructor(url, ...rest) {
      super(url, ...rest);
      if (log) add(log.news, `open ${String(url).slice(0, 60)}`);
      this.addEventListener("message", ({ data }) => {
        if (log) add(log.news, kindOf(data), 0, sizeOf(data));
      });
    }
    send(data) {
      if (log) add(log.sent, kindOf(data), 0, sizeOf(data));
      super.send(data);
    }
  };
  const plainFetch = globalThis.fetch;
  globalThis.fetch = function (input, ...rest) {
    if (log) add(log.fetched, String(input?.url ?? input).slice(0, 100));
    return plainFetch.call(this, input, ...rest);
  };
}

const nameOf = ({ type }) => {
  const component = type?.render ?? type?.type?.render ?? type?.type ?? type;
  return component?.displayName || component?.name || "(no name)";
};
const isComponent = (fiber) => [0, 1, 11, 14, 15].includes(fiber.tag);
/** Notes each component that drew by itself, not because its parent did. */
function causes(fiber, parentRan, path) {
  const before = fiber.alternate;
  const ran = isComponent(fiber) && Boolean(fiber.flags & 1);
  const name = isComponent(fiber) ? nameOf(fiber) : "";
  if (ran && before && !parentRan) add(log.causes, `${path} > ${name}`);
  if (before && before.child === fiber.child) return;
  const next = name ? `${path.split(" > ").slice(-3).join(" > ")} > ${name}` : path;
  for (let child = fiber.child; child; child = child.sibling)
    causes(child, isComponent(fiber) ? ran : parentRan, next);
}
let awaited = null;
const holds = (text, words) => typeof text === "string" && text.includes(words);
function has(fiber, words) {
  for (let node = fiber; node; node = node.sibling) {
    if (node.tag === 22 && node.memoizedState !== null) continue; // hidden
    const props = node.memoizedProps;
    if ([props, props?.children, props?.text, props?.message].some((text) => holds(text, words)))
      return true;
    if (node.child && has(node.child, words)) return true;
  }
  return false;
}
let lastRoot = null;
const roots = new Set();
function lookFor(root) {
  if (!awaited || !has(root.current.child, awaited.words)) return;
  const { resolve } = awaited;
  awaited = null;
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(Date.now())));
}
globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__ ??= {
  supportsFiber: true,
  renderers: new Map(),
  inject: () => 1,
  onCommitFiberUnmount() {},
  onPostCommitFiberRoot() {},
  onCommitFiberRoot(_id, root) {
    lastRoot = root;
    roots.add(root);
    if (log) {
      log.commits += 1;
      if (RECORD) causes(root.current, false, "");
    }
    lookFor(root);
  },
};

/** Every loading circle and looping view that is mounted, on screen or not, and who put it there. */
function moving() {
  const found = [];
  const walk = (fiber, path, hidden) => {
    for (let node = fiber; node; node = node.sibling) {
      const name = isComponent(node) ? nameOf(node) : "";
      const host = typeof node.type === "string" ? node.type : "";
      const id = node.memoizedProps?.testID;
      const label = name || (id && `#${id}`);
      const next = label && label !== "(no name)" && label !== path.at(-1) ? [...path, label] : path;
      const off = hidden || (node.tag === 22 && node.memoizedState !== null);
      if (/progress|indicator|lottie|refresh/i.test(host))
        found.push(`${host}${off ? " (hidden)" : ""}${node.memoizedProps?.animating === false ? " (still)" : ""}: ${next.slice(-22).join(" > ")}`);
      else if (/skeleton|ring|shimmer|loader|blink|pulse/i.test(name) && node.child)
        found.push(`<${name}>${off ? " (hidden)" : ""}: ${next.slice(-14).join(" > ")}`);
      if (node.child) walk(node.child, next, off);
    }
  };
  for (const root of roots) walk(root.current.child, [], false);
  return found;
}

/** Where the middles of the views whose testID starts so are, in density-independent points. */
const where = async ({ start }) => {
  const found = [];
  const walk = (fiber) => {
    for (let node = fiber; node; node = node.sibling) {
      const id = node.memoizedProps?.testID;
      if (typeof node.type === "string" && typeof id === "string" && id.startsWith(start))
        found.push([id, node.stateNode?.canonical?.publicInstance]);
      if (node.child) walk(node.child);
    }
  };
  for (const root of roots) walk(root.current.child);
  const placed = await Promise.all(
    found.map(
      ([id, view]) =>
        new Promise((resolve) => {
          if (!view) return resolve(null);
          view.measureInWindow((x, y, width, height) =>
            resolve({ id, x: x + width / 2, y: y + height / 2 }),
          );
        }),
    ),
  );
  return placed.filter(Boolean);
};
/** The next switch to another workspace from the sidebar: from the press to its chat on screen. */
const nextSwitch = () =>
  new Promise((resolve) => {
    const { runAfterActiveSwitch } = require("./mobile-panels/switch-activity");
    const giveUp = Date.now() + 20_000;
    const look = () => {
      const start = Date.now();
      let waited = false;
      let isIdle = false;
      runAfterActiveSwitch(() => {
        if (waited) resolve(Date.now() - start);
        else isIdle = true;
      });
      waited = true;
      if (!isIdle) return;
      if (start > giveUp) resolve(null);
      else plainTimeout(look, 4);
    };
    look();
  });

const commands = {
  moving,
  where,
  nextSwitch,
  start: () => void (log = fresh()),
  stop: () => {
    const done = log;
    log = null;
    const top = (table) =>
      Object.entries(table)
        .sort((a, b) => b[1][1] - a[1][1] || b[1][0] - a[1][0])
        .slice(0, 80);
    return {
      seconds: (performance.now() - done.since) / 1000,
      commits: done.commits,
      timers: top(done.timers),
      frames: top(done.frames),
      news: top(done.news),
      sent: top(done.sent),
      fetched: top(done.fetched),
      causes: top(done.causes),
    };
  },
  /** When `words` stood on the screen, on this device's clock. */
  shown: ({ words }) =>
    new Promise((resolve) => {
      awaited = { words, resolve };
      if (lastRoot) lookFor(lastRoot);
      plainTimeout(() => resolve(null), 40_000);
    }),
  addHost: ({ serverId, endpoint }) =>
    require("./runtime/host-runtime")
      .getHostRuntimeStore()
      .upsertDirectConnection({ serverId, endpoint, label: "Lab" })
      .then(() => null),
  go: (chat) =>
    void require("./stores/navigation-active-workspace-store").navigateToWorkspace(chat),
};
globalThis.__idle = commands;

// The emulator's lab asks over a socket of its own. On the desktop it asks over DevTools.
if (typeof document === "undefined") {
  const connect = () => {
    const socket = new PlainWebSocket("ws://localhost:6900");
    socket.onopen = () => socket.send(JSON.stringify({ hello: true }));
    socket.onclose = () => plainTimeout(connect, 1000);
    socket.onerror = () => {};
    socket.onmessage = async ({ data }) => {
      const { id, name, args } = JSON.parse(data);
      try {
        const value = await commands[name](args ?? {});
        socket.send(JSON.stringify({ id, value: value ?? null }));
      } catch (error) {
        socket.send(JSON.stringify({ id, error: String(error?.stack ?? error) }));
      }
    };
  };
  connect();
}
