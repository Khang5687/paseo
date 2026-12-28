// Lab only, never shipped. Loaded first in the Android bundle. Presses things and says when the result was drawn.
const PROFILE = false;
const FLOOR = false;
/** Every mark of the app itself, on the phone's clock. */
const stamps = [];
global.__stamp = (name) => {
  if (stamps.length < 400) stamps.push([name, Date.now()]);
};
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
    firstCommitAt ||= lastCommit;
    global.__mark?.("commit");
    if (counting) {
      const { renders } = counting;
      const causesBefore = { ...counting.causes };
      count(root.current, false, "");
      const { actualDuration } = root.current;
      counting.timeline.push([
        Math.round(lastCommit - counting.start),
        Math.round(actualDuration ?? 0),
        counting.renders - renders,
        // What started this screen update, at most four causes.
        Object.keys(counting.causes)
          .filter((cause) => counting.causes[cause] !== causesBefore[cause])
          .slice(0, 4),
      ]);
    }
    if (armed) {
      check(root);
      // What the lab itself costs on this thread.
      watched?.push([Math.round(lastCommit - trafficStart), performance.now() - lastCommit]);
    }
    if (expected) lookForExpected();
  },
};
const roots = new Set();
let commits = 0;
let lastCommit = 0;
let counting = null;
let armed = null;
let expected = null;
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
const newCounts = () => ({
  start: performance.now(),
  renders: 0,
  mounts: 0,
  views: 0,
  names: {},
  self: {},
  causes: {},
  timeline: [],
});
const add = (table, key, amount) => {
  table[key] = (table[key] ?? 0) + amount;
};
/** Which hook of a component changed, or "context" when none did. */
function reason(fiber, before) {
  if (fiber.tag === 1) return fiber.memoizedState !== before.memoizedState ? "state" : "context";
  const changedHooks = [];
  let index = 0;
  for (
    let now = fiber.memoizedState, then = before.memoizedState;
    now && then;
    now = now.next, then = then.next, index += 1
  )
    if (now.queue && now.memoizedState !== then.memoizedState) changedHooks.push(index);
  return changedHooks.length ? `hook ${changedHooks.join("+")}` : "context";
}
function count(fiber, parentRan, path) {
  const before = fiber.alternate;
  const isComponent = [0, 1, 11, 14, 15].includes(fiber.tag);
  const ran = isComponent && Boolean(fiber.flags & 1);
  const name = isComponent ? nameOf(fiber) : fiber.tag === 5 ? String(fiber.type) : "";
  if (ran) {
    counting.renders += 1;
    if (!before) counting.mounts += 1;
    add(counting.names, name, 1);
    if (before && !parentRan)
      add(counting.causes, `${path} > ${name} [${reason(fiber, before)}]`, 1);
  }
  if (fiber.tag === 5 && !before) counting.views += 1;
  let inside = 0;
  if (!before || before.child !== fiber.child) {
    const nextPath = isComponent ? `${path.split(" > ").slice(-3).join(" > ")} > ${name}` : path;
    for (let child = fiber.child; child; child = child.sibling) {
      count(child, isComponent ? ran : parentRan, nextPath);
      inside += child.actualDuration ?? 0;
    }
  }
  if (name && (ran || fiber.tag === 5))
    add(counting.self, name, (fiber.actualDuration ?? 0) - inside);
}
const top = (table, size) =>
  Object.fromEntries(
    Object.entries(table)
      .sort((a, b) => b[1] - a[1])
      .slice(0, size)
      .map(([key, value]) => [key, Math.round(value * 10) / 10]),
  );
const summary = ({ renders, mounts, views, names, self, causes, timeline }) => ({
  renders,
  mounts,
  views,
  names: top(names, 120),
  self: top(self, 120),
  causes: top(causes, 120),
  timeline,
});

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
/** Marks when the list, the first file's lines and every file's lines were on screen, and how many updates it took. */
function diffArrived(root, until) {
  const listed = (fiber) => String(testIdOf(fiber) ?? "").startsWith("diff-file-");
  if (!until.listedAt && changed(root.current, listed)) until.listedAt = performance.now();
  const before = until.files;
  changed(root.current, ({ memoizedProps: props }) => {
    if (
      !props ||
      !Array.isArray(props.files) ||
      !("collapsedFilePaths" in props) ||
      !("mode" in props)
    )
      return false;
    until.files = props.files;
    return true;
  });
  const { files } = until;
  if (!files?.length) return false;
  if (files !== before) until.updates = (until.updates ?? 0) + 1;
  const shown = (file) =>
    file.hunks.length > 0 || file.status === "binary" || file.status === "too_large";
  if (!until.firstAt && shown(files[0])) until.firstAt = performance.now();
  // The header and the lines of the top file are in the same picture.
  if (until.firstAt && until.listedAt && !until.topAt) {
    until.topAt = performance.now();
    void twoFrames().then(() => (until.topDrawnAt = performance.now()));
  }
  return Boolean(until.topAt) && files.every(shown);
}
let switchCover = null;
/** The original app covers the whole deck from outside it, and its context holds the chat it waits for. */
function isSwitchCoverUp() {
  switchCover ??= inTree(
    (fiber) => fiber.tag === 10 && typeof fiber.memoizedProps?.value?.present === "function",
  )?.type;
  if (!switchCover) return false;
  return Boolean(inTree((fiber) => fiber.type === switchCover && fiber.memoizedProps.value));
}
/** What he sees: the app lifts its cover on Android's own thread, and React hears of the end of the switch later. */
let coverRuntime = null;
function isCoverDrawn() {
  coverRuntime ??= inTree(
    (fiber) => fiber.tag === 10 && Boolean(fiber.memoizedProps?.value?.covering && fiber.memoizedProps.value.controller),
  )?.memoizedProps.value;
  return coverRuntime ? coverRuntime.covering.value === true : isSwitchCoverUp();
}
const holdsWords = (props, words) =>
  (typeof props === "string" ? [props] : [props?.children, props?.text, props?.message]).some(
    (word) => typeof word === "string" && word.includes(words),
  );
function isInside(fiber, testID) {
  for (let node = fiber; node; node = node.return) if (testIdOf(node) === testID) return true;
  return false;
}
/** Looks only at what a drawing changed: the whole tree each time took 0.5 s of the thread in a tap on a notification. */
function chatArrived(root, until) {
  until.coverUp ??= isSwitchCoverUp();
  let panel = null;
  changed(root.current, (fiber) => {
    // The panel of the chat is the one on screen.
    if (testIdOf(fiber) === until.chat && fiber.memoizedProps.active === true) panel = fiber;
    else if (switchCover && fiber.type === switchCover)
      until.coverUp = Boolean(fiber.memoizedProps.value);
    else if (
      until.news &&
      !until.fresh &&
      holdsWords(fiber.memoizedProps, until.news) &&
      isInside(fiber, until.chat)
    )
      until.fresh = true;
    return false;
  });
  if (panel) until.panelAt ??= performance.now();
  if (panel && !until.shownAt) {
    if (hasMessage(panel)) until.messageAt ??= performance.now();
    // The app covers the messages with a loading state until the list has placed them, and the
    // whole chat with a cover while the drawer slides.
    const covers = ["agent-initial-fill", "agent-history-overlay"];
    until.placing = Boolean(walk(panel.child, (node) => covers.includes(testIdOf(node))));
    // The words that came to the host after the phone last had the chat, when it had them before the tap.
    if (until.news)
      until.fresh ||= Boolean(
        walk(panel.child, ({ memoizedProps }) => holdsWords(memoizedProps, until.news)),
      );
  }
  if (!until.messageAt) return false;
  if (!until.placing) until.placedAt ??= performance.now();
  if (!until.placing && !until.unmaskedAt && !isCoverDrawn()) until.unmaskedAt = performance.now();
  if (!until.placing && !until.coverUp) until.shownAt ??= performance.now();
  return Boolean(until.shownAt) && (!until.news || Boolean(until.fresh));
}
function matches(root, until) {
  // The chat as he left it, in the cover under the sidebar: when it is there, before the real one.
  if (until.look && !until.lookAt && changed(root.current, (fiber) => testIdOf(fiber) === "lab-look")) {
    until.lookAt = performance.now();
    void twoFrames().then(() => (until.lookDrawnAt = performance.now()));
  }
  if (until.boot) return bootArrived(root, until);
  if (until.diff) return diffArrived(root, until);
  if (until.chat) {
    return chatArrived(root, until);
  }
  // A page built ahead is in the tree before the tap, on a screen the navigator keeps at 0.
  return Boolean(
    walk(
      root.current,
      (fiber) => String(testIdOf(fiber) ?? "").startsWith(until.testID) && !isOnWaitingScreen(fiber),
    ),
  );
}
function isOnWaitingScreen(fiber) {
  for (let node = fiber.return; node; node = node.return)
    if (node.memoizedProps?.activityState === 0) return true;
  return false;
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
/** What the engine says about its memory: how often it cleaned, and what it thinks is outside of it. */
const heap = () =>
  Object.fromEntries(
    Object.entries(globalThis.HermesInternal?.getInstrumentedStats?.() ?? {}).filter(([name]) =>
      /numGCs|gcCPU|externalBytes|allocatedBytes|heapSize/i.test(name),
    ),
  );
async function quiet(ms = 700) {
  const until = Date.now() + 15000;
  while (performance.now() - lastCommit < ms && Date.now() < until) await wait(50);
}

/** Time between the frames of the UI thread, which moves the drawer. The JS thread can be busy meanwhile. */
function recordUiFrames() {
  const { runOnUI, runOnUISync } = require("react-native-worklets");
  runOnUI(() => {
    "worklet";
    global.__frameGaps = [];
    global.__frameLast = 0;
    global.__frameFirst = 0;
    global.__frameOn = true;
    const tick = (at) => {
      if (global.__frameLast) global.__frameGaps.push(Math.round(at - global.__frameLast));
      global.__frameLast = at;
      global.__frameFirst ||= Date.now();
      if (global.__frameOn) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  })();
  return () =>
    runOnUISync(() => {
      "worklet";
      global.__frameOn = false;
      return { gaps: global.__frameGaps, first: global.__frameFirst };
    });
}

/** What went over the app's own sockets: [ms since the press, "<" in or ">" out, size, kind]. */
let traffic = null;
let trafficStart = 0;
const PlainWebSocket = globalThis.WebSocket;
const kindOf = (data) =>
  typeof data === "string"
    ? (data
        .slice(0, 400)
        .match(/"type":"[^"]+"/g)
        ?.map((found) => found.slice(8, -1))
        .join("/") ?? data)
    : "binary";
const note = (direction, data) =>
  traffic?.push([
    Math.round(performance.now() - trafficStart),
    direction,
    data.length ?? data.byteLength ?? 0,
    kindOf(data),
  ]);
globalThis.WebSocket = class extends PlainWebSocket {
  constructor(url, ...rest) {
    super(url, ...rest);
    if (String(url).includes(":6900")) return;
    note("*", "call");
    this.addEventListener("open", () => note("*", "open"));
    this.addEventListener("message", ({ data }) => note("<", data));
  }
  send(data) {
    note(">", data);
    super.send(data);
  }
};

// Which timers fire while nothing happens on screen.
let fired = null;
for (const kind of ["setInterval", "setTimeout"]) {
  const plain = globalThis[kind];
  globalThis[kind] = (run, ms, ...rest) =>
    plain(
      (...args) => {
        if (fired) {
          const key = `${kind} ${ms ?? 0} ${run.name}`;
          fired[key] = (fired[key] ?? 0) + 1;
        }
        return run(...args);
      },
      ms,
      ...rest,
    );
}

/** When the app hears of a tap on a notification and that it is in front, and how long its script is busy. */
setTimeout(() => {
  require("react-native").AppState.addEventListener("change", (state) => note("*", `app ${state}`));
  require("expo-notifications").addNotificationResponseReceivedListener(() => note("*", "tap"));
  let last = performance.now();
  const beat = () => {
    const now = performance.now();
    if (now - last > 60) note("*", `busy ${Math.round(now - last)}`);
    last = now;
    setTimeout(beat, 10);
  };
  beat();
}, 0);

/** Ticks sent from a thread of Android's, whatever the app does: [when it was sent, how late it came]. */
let ticks = null;
let watched = null;
require("react-native").DeviceEventEmitter.addListener("labTick", (at) => {
  ticks?.push([Math.round(at), Date.now() - at]);
});

const hostRuntime = () => require("./runtime/host-runtime").getHostRuntimeStore();
const navigation = () => require("./stores/navigation-active-workspace-store");
const commands = {
  fresh: () => freshAt && freshAt - loaded,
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
  where: ({ testID }) =>
    new Promise((resolve, reject) => {
      const host = inTree((fiber) => fiber.tag === 5 && testIdOf(fiber) === testID);
      const view = host?.stateNode.canonical?.publicInstance;
      if (!view) return reject(new Error(`no view called ${testID}`));
      view.measureInWindow((x, y, width, height) => resolve({ x, y, width, height }));
    }),
  measure: async ({ testID, go, until, count: counts, copy }) => {
    counting = counts ? newCounts() : null;
    const firstCommit = commits;
    const heaps = [heap()];
    const start = performance.now();
    const startedAt = Date.now();
    let copyDrawn;
    if (copy) {
      // The screen as it last was, first; the real one only after that picture is on the screen.
      const up = watch({ testID: "lab-floor" });
      setFloor(copied);
      copyDrawn = (await up).drawn - start;
    }
    const marks = [];
    global.__mark = (name) => marks.push([Math.round(performance.now() - start), name]);
    const seen = watch(until);
    const stopFrames = recordUiFrames();
    traffic = [];
    ticks = [];
    watched = [];
    trafficStart = start;
    if (go) commands.go(go);
    else if (testID) press(testID);
    const handled = performance.now() - start;
    const result = await Promise.race([seen, wait(30000)]);
    armed = null;
    const { gaps: uiFrames, first: uiFirst } = stopFrames();
    if (!result) throw new Error(`never saw ${JSON.stringify(until)}`);
    const { committed, drawn } = result;
    heaps.push(heap());
    global.__mark = undefined;
    if (copy) setFloor(null);
    await quiet();
    heaps.push(heap());
    const react = counting && summary(counting);
    counting = null;
    const sent = traffic;
    traffic = null;
    const beats = ticks.map(([at, late]) => [at - startedAt, late]);
    ticks = null;
    const lab = watched;
    watched = null;
    return {
      copyDrawn,
      startedAt,
      uiFirst: uiFirst - startedAt,
      placed: until.placedAt && until.placedAt - start,
      unmasked: until.unmaskedAt && until.unmaskedAt - start,
      look: until.lookAt && until.lookAt - start,
      lookDrawn: until.lookDrawnAt && until.lookDrawnAt - start,
      handled,
      heaps,
      sent,
      beats,
      lab,
      marks,
      panel: until.panelAt && until.panelAt - start,
      message: until.messageAt && until.messageAt - start,
      shown: until.shownAt && until.shownAt - start,
      listed: until.listedAt && until.listedAt - start,
      first: until.firstAt && until.firstAt - start,
      top: until.topAt && until.topAt - start,
      topDrawn: until.topDrawnAt && until.topDrawnAt - start,
      updates: until.updates,
      committed: committed - start,
      drawn: drawn - start,
      quiet: lastCommit - start,
      commits: commits - firstCommit,
      uiFrames,
      react,
    };
  },
  idle: async ({ ms }) => {
    const firstCommit = commits;
    fired = {};
    await wait(ms);
    const timers = fired;
    fired = null;
    return { commits: commits - firstCommit, timers };
  },
  /** What the script does while letters come in. */
  typed: async ({ ms, count: counts }) => {
    counting = counts ? newCounts() : null;
    const firstCommit = commits;
    const until = performance.now() + ms;
    const gaps = [];
    let last = performance.now();
    while (last < until) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const now = performance.now();
      gaps.push(now - last);
      last = now;
    }
    const react = counting && summary(counting);
    counting = null;
    return {
      commits: commits - firstCommit,
      worst: Math.max(...gaps),
      late: gaps.filter((gap) => gap > 25).length,
      all: gaps.length,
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
    return {
      worst: Math.max(...gaps),
      late: gaps.filter((gap) => gap > 25).length,
      all: gaps.length,
    };
  },
};

/** The first chat after a start: when it has a message, and when nothing covers it any more. */
function bootArrived(root, until) {
  if (!until.messageAt && hasMessage(root.current)) until.messageAt = performance.now();
  if (!until.messageAt) return false;
  const covers = ["agent-initial-fill", "agent-history-overlay"];
  const isCover = (node) =>
    covers.includes(testIdOf(node)) || (node.type?.name === "LaunchScreen" && node.child !== null);
  return !walk(root.current, isCover) && !isSwitchCoverUp();
}

/** For starts that end somewhere else than on the saved chat: when each thing was there, on the phone's own clock. */
function lookForExpected() {
  const { chat, agentId, ids, found, wanted, resolve, words } = expected;
  // The logo of the launch cover. A release build has other names for components.
  if (inTree(({ memoizedProps: props }) => props?.size === 182 && props.color === "#ffffff")) return;
  const at = Date.now();
  for (const id of ids)
    if (!found[id] && inTree((node) => String(testIdOf(node) ?? "").startsWith(id))) found[id] = at;
  if (chat) {
    const panel = inTree((node) => testIdOf(node) === chat && node.memoizedProps.active === true);
    const covers = ["agent-initial-fill", "agent-history-overlay"];
    const isShown =
      panel?.child &&
      hasMessage(panel) &&
      !walk(panel.child, (node) => covers.includes(testIdOf(node))) &&
      !isSwitchCoverUp();
    if (isShown) {
      found.shown ??= at;
      const { sessions } = require("./stores/session-store").useSessionStore.getState();
      const isNews = Object.values(sessions).some(
        (session) => session.agentAuthoritativeHistoryApplied.get(agentId) === true,
      );
      if (isNews) found.news ??= at;
      const isIn = (text) => typeof text === "string" && text.includes(words);
      if (
        words &&
        !found.words &&
        walk(panel.child, ({ memoizedProps: props }) =>
          typeof props === "string"
            ? isIn(props)
            : [props?.children, props?.text, props?.message].some(isIn),
        )
      )
        found.words = at;
    }
  }
  if (!wanted.every((name) => found[name])) return;
  expected = null;
  resolve(found);
}
commands.expect = ({ chat, agentId, ids = [], wanted, words }) =>
  new Promise((resolve) => {
    const found = {};
    expected = { chat, agentId, ids, found, wanted, resolve, words };
    lookForExpected();
    setTimeout(() => {
      if (expected?.found === found) expected = null;
      resolve(found);
    }, 25_000);
  });
/** Opens a chat, then notes every change of: the chat in front, its text box, what covers it, the focus, the finger. */
commands.tapTrace = async ({ chat, go, testID, ms }) => {
  const { TextInput } = require("react-native");
  const { subscribeNativeUserActivity } = require("./hooks/native-user-activity");
  const start = Date.now();
  const log = [];
  const at = () => Date.now() - start;
  let boxes = 0;
  const known = new Map();
  const read = () => {
    const panel = inTree((node) => testIdOf(node) === chat && node.memoizedProps.active === true);
    const root =
      panel?.child && walk(panel.child, (node) => testIdOf(node) === "message-input-root");
    // The native text box itself: a new one means a finger on the old one is lost.
    const box =
      root &&
      walk(root.child, (node) => node.tag === 5 && /TextInput/.test(String(node.type)))?.stateNode
        .canonical?.publicInstance;
    if (box && !known.has(box)) known.set(box, (boxes += 1));
    const covers = panel?.child
      ? [
          "agent-loading",
          "agent-initial-fill",
          "agent-history-overlay",
          "workspace-loading",
        ].filter((id) => walk(panel.child, (node) => testIdOf(node) === id))
      : [];
    const focused = TextInput.State.currentlyFocusedInput();
    let focus = "none";
    if (focused) focus = known.has(focused) ? `box ${known.get(focused)}` : "another box";
    return JSON.stringify({
      inFront: Boolean(panel),
      box: box ? known.get(box) : 0,
      messages: Boolean(panel && hasMessage(panel)),
      covers: isSwitchCoverUp() ? [...covers, "switch"] : covers,
      focus,
    });
  };
  const stop = subscribeNativeUserActivity(() => log.push([at(), "finger"]));
  if (go) commands.go(go);
  else press(testID);
  let last = "";
  let lastFrame = performance.now();
  while (at() < ms) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const now = performance.now();
    if (now - lastFrame > 100) log.push([at(), `busy ${Math.round(now - lastFrame)}`]);
    lastFrame = now;
    const next = read();
    if (next !== last) log.push([at(), JSON.parse(next)]);
    last = next;
  }
  stop();
  return { start, log };
};
commands.stamps = () => stamps;
/** The keyboard to the text box of the chat on screen, for a simulator that takes no taps. */
commands.focus = ({ chat }) => {
  const panel = inTree((node) => testIdOf(node) === chat && node.memoizedProps.active === true);
  const root = panel?.child && walk(panel.child, (node) => testIdOf(node) === "message-input-root");
  const box = root && walk(root.child, (node) => node.tag === 5 && /TextInput/.test(String(node.type)));
  if (!box) throw new Error("no text box");
  box.stateNode.canonical.publicInstance.focus();
};

/** The least any code of ours could take: the same views as a screen has now, with none of our code around them. */
let setFloor = null;
if (FLOOR) {
  const { createElement, Fragment, useState } = require("react");
  const { AppRegistry, StyleSheet } = require("react-native");
  const style = { ...StyleSheet.absoluteFillObject, backgroundColor: "#ffffff", zIndex: 1000 };
  function FloorLayer({ children }) {
    const [shown, set] = useState(null);
    setFloor = set;
    return createElement(
      Fragment,
      null,
      children,
      shown && createElement("RCTView", { style, testID: "lab-floor", collapsable: false }, shown),
    );
  }
  AppRegistry.setWrapperComponentProvider(() => FloorLayer);
}
let copied = null;
let copiedViews = 0;
function copyOf(fiber) {
  const { createElement } = require("react");
  const parts = [];
  for (let node = fiber; node; node = node.sibling) {
    if (node.tag === 22 && node.memoizedState !== null) continue; // hidden
    if (node.tag === 6) parts.push(String(node.memoizedProps));
    else if (node.tag === 5) {
      const props = { key: parts.length };
      for (const [name, value] of Object.entries(node.memoizedProps))
        if (!["children", "ref", "testID", "nativeID", "key"].includes(name) && typeof value !== "function")
          props[name] = value;
      copiedViews += 1;
      // A screen of the navigator, a web page and a text box are more than a view: a plain one instead.
      const type = /RNSScreen|WebView|TextInput/.test(String(node.type)) ? "RCTView" : node.type;
      parts.push(createElement(type, props, ...copyOf(node.child)));
    } else parts.push(...copyOf(node.child));
  }
  return parts;
}
commands.copy = ({ testID, screen }) => {
  let from = inTree(
    (node) =>
      String(testIdOf(node) ?? "").startsWith(testID) &&
      (!("active" in node.memoizedProps) || node.memoizedProps.active === true),
  );
  if (!from) throw new Error(`nothing to copy called ${testID}`);
  // The whole screen it is on.
  while (screen && from.return && !(from.tag === 5 && /RNSScreen$/.test(String(from.type)))) from = from.return;
  copiedViews = 0;
  copied = copyOf(from.child);
  return copiedViews;
};
/** What the engine holds after a full clean, in MB. Pictures and views are not in it. */
commands.heap = () => {
  global.gc?.();
  const all = global.HermesInternal?.getInstrumentedStats?.() ?? {};
  const held = Object.entries(all).filter(([name]) => /allocatedBytes|heapSize|externalBytes/i.test(name));
  return {
    cleaned: typeof global.gc === "function",
    ...Object.fromEntries(held.map(([name, bytes]) => [name, Math.round(bytes / 10485.76) / 100])),
  };
};
/** For a trial app that shows a chat as it was left (mobile-panels/last-look.tsx). */
commands.keepLook = ({ testID, key }) => {
  commands.copy({ testID });
  globalThis.__looks.set(key, copied);
};
commands.lookLog = () => globalThis.__lookLog.splice(0);
commands.dropLook = ({ key }) => globalThis.__looks.delete(key);
let kept = [];
commands.keepCopy = () => kept.push(copied);
commands.dropCopies = () => {
  kept = [];
  copied = null;
};
commands.clearFloor = async () => {
  setFloor(null);
  await quiet();
};
commands.floor = async ({ kind, uri }) => {
  const { createElement } = require("react");
  const { Image, StyleSheet, TextInput } = require("react-native");
  let loadedAt = null;
  const image = new Promise((resolve) => (loadedAt = resolve));
  const kinds = {
    copy: () => copied,
    text: () => createElement("RCTText", { style: { marginTop: 200, fontSize: 20 } }, "Hello"),
    picture: () =>
      createElement(Image, {
        source: { uri },
        fadeDuration: 0,
        onLoad: () => loadedAt(performance.now()),
        style: StyleSheet.absoluteFillObject,
      }),
    // Letters into React Native's own text box, with nothing of the app around it.
    input: () =>
      createElement(TextInput, {
        multiline: true,
        style: { ...StyleSheet.absoluteFillObject, fontSize: 16, padding: 40 },
      }),
  };
  const start = performance.now();
  const seen = watch({ testID: "lab-floor" });
  setFloor(kinds[kind]());
  const { committed, drawn } = await seen;
  const loadedIn = kind === "picture" ? (await image) - start : null;
  if (kind === "picture") await twoFrames();
  const pictureDrawn = performance.now() - start;
  await quiet();
  return { committed: committed - start, drawn: drawn - start, loaded: loadedIn, pictureDrawn };
};
/** The workspace on the screen. */
commands.front = () => ({
  front: String(
    testIdOf(
      inTree(
        (node) => String(testIdOf(node) ?? "").startsWith("workspace-deck-entry-") && node.memoizedProps.active === true,
      ) ?? { memoizedProps: {} },
    ) ?? "",
  ),
});
/** Its links to its hosts closed, as 10 s after he left it. */
commands.closeLinks = () => hostRuntime().closeSocketsNow();
commands.link = ({ serverId }) => hostRuntime().getClient(serverId)?.getConnectionState().status ?? "no client";
let sending = null;
/** A message with a photo, sent as the text box sends it. */
commands.sendPhoto = async ({ serverId, agentId, uri }) => {
  const { persistAttachmentFromFileUri } = require("./attachments/service");
  const metadata = await persistAttachmentFromFileUri({ uri, mimeType: "image/png", fileName: "photo.png" });
  const id = `lab-${Date.now()}`;
  const mine = { id, startedAt: Date.now(), size: metadata.byteSize, tries: 0 };
  sending = mine;
  const { useOutboxStore } = require("./composer/outbox/store");
  const stop = useOutboxStore.subscribe(({ entries, waiting }, before) => {
    if (waiting[id] && !before.waiting[id]) mine.tries += 1;
    if (entries[id] || !before.entries[id]) return;
    mine.arrivedMs = Date.now() - mine.startedAt;
    stop();
  });
  void require("./composer/outbox")
    .sendThroughOutbox({
      id,
      serverId,
      agentId,
      text: "Photo: emit 1 coalesced agent stream updates",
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
      (result) => Object.assign(sending, { result, tookMs: Date.now() - sending.startedAt }),
      (error) => (sending.error = String(error)),
    );
};
commands.photo = () => sending;
let recording = null;
commands.record = async () => {
  const { createAudioEngine } = require("./audio");
  recording = { bytes: 0, stops: 0 };
  recording.engine = createAudioEngine(
    {
      onCaptureData: (pcm) => (recording.bytes += pcm.length),
      onVolumeLevel() {},
      onInterruption: () => (recording.stops += 1),
    },
    { captureMode: "dictation" },
  );
  await recording.engine.initialize();
  await recording.engine.startCapture();
};
commands.recorded = () => ({ bytes: recording.bytes, stops: recording.stops });
commands.recordEnd = () => recording.engine.stopCapture();
commands.path = (path) => require("expo-router").router.push(path);
commands.settings = (updates) => require("./hooks/use-settings").persistAppSettings(updates);

const loaded = performance.now();
const loadedAtEpoch = Date.now();
let moduleDone = 0;
let firstCommitAt = 0;
setTimeout(() => (moduleDone = performance.now()), 0);
if (PROFILE) counting = newCounts();
/** When the list of chats from the host itself was in, which is when nothing old is left on the screen. */
let freshAt = 0;
const freshTimer = setInterval(() => {
  if (!moduleDone) return;
  const { sessions } = require("./stores/session-store").useSessionStore.getState();
  if (!Object.values(sessions).some((session) => session.hasHydratedAgents)) return;
  freshAt = performance.now();
  clearInterval(freshTimer);
}, 25);
const boot = { boot: true };
const coldSeen = watch(boot);
function connect() {
  const socket = new PlainWebSocket("ws://localhost:6900");
  socket.onopen = () => {
    socket.send(JSON.stringify({ hello: loaded }));
    void coldSeen.then(({ committed, drawn }) => {
      // Only means something with the engine's "no garbage collection before this" switch on.
      global.HermesInternal?.ttiReached?.();
      const react = counting && summary(counting);
      counting = null;
      socket.send(
        JSON.stringify({
          cold: {
            react,
            sinceLoad: drawn - loaded,
            committed: committed - loaded,
            message: boot.messageAt - loaded,
            moduleDone: moduleDone - loaded,
            firstCommit: firstCommitAt - loaded,
            loadedAtEpoch,
            modtimes: global.__modtimes,
            native: [loaded, global.nativePerformanceNow?.()],
          },
        }),
      );
    });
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

/** Which views Reanimated has written to: it writes those again on every React commit. */
function watchAnimatedViews() {
  const { runOnUISync } = require("react-native-worklets");
  require("react-native-reanimated");
  runOnUISync(() => {
    "worklet";
    const write = global._updateProps;
    global.__animatedViews = new Map();
    global._updateProps = (operations) => {
      for (const { shadowNodeWrapper, updates } of operations)
        global.__animatedViews.set(shadowNodeWrapper, JSON.stringify(updates).slice(0, 160));
      return write(operations);
    };
  });
}
if (PROFILE) setTimeout(watchAnimatedViews, 0);
commands.animatedViews = () => {
  const { runOnUISync } = require("react-native-worklets");
  return runOnUISync(() => {
    "worklet";
    return [...global.__animatedViews.values()];
  });
};
