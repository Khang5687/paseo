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

/** How late each clock and animation is, in ms. Asked while the app has been idle for a while. */
const late = (ms, start) =>
  new Promise((resolve) => {
    const at = performance.now();
    const giveUp = plainTimeout(() => resolve("never"), ms + 6000);
    start(() => {
      clearTimeout(giveUp);
      resolve(Math.round(performance.now() - at - ms));
    });
  });
const quiet = () => new Promise((resolve) => plainTimeout(resolve, 2500));
async function clocks() {
  const result = {};
  for (const ms of [0, 1, 20, 100, 1000, 4000]) {
    await quiet();
    result[`timer ${ms}`] = await late(ms, (done) => setTimeout(done, ms));
  }
  // A long timer sleeps; a short one set after it must not wait for it.
  setTimeout(() => {}, 9000);
  result["short after long"] = await late(100, (done) => setTimeout(done, 100));
  let cleared = true;
  clearTimeout(setTimeout(() => (cleared = false), 60));
  result["8 x 250"] = await late(2000, (done) => {
    let count = 0;
    const timer = setInterval(() => ++count === 8 && (clearInterval(timer), done()), 250);
  });
  result.cleared = cleared;
  result["30 frames"] = await late(500, (done) => {
    let count = 0;
    const step = () => (++count === 30 ? done() : requestAnimationFrame(step));
    requestAnimationFrame(step);
  });
  return result;
}
async function animations() {
  const { Animated } = require("react-native");
  const { makeMutable, withTiming, withDelay, startMapper, stopMapper } = require("react-native-reanimated");
  const { scheduleOnUI, scheduleOnRN } = require("react-native-worklets");
  const result = {};
  const native = new Animated.Value(0);
  await quiet();
  result["Animated 300, native"] = await late(300, (done) =>
    Animated.timing(native, { toValue: 1, duration: 300, useNativeDriver: true }).start(({ finished }) => finished && done()),
  );
  await quiet();
  result["Animated 3 x 200, native"] = await late(600, (done) =>
    Animated.sequence([0, 1, 0].map((toValue) => Animated.timing(native, { toValue, duration: 200, useNativeDriver: true }))).start(
      ({ finished }) => finished && done(),
    ),
  );
  await quiet();
  const plain = new Animated.Value(0);
  result["Animated 300, JS"] = await late(300, (done) =>
    Animated.timing(plain, { toValue: 1, duration: 300, useNativeDriver: false }).start(done),
  );
  const value = makeMutable(0);
  await quiet();
  result["withTiming 300"] = await late(300, (done) =>
    scheduleOnUI(() => {
      "worklet";
      value.value = withTiming(1, { duration: 300 }, (finished) => {
        "worklet";
        if (finished) scheduleOnRN(done);
      });
    }),
  );
  await quiet();
  result["withDelay 500 + withTiming 200, from JS"] = await late(700, (done) => {
    value.value = withDelay(500, withTiming(0, { duration: 200 }, (finished) => {
      "worklet";
      if (finished) scheduleOnRN(done);
    }));
  });
  const input = makeMutable(0);
  for (const from of ["JS", "UI"]) {
    await quiet();
    let mapper;
    let wrote = false;
    result[`mapper after a write from ${from}`] = await late(0, (done) => {
      const target = from === "JS" ? 1 : 2;
      const seen = () => (wrote = true, done());
      mapper = startMapper(() => {
        "worklet";
        if (input.value === target) scheduleOnRN(seen);
      }, [input]);
      plainTimeout(() => {
        if (from === "JS") input.value = 1;
        else scheduleOnUI(() => {
          "worklet";
          input.value = 2;
        });
      }, 500);
    }) - 500;
    if (!wrote) result[`mapper after a write from ${from}`] = "never";
    stopMapper(mapper);
  }
  await quiet();
  result["UI timer 200"] = await late(200, (done) =>
    scheduleOnUI(() => {
      "worklet";
      setTimeout(() => {
        "worklet";
        scheduleOnRN(done);
      }, 200);
    }),
  );
  await quiet();
  result["UI microtask"] = await late(0, (done) =>
    scheduleOnUI(() => {
      "worklet";
      queueMicrotask(() => {
        "worklet";
        scheduleOnRN(done);
      });
    }),
  );
  return result;
}

const findIn = (fiber, visit) => {
  for (let node = fiber; node; node = node.sibling) {
    if (visit(node)) return node;
    const below = node.child && findIn(node.child, visit);
    if (below) return below;
  }
  return null;
};
const frontPanel = () => {
  const isFront = ({ memoizedProps: props }) =>
    String(props?.testID ?? "").startsWith("workspace-deck-entry-") && props.active === true;
  for (const root of roots) {
    const panel = findIn(root.current.child, isFront);
    if (panel) return panel;
  }
  return null;
};
/** The middle of a view in the chat on screen, by its testID or its label. */
const spot = async ({ id, label }) => {
  const panel = frontPanel();
  const node = panel && findIn(panel.child, ({ type, memoizedProps: props }) =>
    typeof type === "string" && (id ? props?.testID === id : props?.accessibilityLabel === label));
  const view = node?.stateNode?.canonical?.publicInstance;
  if (!view) return null;
  return new Promise((resolve) =>
    view.measureInWindow((x, y, width, height) => resolve({ x: x + width / 2, y: y + height / 2 })));
};

/** During each frame the lab holds: the chat scrolls into a worklet handler, and JavaScript opens or closes the sidebar. */
const clash = ({ times }) =>
  new Promise((resolve) => {
    const { DeviceEventEmitter } = require("react-native");
    const { makeMutable } = require("react-native-reanimated");
    const { registerEventHandler } = require("react-native-reanimated/src/core");
    const scrollView = require("react-native/Libraries/Components/ScrollView/ScrollViewCommands").default;
    const { usePanelStore } = require("./stores/panel-store");
    const views = [];
    findIn(frontPanel().child, ({ type, stateNode }) => {
      if (typeof type === "string" && type.endsWith("ScrollView") && stateNode?.canonical?.publicInstance) views.push([type, stateNode.canonical]);
      return false;
    });
    const seen = views.map(() => makeMutable(0));
    views.forEach(([, { nativeTag }], index) => {
      const count = seen[index];
      registerEventHandler(() => {
        "worklet";
        count.value += 1;
      }, "onScroll", nativeTag);
    });
    let y = 200;
    const scroll = () => {
      y = y === 200 ? 260 : 200;
      for (const [, { publicInstance }] of views) scrollView.scrollTo(publicInstance, 0, y, false);
    };
    const calls = [];
    // Keeps mounting frames coming, as a finger that scrolls does.
    let isOver = false;
    const keep = () => (scroll(), isOver || plainTimeout(keep, 50));
    keep();
    const listener = DeviceEventEmitter.addListener("labHold", () => {
      const busy = (until) => {
        while (performance.now() < until);
      };
      const at = performance.now();
      scroll();
      busy(at + 100);
      const before = performance.now();
      usePanelStore.getState().toggleMobileAgentList();
      calls.push(Math.round(performance.now() - before));
      if (calls.length < times) return;
      isOver = true;
      listener.remove();
      plainTimeout(() => resolve({ calls, scrollsSeen: views.map(([type, { nativeTag }], index) => [type, nativeTag, seen[index].value]) }), 1500);
    });
  });
/** Every step of a message on its way, from now on, with the phone's clock. */
const sendLog = [];
const watchSends = ({ serverId }) => {
  const { getHostRuntimeStore } = require("./runtime/host-runtime");
  const { useOutboxStore } = require("./composer/outbox/store");
  const say = (...words) => sendLog.push([Date.now(), ...words]);
  let known = "";
  useOutboxStore.subscribe((state) => {
    const now = JSON.stringify({
      entries: Object.values(state.entries).map(({ text, sendStarted }) => [text.slice(0, 22), sendStarted]),
      waiting: Object.keys(state.waiting).length,
      unanswered: Object.keys(state.unanswered ?? {}).length,
    });
    if (now !== known) say("list", (known = now));
  });
  const client = getHostRuntimeStore().getClient(serverId);
  for (const name of ["sendAgentMessage", "fetchAgentTimeline", "setAgentDraft"]) {
    const real = client[name];
    if (typeof real !== "function") continue;
    client[name] = function (...given) {
      const id = Math.random().toString(36).slice(2, 6);
      say(name, id, "asked");
      const answer = real.apply(this, given);
      Promise.resolve(answer).then(() => say(name, id, "answered"), (error) => say(name, id, "failed", String(error)));
      return answer;
    };
  }
  return "watching";
};
let photo = null;
/** A message with a photo, sent as the text box sends it. */
const sendPhoto = async ({ serverId, agentId, uri, text }) => {
  const { persistAttachmentFromFileUri } = require("./attachments/service");
  const metadata = await persistAttachmentFromFileUri({ uri, mimeType: "image/png", fileName: "photo.png" });
  photo = { size: metadata.byteSize };
  void require("./composer/outbox")
    .sendThroughOutbox({
      id: `lab-${Date.now()}`,
      serverId,
      agentId,
      text,
      spoken: false,
      attachments: [{ kind: "image", metadata }],
      attachmentSubmitFormat: "forge",
      activeTurnBehavior: null,
      uploads: [],
      sendStarted: false,
      since: null,
      createdAt: Date.now(),
      failure: null,
    })
    .then(
      (result) => Object.assign(photo, { result }),
      (error) => (photo.error = String(error)),
    );
  return photo;
};

const commands = {
  clash,
  sendPhoto,
  photo: () => photo,
  watchSends,
  sendLog: () => sendLog.splice(0),
  spot,
  noteSoon: async ({ seconds, title }) => {
    const Notifications = require("expo-notifications");
    await Notifications.setNotificationChannelAsync("lab", { name: "lab", importance: 4 });
    return Notifications.scheduleNotificationAsync({
      content: { title, body: "lab" },
      trigger: { type: "timeInterval", seconds, repeats: false, channelId: "lab" },
    });
  },
  front: () => String(frontPanel()?.memoizedProps.testID ?? "none"),
  clocks,
  animations,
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
    socket.onopen = () => {
      socket.send(JSON.stringify({ hello: true }));
      // A borrowed phone goes dark after 30 s. This ends when the app is not to be seen, and changes no setting.
      require("expo-keep-awake").activateKeepAwakeAsync("lab").catch((error) => console.warn("keep awake", error));
    };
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
