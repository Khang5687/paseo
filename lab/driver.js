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
  addHost: ({ serverId, endpoint }) =>
    require("./runtime/host-runtime")
      .getHostRuntimeStore()
      .upsertDirectConnection({ serverId, endpoint, label: "omen" })
      .then(() => null),
  addRelay: async ({ url }) => {
    const store = require("./runtime/host-runtime").getHostRuntimeStore();
    const stop = store.subscribeHostConfirmation(() => {
      const pending = store.getPendingHostConfirmation();
      if (pending) store.answerHostConfirmation(pending.id, true);
    });
    const result = await store.beginLinkPairing().submit(url);
    stop();
    return { status: result.status, connections: result.profile?.connections };
  },
  pick: () => {
    globalThis.labPicked = null;
    globalThis.labPickError = null;
    require("expo-file-system").Directory.pickDirectoryAsync().then(
      (d) => (globalThis.labPicked = d.uri),
      (e) => (globalThis.labPickError = String(e)),
    );
  },
  picked: () => ({ uri: globalThis.labPicked, error: globalThis.labPickError }),
  /** Every way to put a cache file in a picked folder, and what is there after it. */
  strategies: async ({ uri, size }) => {
    const { Directory, File, FileMode, Paths } = require("expo-file-system");
    const folder = new Directory(uri);
    const out = [];
    const chunks = (source, write) => {
      const from = source.open(FileMode.ReadOnly);
      for (;;) {
        const bytes = from.readBytes(1 << 20);
        if (!bytes.length) break;
        write(bytes);
      }
      from.close();
    };
    const ways = {
      now: async (source, name) => {
        const target = folder.createFile(name, "application/octet-stream");
        await source.copy(target, { overwrite: true });
        return target;
      },
      copyDir: async (source) => {
        const before = new Set(folder.list().map((f) => f.uri));
        await source.copy(folder);
        return folder.list().find((f) => !before.has(f.uri));
      },
      append: async (source, name) => {
        const target = folder.createFile(name, "application/octet-stream");
        chunks(source, (bytes) => target.write(bytes, { append: true }));
        return target;
      },
      handle: async (source, name) => {
        const target = folder.createFile(name, "application/octet-stream");
        const to = target.open(FileMode.Truncate);
        chunks(source, (bytes) => to.writeBytes(bytes));
        to.close();
        return target;
      },
    };
    const read = (get) => {
      try {
        return get();
      } catch (e) {
        return `threw ${String(e).slice(0, 80)}`;
      }
    };
    for (const [way, run] of Object.entries(ways)) {
      const name = `${way}-${size}.docx`;
      const source = new File(Paths.cache, name);
      if (source.exists) source.delete();
      source.create();
      const block = new Uint8Array(1 << 20).map((_, i) => (i * 31) % 251);
      for (let left = size; left > 0; left -= block.length) {
        source.write(left >= block.length ? block : block.slice(0, left), { append: true });
      }
      const started = Date.now();
      let error = null;
      let target = null;
      try {
        target = await run(source, name);
      } catch (e) {
        error = `${e?.code} ${e?.message}`.slice(0, 300);
      }
      out.push({
        way,
        size,
        ms: Date.now() - started,
        error,
        source: read(() => source.size),
        exists: read(() => target?.exists),
        targetSize: read(() => target?.size),
        type: read(() => target?.type),
        uri: read(() => target?.uri),
      });
      source.delete();
    }
    return out;
  },
  skin: ({ skin }) => globalThis.__labSkin(skin),
  forget: () => require("./offline-files/store").clearOfflineFiles().then(() => null),
  failedNote: ({ fileName, message }) => {
    const { useDownloadStore } = require("./stores/download-store");
    const download = { id: "lab", serverId: "x", scopeId: "x", fileName, status: "error", startedAt: Date.now(), message };
    useDownloadStore.setState({ downloads: new Map([["lab", download]]), activeDownloadId: "lab" });
    return null;
  },
  folderNote: ({ fileName, folderProblem }) => {
    const { useDownloadStore } = require("./stores/download-store");
    const download = {
      id: "lab", serverId: "x", scopeId: "x", fileName, status: "complete", startedAt: Date.now(),
      savedTo: "Downloads/Paseo", folderProblem, openWith: { uri: "content://x/y", mimeType: null },
    };
    useDownloadStore.setState({ downloads: new Map([["lab", download]]), activeDownloadId: "lab" });
    return null;
  },
  /** The slowest "Copy" while a 300 MB file is being saved to Downloads. */
  copyDuringSave: async () => {
    const { File, Paths } = require("expo-file-system");
    const source = new File(Paths.cache, "lab-300.bin");
    if (source.exists) source.delete();
    source.create();
    const block = new Uint8Array(1 << 20);
    for (let left = 300; left > 0; left -= 1) source.write(block, { append: true });
    let done = false;
    const start = Date.now();
    const save = require("../modules/paseo-files")
      .paseoFiles.saveToDownloads(source.uri, source.size, "Paseo", "lab-300.bin", "application/octet-stream")
      .then(String, String)
      .finally(() => (done = true));
    const waits = [];
    while (!done) {
      const from = Date.now();
      await require("expo-clipboard").setStringAsync("lab");
      waits.push(Date.now() - from);
    }
    source.delete();
    return { result: await save, saveMs: Date.now() - start, copies: waits.length, slowestCopyMs: Math.max(...waits) };
  },
  /** Two saves of one name to the picked folder at the same moment, again and again. */
  twins: async ({ rounds }) => {
    const { File, Paths } = require("expo-file-system");
    const folder = (await require("./hooks/use-settings").getAppSettings()).downloadFolderUri;
    const { paseoFiles } = require("../modules/paseo-files");
    const refused = [];
    for (let round = 1; round <= rounds; round += 1) {
      const sources = ["a", "b"].map((which) => {
        const source = new File(Paths.cache, `twin-${round}-${which}`);
        if (source.exists) source.delete();
        source.create();
        source.write(`${round}${which}`.padEnd(3000, which));
        return source;
      });
      await Promise.all(sources.map((source) =>
        paseoFiles.saveToFolder(source.uri, source.size, folder, `twin-${round}.docx`, "application/octet-stream")
          .catch((error) => refused.push(`${error.code} ${error.message}`.slice(0, 160)))));
      for (const source of sources) source.delete();
    }
    return { folder, refused: refused.length, first: refused[0] };
  },
  settings: ({ updates }) => require("./hooks/use-settings").persistAppSettings(updates).then(() => null),
  /** What the tap on "<file> is ready" does. */
  sentFile: (args) => require("./send-to/store").useSendToStore.getState().tap(args),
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
