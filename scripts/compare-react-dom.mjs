// Compares our patched react-dom with the published one of the same version. Run it after a change
// of React's version or of patches/react-dom+*.patch:
//
//   node scripts/compare-react-dom.mjs [seeds]
//
// Both draw the same random trees of providers, skipped components, readers, state and suspended
// parts, and get the same random updates. After each update the page and the components that ran
// must be the same. Exits 1 at the first difference.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "package.json"));
const BUILDS = {
  development: "react-dom-client.development.js",
  production: "react-dom-client.production.js",
  profiling: "react-dom-profiling.profiling.js",
};
const DEPTH = 5;
const UPDATES = 25;
const [build, seedCount = "120", publishedDir] =
  process.argv[2] in BUILDS ? process.argv.slice(2) : [null, process.argv[2]];

if (build) {
  await compare(build, Number(seedCount), publishedDir);
} else {
  compareAllBuilds(seedCount);
}

function compareAllBuilds(seeds) {
  const { version } = require("react-dom/package.json");
  // In our node_modules, so that the published copy shares React and the scheduler with ours.
  const directory = mkdtempSync(path.join(root, "node_modules/.compare-react-dom-"));
  try {
    run("npm", ["pack", `react-dom@${version}`, "--silent"], directory);
    run("tar", ["xzf", `react-dom-${version}.tgz`], directory);
    // React picks its build when it loads, so each build gets a process of its own.
    for (const name of Object.keys(BUILDS)) {
      const script = fileURLToPath(import.meta.url);
      run(process.execPath, [script, name, seeds, path.join(directory, "package/cjs")], root);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function run(command, args, cwd) {
  const { status, error } = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (status !== 0) throw error ?? new Error(`${command} ${args[0]} failed`);
}

async function compare(name, seeds, published) {
  const isDevelopment = name === "development";
  process.env.NODE_ENV = isDevelopment ? "development" : "production";
  const { JSDOM } = require("jsdom");
  const { window } = new JSDOM("<!doctype html>");
  // React holds back a page that comes within 300 ms of the last one that waited. Without that
  // the two copies are ready at the same moment, however busy the machine is.
  const setTimer = globalThis.setTimeout;
  Object.assign(globalThis, {
    setTimeout: (callback, _delay, ...args) => setTimer(callback, 0, ...args),
    window,
    document: window.document,
    IS_REACT_ACT_ENVIRONMENT: isDevelopment,
  });
  const React = require("react");
  const ours = path.join(path.dirname(require.resolve("react-dom/package.json")), "cjs");
  const clients = [published, ours].map((directory) => require(path.join(directory, BUILDS[name])));
  const settle = async (work) => {
    if (isDevelopment) {
      await React.act(async () => work());
      return;
    }
    work();
    for (let turn = 0; turn < 6; turn += 1) await new Promise((done) => setTimeout(done, 0));
  };

  let updates = 0;
  let changes = 0;
  for (let seed = 1; seed <= seeds; seed += 1) {
    const next = randomFrom(seed);
    const tree = planTree(next);
    const sides = clients.map((client) => createSide(React, client, tree));
    for (const side of sides) await settle(side.start);
    let page = assertSame(sides, `seed ${seed}, first render`);
    const ids = [...sides[0].setters.keys()];
    for (let step = 0; step < UPDATES && ids.length > 0; step += 1) {
      const update = planUpdate(next, ids);
      for (const side of sides) {
        await settle(() => side.apply(update));
        if (update.release) await settle(side.release);
      }
      const now = assertSame(sides, `seed ${seed}, update ${step}`);
      updates += 1;
      if (now !== page) changes += 1;
      page = now;
    }
    for (const side of sides) await settle(side.stop);
  }
  if (changes === 0) throw new Error("No update changed the page, so nothing was compared");
  console.log(`${name}: the same after ${updates} updates, ${changes} of which changed the page`);
  process.exit(0);
}

function assertSame(sides, when) {
  const [published, ours] = sides.map((side) => side.read());
  for (const what of ["page", "errors", "ran"]) {
    if (published[what] === ours[what]) continue;
    console.error(`${when}: different ${what}\n${published[what]}\n${ours[what]}`);
    process.exit(1);
  }
  return ours.page;
}

/** Mulberry32: the same numbers for the same seed. */
function randomFrom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function planTree(next) {
  const kinds = ["provider", "skipped", "reader", "state", "both", "suspense", "box"];
  let id = 0;
  const plan = (depth) => ({
    id: id++,
    kind: depth === 0 ? "reader" : kinds[Math.floor(next() * kinds.length)],
    context: Math.floor(next() * 3),
    children: Array.from({ length: depth === 0 ? 0 : 1 + Math.floor(next() * 3) }, () =>
      plan(depth - 1),
    ),
  });
  return plan(DEPTH);
}

function planUpdate(next, ids) {
  return {
    ids: Array.from(
      { length: 1 + Math.floor(next() * 3) },
      () => ids[Math.floor(next() * ids.length)],
    ),
    by: 1 + Math.floor(next() * 3),
    inTransition: next() < 0.4,
    release: next() < 0.5,
  };
}

/** One of the two copies of react-dom with the planned tree in it. */
function createSide(React, client, tree) {
  const h = React.createElement;
  const contexts = [0, 1, 2].map((index) => React.createContext(`default${index}`));
  const setters = new Map();
  const types = new Map();
  const waits = new Map();
  const errors = [];
  let ran = [];

  const draw = (node) => h(types.get(node.id), { key: node.id });
  const drawChildren = (node) => node.children.map(draw);
  const useValue = (node) => {
    const [value, setValue] = React.useState(0);
    setters.set(node.id, setValue);
    return value;
  };
  const waitFor = (key) => {
    if (!waits.has(key)) waits.set(key, { ...Promise.withResolvers(), done: false });
    return waits.get(key);
  };

  const make = {
    provider(node) {
      // One identity for ever, so only the context can reach what is under them.
      const children = node.children.map((child) =>
        h(
          React.memo(() => draw(child)),
          { key: child.id },
        ),
      );
      return () => {
        const value = useValue(node);
        return h(contexts[node.context], { value: `${node.id}:${value % 3}` }, children);
      };
    },
    skipped: (node) => React.memo(() => h("i", null, drawChildren(node))),
    reader: (node) =>
      React.memo(() => {
        const seen = React.useContext(contexts[node.context]);
        ran.push(node.id);
        return h("b", null, seen, drawChildren(node));
      }),
    state: (node) => () => h("u", null, useValue(node), drawChildren(node)),
    both: (node) => () => {
      const value = useValue(node);
      const seen = React.use(contexts[node.context]);
      return h(contexts[(node.context + 1) % 3], { value: seen + value }, drawChildren(node));
    },
    suspense(node) {
      const Waits = ({ value }) => {
        const seen = React.useContext(contexts[node.context]);
        if (value % 4 === 3) {
          const wait = waitFor(`${node.id}:${value}`);
          if (!wait.done) throw wait.promise;
        }
        return h("s", null, seen, value);
      };
      return () => {
        const value = useValue(node);
        const fallback = h("em", null, "wait");
        return h(React.Suspense, { fallback }, h(Waits, { value }), drawChildren(node));
      };
    },
    box: (node) => () => h("div", null, drawChildren(node)),
  };
  const createTypes = (node) => {
    node.children.forEach(createTypes);
    types.set(node.id, make[node.kind](node));
  };
  createTypes(tree);

  const container = document.createElement("div");
  const reactRoot = client.createRoot(container, {
    onUncaughtError: (error) => errors.push(String(error)),
  });
  return {
    setters,
    start: () => reactRoot.render(draw(tree)),
    stop: () => reactRoot.unmount(),
    apply({ ids, by, inTransition }) {
      const update = () => ids.forEach((id) => setters.get(id)?.((value) => value + by));
      if (inTransition) React.startTransition(update);
      else update();
    },
    release() {
      for (const wait of waits.values()) {
        wait.done = true;
        wait.resolve();
      }
    },
    read() {
      const seen = { page: container.innerHTML, errors: errors.join("\n"), ran: ran.join() };
      ran = [];
      return seen;
    },
  };
}
