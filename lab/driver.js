// Lab only, never shipped. Loaded first in the Android bundle: opens the chat, says where things are, and notes when
// the find bar and the marked words change. android.mjs asks for all of it over a socket.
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
    const lab = globalThis.__lab;
    if (lab?.on) {
      lab.mark("commit");
      requestAnimationFrame(() => lab.mark("drawn"));
      if (lab.wantsWho) lab.span("lab meter", () => lab.mark("who", whoDrew(root)));
    }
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
const PARTS = new Set(["ChatFindBar", "ChatFindExpansion", "ChatFind", "NativeStreamViewport", "UserMessage", "AssistantMessage"]);
const nameOf = ({ type: outer, tag }) => {
  const type = outer?.render ?? outer?.type?.render ?? outer?.type ?? outer;
  return typeof type === "string" ? "native views" : (type?.displayName ?? type?.name ?? `tag ${tag}`) || `tag ${tag}`;
};
/** The components that ran in this commit with their own ms, slowest first, each under the part of the screen it is
 * in. `rows` are the messages that ran. Only the profiling renderer times them. */
function whoDrew(root) {
  const byName = new Map();
  let all = 0;
  const rows = new Set();
  const visit = (first, above) => {
    for (let node = first; node; node = node.sibling) {
      // Flag 1: it ran, instead of keeping what it had.
      if (node.flags & 1 || !node.alternate) {
        const own = nameOf(node);
        if (own === "UserMessage" || own === "AssistantMessage") rows.add(node.memoizedProps.messageId ?? "?");
        const name = `${PARTS.has(own) ? own : above} > ${own}`;
        const ms = node.selfBaseDuration ?? 0;
        const sum = byName.get(name) ?? [0, 0];
        byName.set(name, [sum[0] + ms, sum[1] + 1]);
        all += ms;
      }
      const own = nameOf(node);
      if (node.child && node.child !== node.alternate?.child) visit(node.child, PARTS.has(own) ? own : above);
    }
  };
  visit(root.current.child, "elsewhere");
  const top = [...byName].sort((a, b) => b[1][0] - a[1][0]).slice(0, 40);
  return { all, rows: [...rows], top: top.map(([name, [ms, times]]) => [name, Math.round(ms * 10) / 10, times]) };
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

const meter = { on: false, start: 0, startLast: 0, log: [], lastChange: 0, word: "", chat: "" };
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
const HEADER_BOTTOM = 100;
function isOnScreen(box, bar) {
  if (!box || !bar) return false;
  const [x, y, width, height] = box;
  return width > 0 && height > 0 && x >= 0 && y >= HEADER_BOTTOM && y < bar[1] - 10;
}
let following = null;
let nextId = 1;
const ids = new WeakMap();
const idOf = (fiber) => {
  const view = fiber.stateNode.canonical;
  if (!ids.has(view)) ids.set(view, nextId++);
  return ids.get(view);
};
async function run() {
  let seenCommits = -1;
  let now = { status: "", bar: null, marked: [] };
  while (meter.on) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const isNew = commits !== seenCommits;
    seenCommits = commits;
    if (isNew) now = globalThis.__lab ? globalThis.__lab.span("lab meter", look) : look();
    // Without a new commit only a scroll can change something, and only while a mark is there.
    else if (now.marked.length === 0) continue;
    const bar = now.bar && (await boxOf(now.bar));
    const boxes = await Promise.all(now.marked.map(boxOf));
    const at = boxes.findIndex((box) => isOnScreen(box, bar));
    const mark = now.marked[at === -1 ? 0 : at];
    const y = Math.round((boxes[at] ?? boxes[0])?.[1] ?? 0);
    const next = { status: now.status, sig: mark ? String(idOf(mark)) : null, seen: at !== -1, y };
    const last = meter.log.at(-1);
    if (last && last.status === next.status && last.sig === next.sig && last.seen === next.seen && last.y === y)
      continue;
    meter.log.push({ t: performance.now(), ...next, boxes, bar });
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
  /** Opens Find the way the menu does, for a build that moved the menu row. */
  openFind: (chat) => require("./agent-stream/chat-find/request").openChatFind(chat),
  press: ({ testID }) => {
    const target = inTree(
      ({ memoizedProps: props }) => props?.testID === testID && typeof props.onPress === "function",
    );
    if (!target) throw new Error(`nothing to press called ${testID}`);
    target.memoizedProps.onPress(event);
  },
  /** Every native view with this test ID or label, in dp: [x, y, width, height]. */
  boxes: async ({ testID, label }) => {
    const views = [];
    inTree((fiber) => {
      const props = fiber.memoizedProps;
      if (fiber.tag === HOST && props && (testID ? props.testID === testID : props.accessibilityLabel === label))
        views.push(fiber);
      return false;
    });
    return (await Promise.all(views.map(boxOf))).filter((box) => box && box[2] > 0);
  },
  isChatShown: ({ agentId }) => {
    const chat = inTree(({ memoizedProps: props }) => props?.testID === `agent-chat-${agentId}`);
    return Boolean(
      chat?.child && walk(chat.child, ({ memoizedProps: props }) => props?.testID === "assistant-message"),
    );
  },
  arm: ({ word }) => {
    Object.assign(meter, { word, start: 0, startLast: 0, log: [], lastChange: performance.now() });
    if (meter.on) return;
    meter.on = true;
    void run();
  },
  /** `start` is the first finger or letter since `arm`, `startLast` the last letter. */
  read: () => ({
    start: meter.start,
    startLast: meter.startLast,
    log: meter.log,
    quiet: performance.now() - Math.max(meter.lastChange, meter.startLast),
  }),
  /** The texts on the screen and how far down each starts, to see whether the chat moved. */
  texts: async () => {
    const found = [];
    inTree((fiber) => {
      const props = fiber.memoizedProps;
      if (fiber.tag !== HOST || !props) return false;
      const words = props.markdown ?? (/Text$/.test(String(fiber.type)) ? wordsOf(props.children) : "");
      if (words) found.push({ fiber, words });
      return false;
    });
    const { height } = require("react-native").Dimensions.get("window");
    const all = await Promise.all(
      found.map(async ({ fiber, words }) => ({ words: words.slice(0, 40), box: await boxOf(fiber) })),
    );
    return all
      .filter(({ box }) => box && box[2] > 0 && box[1] + box[3] > 0 && box[1] < height)
      .map(({ words, box }) => [words, Math.round(box[1])]);
  },
  /** The message at the top of the chat, and the one the device keeps as his place. */
  place: async ({ agentId }) => {
    const found = [];
    inTree((fiber) => {
      const id = fiber.memoizedProps?.messageId;
      const own = nameOf(fiber);
      if (!id || (own !== "UserMessage" && own !== "AssistantMessage" && own !== "ChatFindExpansion")) return false;
      const view = fiber.child && walk(fiber.child, (node) => node.tag === HOST && Boolean(node.stateNode?.node));
      if (view) found.push({ id, view });
      return false;
    });
    let list = null;
    inTree((fiber) => {
      if (fiber.tag === HOST && fiber.memoizedProps?.testID === "agent-chat-scroll") list = fiber;
      return false;
    });
    const top = (list && (await boxOf(list))?.[1]) ?? 0;
    const rows = (await Promise.all(found.map(async ({ id, view }) => ({ id, box: await boxOf(view) }))))
      .filter(({ box }) => box && box[2] > 0 && box[3] > 0 && box[0] >= 0)
      .sort((a, b) => a.box[1] - b.box[1]);
    const line = Math.max(top, HEADER_BOTTOM);
    const row = rows.find(({ box }) => box[1] + box[3] > line + 14);
    const kept = Object.entries(require("./agent-stream/reading-place/store").useReadingPlaceStore.getState().places);
    const seq = kept.find(([key]) => key.includes(agentId))?.[1].seq ?? "end";
    return { id: row?.id ?? null, off: row ? Math.round(row.box[1] - line) : null, seq, top };
  },
  now: () => performance.now(),
  /** From another chat to this one: ms until a reply of it is on the screen. */
  goTimed: async (args) => {
    const start = performance.now();
    commands.go(args);
    let seenCommits = -1;
    let replies = [];
    while (performance.now() - start < 60_000) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (commits !== seenCommits) {
        seenCommits = commits;
        replies = [];
        const chat = inTree(({ memoizedProps: props }) => props?.testID === `agent-chat-${args.agentId}`);
        if (chat?.child)
          walk(chat.child, (fiber) => {
            if (fiber.tag === HOST && typeof fiber.memoizedProps?.markdown === "string") replies.push(fiber);
            return false;
          });
      }
      const boxes = await Promise.all(replies.map(boxOf));
      const { height } = require("react-native").Dimensions.get("window");
      if (boxes.some((box) => box && box[2] > 0 && box[0] >= 0 && box[1] < height - 100 && box[1] + box[3] > HEADER_BOTTOM))
        return performance.now() - start;
    }
    return null;
  },
  clip: ({ text }) => require("expo-clipboard").setStringAsync(text),
  /** Starts the notes of probe.js, without the meter, which costs time on every commit. */
  probe: ({ withMeter, wantsWho = false }) => {
    if (!withMeter) meter.on = false;
    const lab = globalThis.__lab;
    const missing = lab.attach();
    Object.assign(lab, { on: true, wantsWho, spans: [], marks: [] });
    return missing;
  },
  isFound: () => {
    const { model, marks } = globalThis.__lab;
    const state = model?.getSnapshot();
    const last = marks.findLast(([, name]) => name === "state" || name === "key")?.[0] ?? performance.now();
    return state?.phase === "ready" && state.complete && performance.now() - last > 1500 && state.query;
  },
  probed: () => {
    const lab = globalThis.__lab;
    lab.on = false;
    lab.mounted = 0;
    if (lab.wantsWho)
      inTree((fiber) => {
        if (fiber.tag !== HOST && nameOf(fiber) === "ChatFindExpansion") lab.mounted += 1;
        return false;
      });
    return { mounted: lab.mounted, spans: lab.spans, marks: lab.marks };
  },
  /** Where the first reply on the screen is, frame by frame, until `followed`. */
  follow: async () => {
    const plain = (fiber) =>
      fiber.tag === HOST && typeof fiber.memoizedProps?.markdown === "string"
        ? fiber.memoizedProps.markdown.replaceAll("==", "")
        : null;
    const replies = [];
    inTree((fiber) => {
      if (plain(fiber)) replies.push(fiber);
      return false;
    });
    const places = await Promise.all(replies.map(boxOf));
    const at = places.findIndex((box) => box && box[2] > 0 && box[0] >= 0 && box[1] >= HEADER_BOTTOM && box[1] < 700);
    if (at === -1) throw new Error("no reply on the screen");
    const words = plain(replies[at]).slice(0, 80);
    const path = [];
    following = { path };
    const mine = following;
    let view = null;
    let seenCommits = -1;
    const step = async () => {
      if (following !== mine) return;
      if (commits !== seenCommits) {
        seenCommits = commits;
        view = inTree((fiber) => plain(fiber)?.startsWith(words));
      }
      const box = view && (await boxOf(view));
      const y = box ? Math.round(box[1] * 10) / 10 : null;
      if (path.length === 0 || path.at(-1)[1] !== y) path.push([performance.now(), y]);
      requestAnimationFrame(() => void step());
    };
    void step();
    return words;
  },
  followed: () => {
    const { path } = following;
    following = null;
    return path;
  },
  /** What a pick in the messages list calls. */
  jump: ({ seq }) => {
    const list = inTree(
      ({ memoizedProps: props }) =>
        typeof props?.onJump === "function" && typeof props.onCancelJump === "function",
    );
    if (!list) throw new Error("no messages list");
    // Opening the list puts the keyboard away.
    require("react-native").Keyboard.dismiss();
    list.memoizedProps.onJump(seq);
  },
};
setTimeout(() => {
  require("./hooks/native-user-activity").subscribeNativeUserActivity(() => {
    meter.startLast = performance.now();
    globalThis.__lab?.mark("key");
    meter.start ||= meter.startLast;
  });
}, 0);

const Socket = globalThis.WebSocket;
function connect() {
  const socket = new Socket("ws://localhost:6900");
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
