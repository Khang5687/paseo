// Lab only, never shipped. Loaded first in the Android bundle: presses things and measures them for control.mjs.
const roots = new Set();
globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
  supportsFiber: true,
  renderers: new Map(),
  inject: () => 1,
  onCommitFiberUnmount() {},
  onPostCommitFiberRoot() {},
  onCommitFiberRoot(_id, root) {
    roots.add(root);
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
const idOf = (fiber) => fiber.memoizedProps?.testID;
const event = {
  nativeEvent: { pageX: 100, pageY: 100, locationX: 5, locationY: 5, timestamp: 0 },
  persist() {},
  preventDefault() {},
  stopPropagation() {},
  isDefaultPrevented: () => false,
};
const commands = {
  skin: ({ skin }) => {
    globalThis.__labSkin(skin);
  },
  scroll: ({ testID, x, y }) => {
    const target = inTree((fiber) => fiber.tag === 5 && idOf(fiber) === testID && /ScrollView/.test(String(fiber.type)));
    if (!target) throw new Error(`nothing to scroll called ${testID}`);
    require("react-native/Libraries/Components/ScrollView/ScrollViewCommands").default.scrollTo(
      target.stateNode.canonical.publicInstance, x, y, false);
  },
  find: ({ serverId, agentId }) => {
    require("./agent-stream/chat-find/request").openChatFind({ serverId, agentId });
  },
  addHost: ({ serverId, endpoint }) =>
    require("./runtime/host-runtime")
      .getHostRuntimeStore()
      .upsertDirectConnection({ serverId, endpoint, label: "omen" })
      .then(() => null),
  go: (args) => {
    require("./stores/navigation-active-workspace-store").navigateToWorkspace(args);
  },
  route: ({ path }) => {
    require("expo-router").router.navigate(path);
  },
  press: ({ testID }) => {
    const target = inTree(
      (fiber) => idOf(fiber) === testID && typeof fiber.memoizedProps.onPress === "function",
    );
    if (!target) throw new Error(`nothing to press called ${testID}`);
    const { onPressIn, onPress, onPressOut } = target.memoizedProps;
    onPressIn?.(event);
    onPressOut?.(event);
    onPress(event);
  },
  /** Every text on the screen with its box: control.mjs looks for squeezed and cut ones. */
  texts: async () => {
    const found = [];
    const wordsOf = (children) =>
      [children]
        .flat(9)
        .filter((child) => typeof child === "string" || typeof child === "number")
        .join("");
    inTree((fiber) => {
      const words =
        fiber.tag === 5 &&
        String(fiber.type).endsWith("Text") &&
        wordsOf(fiber.memoizedProps?.children);
      if (words) found.push({ fiber, words });
      return false;
    });
    const all = await Promise.all(
      found.map(
        ({ fiber, words }) =>
          new Promise((resolve) => {
            setTimeout(() => resolve(null), 3000);
            fiber.stateNode.canonical?.publicInstance?.measureInWindow((...box) =>
              resolve({ words: words.slice(0, 60), box: box.map(Math.round) }),
            );
          }),
      ),
    );
    return all.filter(Boolean);
  },
  storage: ({ key, value }) =>
    require("@react-native-async-storage/async-storage").default.setItem(key, value).then(() => null),
  /** What the app believes the message box holds. */
  draft: () => {
    let text = null;
    inTree((fiber) => {
      const value = fiber.memoizedProps?.defaultValue;
      if (fiber.tag === 5 && typeof value === "string" && /Text/.test(String(fiber.type))) text = value;
      return false;
    });
    return text;
  },
  /** Where every view whose test ID matches is, in dp: [x, y, width, height]. */
  boxes: async ({ pattern, by = "testID" }) => {
    const wanted = new RegExp(pattern);
    const views = [];
    inTree((fiber) => {
      if (fiber.tag === 5 && wanted.test(fiber.memoizedProps?.[by] ?? "")) views.push(fiber);
      return false;
    });
    return Promise.all(
      views.map(
        ({ stateNode, memoizedProps }) =>
          new Promise((resolve) => {
            // A view that leaves meanwhile loses its props, so the ID is read now.
            const id = memoizedProps[by];
            setTimeout(() => resolve({ id, box: null }), 2000);
            stateNode.canonical?.publicInstance?.measureInWindow((...box) =>
              resolve({ id, box: box.map(Math.round) }),
            );
          }),
      ),
    );
  },
};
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
