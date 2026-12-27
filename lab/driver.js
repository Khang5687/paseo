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
const idOf = (fiber) => {
  const props = fiber.memoizedProps;
  return props?.testID ?? (props?.accessibilityLabel && `a11y:${props.accessibilityLabel}`);
};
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
      .upsertDirectConnection({ serverId, endpoint, label: "omen" })
      .then(() => null),
  go: (args) => {
    require("./stores/navigation-active-workspace-store").navigateToWorkspace(args);
  },
  route: ({ path }) => {
    require("expo-router").router.navigate(path);
  },
  skin: ({ skin }) => globalThis.__labSkin(skin),
  settings: ({ updates }) =>
    require("./hooks/use-settings").persistAppSettings(updates).then(() => null),
  setting: async (values) => {
    const storage = require("@react-native-async-storage/async-storage").default;
    const key = "@paseo:app-settings";
    await storage.setItem(key, JSON.stringify({ ...JSON.parse((await storage.getItem(key)) ?? "{}"), ...values }));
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
            globalThis.nativeFabricUIManager.measureInWindow(fiber.stateNode.node, (...box) =>
              resolve({ words: words.slice(0, 60), box: box.map(Math.round) }),
            );
          }),
      ),
    );
    return all.filter(Boolean);
  },
  /** Where every view whose test ID matches is, in dp: [x, y, width, height]. */
  boxes: async ({ pattern }) => {
    const wanted = new RegExp(pattern);
    const views = [];
    inTree((fiber) => {
      if (fiber.tag === 5 && wanted.test(idOf(fiber) ?? "")) views.push(fiber);
      return false;
    });
    return Promise.all(
      views.map(
        (fiber) =>
          new Promise((resolve) => {
            setTimeout(() => resolve({ id: idOf(fiber), box: null }), 2000);
            globalThis.nativeFabricUIManager.measureInWindow(fiber.stateNode.node, (...box) =>
              resolve({ id: idOf(fiber), box: box.map(Math.round) }),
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
