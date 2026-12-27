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
const written = [];
globalThis.__lab = (what, value) => written.push([Date.now(), what, value]);
const commands = {
  written: () => written.splice(0),
  /** Where the button with this label is, in dp: the box with a size that comes last. */
  labelled: async ({ label }) => {
    const wanted = new RegExp(label);
    const views = [];
    inTree((fiber) => {
      const says = fiber.tag === 5 && fiber.memoizedProps?.accessibilityLabel;
      if (says && wanted.test(says)) views.push({ fiber, says });
      return false;
    });
    const boxes = await Promise.all(
      views.map(
        ({ fiber, says }) =>
          new Promise((resolve) => {
            setTimeout(() => resolve(null), 2000);
            globalThis.nativeFabricUIManager.measureInWindow(fiber.stateNode.node, (...box) =>
              resolve({ says, box }),
            );
          }),
      ),
    );
    return boxes.findLast((b) => b?.box[3] > 0) ?? null;
  },
  addHost: ({ serverId, endpoint }) =>
    require("./runtime/host-runtime")
      .getHostRuntimeStore()
      .upsertDirectConnection({ serverId, endpoint, label: "omen" })
      .then(() => null),
  /** The scroll view around a view: how far it is scrolled and how far it can be. */
  scroller: async ({ testID }) => {
    // The chat behind the sheet shows the same run; the sheet comes last.
    let inner = null;
    inTree((node) => {
      if (node.tag === 5 && idOf(node) === testID) inner = node;
      return false;
    });
    let fiber = inner;
    while (fiber && !(fiber.tag === 5 && /ScrollView$/.test(String(fiber.type)))) fiber = fiber.return;
    if (!fiber) return null;
    const measure = (node) =>
      new Promise((resolve) => {
        setTimeout(() => resolve([0, 0, 0, 0]), 2000);
        globalThis.nativeFabricUIManager.measureInWindow(node.stateNode.node, (...found) =>
          resolve(found),
        );
      });
    const text = await measure(inner);
    const view = await measure(fiber);
    return {
      offset: Math.round(view[1] - text[1]),
      range: Math.max(0, Math.round(text[3] - view[3])),
      height: Math.round(view[3]),
    };
  },
  settings: ({ updates }) => require("./hooks/use-settings").persistAppSettings(updates).then(() => null),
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
