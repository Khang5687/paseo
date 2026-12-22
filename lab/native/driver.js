// Lab only, never shipped. Loaded first in the Android bundle. Presses things and says when the result was drawn.
const hook = {
  supportsFiber: true,
  renderers: new Map(),
  inject: () => 1,
  onCommitFiberUnmount() {},
  onPostCommitFiberRoot() {},
  onCommitFiberRoot(_id, root) {
    roots.add(root);
    commits += 1;
    lastCommit = performance.now();
    if (counting) count(root.current);
    if (armed) check(root);
  },
};
const roots = new Set();
let commits = 0;
let lastCommit = 0;
let counting = null;
let armed = null;
globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const twoFrames = () =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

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
const testIdOf = (fiber) => fiber.memoizedProps?.testID;

function nameOf({ type }) {
  const component = type?.render ?? type?.type?.render ?? type?.type ?? type;
  return component?.displayName || component?.name || "(no name)";
}
function count(fiber) {
  const before = fiber.alternate;
  if ([0, 1, 11, 14, 15].includes(fiber.tag) && fiber.flags & 1) {
    counting.renders += 1;
    if (!before) counting.mounts += 1;
    const name = nameOf(fiber);
    counting.names[name] = (counting.names[name] ?? 0) + 1;
  }
  if (fiber.tag === 5 && !before) counting.views += 1;
  if (before && before.child === fiber.child) return;
  for (let child = fiber.child; child; child = child.sibling) count(child);
}

/** Looks only at what the commit changed, so waiting for a result costs the app next to nothing. */
function changed(fiber, visit) {
  if (visit(fiber)) return true;
  if (fiber.alternate && fiber.alternate.child === fiber.child) return false;
  for (let child = fiber.child; child; child = child.sibling)
    if (changed(child, visit)) return true;
  return false;
}
const hasMessage = (fiber) =>
  Boolean(fiber.child && walk(fiber.child, (node) => testIdOf(node) === "assistant-message"));
function matches(root, until) {
  if (until.chat) {
    // The panel of the chat is the one on screen, and it has a message in it.
    changed(root.current, (fiber) => {
      if (testIdOf(fiber) === until.chat && fiber.memoizedProps.active === true) until.panel = fiber;
      return false;
    });
    const { panel } = until;
    return Boolean(panel && (hasMessage(panel) || (panel.alternate && hasMessage(panel.alternate))));
  }
  return changed(root.current, (fiber) => String(testIdOf(fiber) ?? "").startsWith(until.testID));
}
function check(root) {
  if (!matches(root, armed.until)) return;
  const { done } = armed;
  const committed = performance.now();
  armed = null;
  void twoFrames().then(() => done({ committed, drawn: performance.now() }));
}
const watch = (until) =>
  new Promise((resolve) => {
    armed = { until, done: resolve };
  });

const event = {
  nativeEvent: { pageX: 100, pageY: 100, locationX: 5, locationY: 5, timestamp: 0 },
  persist() {},
  preventDefault() {},
  stopPropagation() {},
  isDefaultPrevented: () => false,
};
function press(testID) {
  const target = inTree(
    (fiber) => testIdOf(fiber) === testID && typeof fiber.memoizedProps.onPress === "function",
  );
  if (!target) throw new Error(`nothing to press called ${testID}`);
  const { onPressIn, onPress, onPressOut } = target.memoizedProps;
  onPressIn?.(event);
  onPressOut?.(event);
  onPress(event);
}
async function quiet(ms = 700) {
  const until = Date.now() + 15000;
  while (performance.now() - lastCommit < ms && Date.now() < until) await wait(50);
}

const hostRuntime = () => require("./runtime/host-runtime").getHostRuntimeStore();
const navigation = () => require("./stores/navigation-active-workspace-store");
const commands = {
  addHost: async ({ serverId, endpoint }) => {
    await hostRuntime().upsertDirectConnection({ serverId, endpoint, label: "Lab" });
  },
  go: ({ serverId, workspaceId }) => navigation().navigateToWorkspace({ serverId, workspaceId }),
  press: ({ testID }) => press(testID),
  quiet: ({ ms }) => quiet(ms),
  ids: ({ prefix }) => {
    const found = new Set();
    inTree((fiber) => {
      const id = testIdOf(fiber);
      if (typeof id === "string" && id.startsWith(prefix)) found.add(id);
      return false;
    });
    return [...found];
  },
  measure: async ({ testID, go, until, count: counts }) => {
    counting = counts ? { renders: 0, mounts: 0, views: 0, names: {} } : null;
    const firstCommit = commits;
    const start = performance.now();
    const seen = watch(until);
    if (go) commands.go(go);
    else press(testID);
    const handled = performance.now() - start;
    const result = await Promise.race([seen, wait(30000)]);
    armed = null;
    if (!result) throw new Error(`never saw ${JSON.stringify(until)}`);
    const { committed, drawn } = result;
    await quiet();
    const react = counting;
    counting = null;
    return {
      handled,
      committed: committed - start,
      drawn: drawn - start,
      quiet: lastCommit - start,
      commits: commits - firstCommit,
      react,
    };
  },
  frames: async ({ ms }) => {
    const gaps = [];
    let last = performance.now();
    const end = last + ms;
    await new Promise((resolve) => {
      const tick = () => {
        const now = performance.now();
        gaps.push(now - last);
        last = now;
        if (now < end) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    return { worst: Math.max(...gaps), late: gaps.filter((gap) => gap > 25).length, all: gaps.length };
  },
};

const loaded = performance.now();
const coldSeen = watch({ testID: "assistant-message" });
function connect() {
  const socket = new WebSocket("ws://localhost:6900");
  socket.onopen = () => {
    socket.send(JSON.stringify({ hello: loaded }));
    void coldSeen.then(({ committed, drawn }) =>
      socket.send(JSON.stringify({ cold: { committed, drawn, sinceLoad: drawn - loaded } })),
    );
  };
  socket.onmessage = async ({ data }) => {
    const { id, name, args } = JSON.parse(data);
    try {
      socket.send(JSON.stringify({ id, value: (await commands[name](args ?? {})) ?? null }));
    } catch (error) {
      socket.send(JSON.stringify({ id, error: String(error?.stack ?? error) }));
    }
  };
}
connect();
