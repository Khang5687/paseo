// Lab only, never shipped. Loaded first in the Android bundle: opens the chat, says where things are, and notes when
// the find bar and the marked words change. find.mjs asks for all of it over a socket.
const roots = new Set();
let commits = 0;
globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
  supportsFiber: true,
  renderers: new Map(),
  inject: () => 1,
  onCommitFiberUnmount() {},
  onPostCommitFiberRoot() {},
  onCommitFiberRoot(_id, root) {
    roots.add(root);
    commits += 1;
  },
};
function walk(fiber, visit) {
  for (let node = fiber; node; node = node.sibling) {
    if (visit(node)) return node;
    const found = node.child && walk(node.child, visit);
    if (found) return found;
  }
  return null;
}
const inTree = (visit) => {
  for (const root of roots) {
    const found = root.current.child && walk(root.current.child, visit);
    if (found) return found;
  }
  return null;
};
const HOST = 5; // the tag of a fiber that is a native view
const boxOf = (fiber) =>
  new Promise((resolve) => {
    const node = fiber.stateNode?.node;
    if (!node) return resolve(null);
    setTimeout(() => resolve(null), 2000);
    globalThis.nativeFabricUIManager.measureInWindow(node, (...box) => resolve(box));
  });
const wordsOf = (children) =>
  [children]
    .flat(9)
    .filter((child) => typeof child === "string" || typeof child === "number")
    .join("");
const hostsWith = ({ testID, label }) => {
  const views = [];
  inTree((fiber) => {
    const props = fiber.memoizedProps;
    if (fiber.tag === HOST && props && (testID ? props.testID === testID : props.accessibilityLabel === label))
      views.push(fiber);
    return false;
  });
  return views;
};

const meter = { on: false, start: 0, startLast: 0, log: [], lastChange: 0, word: "", headerBottom: 0 };
/** The find bar's words, and the native text views of the chat that hold a mark, in screen order. */
function look() {
  let status = "";
  let bar = null;
  const marked = [];
  inTree((fiber) => {
    const props = fiber.memoizedProps;
    if (!props) return false;
    if (fiber.tag === HOST) {
      if (props.accessibilityLabel === "Find matches") status = wordsOf(props.children);
      if (props.testID === "chat-find-bar") bar = fiber;
      // A reply: the Markdown source has the mark in it.
      const source = props.markdown;
      // The mark goes around bold text and links, so their signs may stand between.
      if (typeof source === "string" && ["", "**", "["].some((sign) => source.toLowerCase().includes(`==${sign}${meter.word}`)))
        marked.push(fiber);
    } else if (typeof fiber.key === "string" && fiber.key.startsWith("mark:")) {
      // A user message: a tinted piece inside its text view.
      let view = fiber.return;
      while (view && !(view.tag === HOST && /Text$/.test(String(view.type)) && !/Virtual/.test(String(view.type))))
        view = view.return;
      if (view && !marked.includes(view)) marked.push(view);
    }
    return false;
  });
  return { status, bar, marked };
}
/** Between the chat's header and the find bar. seed.mjs puts the words in the first line, so the top of the text counts. */
function isOnScreen(box, bar) {
  if (!box || !bar) return false;
  const [x, y, width, height] = box;
  return width > 0 && height > 0 && x >= 0 && y >= meter.headerBottom && y < bar[1] - 10;
}
let nextId = 1;
const ids = new WeakMap();
const idOf = (fiber) => {
  const view = fiber.stateNode.canonical;
  if (!ids.has(view)) ids.set(view, nextId++);
  return ids.get(view);
};
let runs = 0;
async function run() {
  const mine = ++runs;
  let seenCommits = -1;
  let now = { status: "", bar: null, marked: [] };
  while (meter.on && mine === runs) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const isNew = commits !== seenCommits;
    seenCommits = commits;
    if (isNew) now = look();
    // Without a new commit only a scroll can change something, and only while a mark is there.
    else if (now.marked.length === 0) continue;
    const { log } = meter;
    const bar = now.bar && (await boxOf(now.bar));
    const boxes = await Promise.all(now.marked.map(boxOf));
    const at = boxes.findIndex((box) => isOnScreen(box, bar));
    const mark = now.marked[at === -1 ? 0 : at];
    const y = Math.round((boxes[at] ?? boxes[0])?.[1] ?? 0);
    const next = { status: now.status, sig: mark ? String(idOf(mark)) : null, seen: at !== -1, y };
    const last = log.at(-1);
    if (last && last.status === next.status && last.sig === next.sig && last.seen === next.seen && last.y === y)
      continue;
    log.push({ t: performance.now(), ...next, boxes, bar });
    meter.lastChange = performance.now();
  }
}

const event = {
  nativeEvent: { pageX: 100, pageY: 100, locationX: 5, locationY: 5, timestamp: 0 },
  persist() {},
  preventDefault() {},
  stopPropagation() {},
  isDefaultPrevented: () => false,
};
const commands = {
  addHost: ({ serverId, endpoint }) =>
    require("./runtime/host-runtime")
      .getHostRuntimeStore()
      .upsertDirectConnection({ serverId, endpoint, label: "Lab" })
      .then(() => null),
  go: (args) => {
    require("./stores/navigation-active-workspace-store").navigateToWorkspace(args);
  },
  /** Sizes in dp, and how many pixels one dp has. */
  screen: () => {
    const { Dimensions, PixelRatio } = require("react-native");
    const { width, height } = Dimensions.get("window");
    return { width, height, ratio: PixelRatio.get() };
  },
  press: ({ testID }) => {
    const target = inTree(
      ({ memoizedProps: props }) => props?.testID === testID && typeof props.onPress === "function",
    );
    if (!target) throw new Error(`nothing to press called ${testID}`);
    target.memoizedProps.onPress(event);
  },
  /** Every native view with this test ID or label, in dp: [x, y, width, height]. */
  boxes: async (target) =>
    (await Promise.all(hostsWith(target).map(boxOf))).filter((box) => box && box[2] > 0),
  /** The views around this one, from the inside out, in dp. */
  around: async (target) => {
    const boxes = [];
    for (let node = hostsWith(target)[0]; node; node = node.return)
      if (node.tag === HOST) boxes.push(await boxOf(node));
    return boxes;
  },
  /** The letters that the app has from the find field; null without a field. */
  field: () => {
    const find = inTree(
      ({ memoizedProps: props }) =>
        typeof props?.query === "string" && typeof props.onQueryChange === "function",
    );
    return find ? find.memoizedProps.query : null;
  },
  isChatShown: ({ agentId }) => {
    const chat = inTree(({ memoizedProps: props }) => props?.testID === `agent-chat-${agentId}`);
    return Boolean(
      chat?.child && walk(chat.child, ({ memoizedProps: props }) => props?.testID === "assistant-message"),
    );
  },
  arm: ({ word, headerBottom }) => {
    Object.assign(meter, { word, headerBottom, start: 0, startLast: 0, log: [], lastChange: performance.now() });
    meter.on = true;
    void run();
  },
  /** Between tries the meter costs nothing. */
  disarm: () => {
    meter.on = false;
  },
  /** `start` is the first finger or letter since `arm`, `startLast` the last letter. */
  read: () => ({
    start: meter.start,
    startLast: meter.startLast,
    log: meter.log,
    quiet: performance.now() - Math.max(meter.lastChange, meter.startLast),
  }),
  /** The test IDs and labels of all native views, to see what is on the screen when a step fails. */
  names: () => {
    const names = new Set();
    inTree(({ tag, memoizedProps: props }) => {
      if (tag === HOST && props) for (const name of [props.testID, props.accessibilityLabel]) if (name) names.add(name);
      return false;
    });
    return [...names].slice(0, 300);
  },
};
setTimeout(() => {
  require("./hooks/native-user-activity").subscribeNativeUserActivity(() => {
    if (!meter.on) return;
    meter.startLast = performance.now();
    meter.start ||= meter.startLast;
  });
}, 0);

const Socket = globalThis.WebSocket;
function connect() {
  const socket = new Socket("ws://localhost:6910");
  socket.addEventListener("open", () => socket.send(JSON.stringify({ hello: true })));
  socket.addEventListener("message", async ({ data }) => {
    const { id, name, args } = JSON.parse(data);
    try {
      socket.send(JSON.stringify({ id, value: (await commands[name](args ?? {})) ?? null }));
    } catch (error) {
      socket.send(JSON.stringify({ id, error: String(error?.stack ?? error) }));
    }
  });
}
connect();
