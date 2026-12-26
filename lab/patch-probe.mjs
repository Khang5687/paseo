// patch-probe.mjs: puts the log calls of probe.js in files that cannot be wrapped from outside. Run in the tree of the
// probed commit on the build machine, after its packages are built. It stops when a place is not there.
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";

function patch(path, edits) {
  let text = readFileSync(path, "utf8");
  // An edit is [from, to], or a list of them, one for each version of the code.
  for (const edit of edits) {
    const ways = Array.isArray(edit[0]) ? edit : [edit];
    const fits = ways.filter(([from]) => text.split(from).length === 2);
    if (fits.length !== 1) throw new Error(`${path}: ${fits.length} places fit: ${ways[0][0]}`);
    const [[from, to]] = fits;
    text = text.split(from).join(to);
  }
  // A new file, so other names of the old one keep it.
  unlinkSync(path);
  writeFileSync(path, text);
}
/** The function under its old name, inside a span. */
const around = (head, how, name) => {
  const [, fn, params] = /^function (\w+)\(([^)]*)\) \{$/.exec(head);
  return [head, `function ${fn}(${params}) {
  var lab = globalThis.__lab;
  return lab && lab.on ? lab.${how}(${name}, function () { return ${fn}$lab(${params}); }) : ${fn}$lab(${params});
}
function ${fn}$lab(${params}) {`];
};

const renderer = "node_modules/react-native/Libraries/Renderer/implementations/ReactFabric-prod.js";
// This one times each component, which makes all of it slower.
if (process.env.MODE === "probe-b") {
  unlinkSync(renderer);
  copyFileSync(renderer.replace("-prod", "-profiling"), renderer);
}
// Its parameters are one to a line.
const commitHead = /^function commitRoot\([^)]*\) \{$/m.exec(readFileSync(renderer, "utf8"))[0];
patch(renderer, [
  around("function performWorkOnRoot(root$jscomp$0, lanes, forceSync) {", "span", '"react render"'),
  around(commitHead, "span", '"react commit"'),
  around("function flushPassiveEffects() {", "span", '"react effects"'),
  around("function dispatchEvent(target, topLevelType, nativeEvent) {", "task", '"event " + topLevelType'),
]);

for (const end of ["js", "mjs"])
  patch(`node_modules/@legendapp/list/react-native.${end}`, [
    [
      "function requestAdjust(ctx, positionDiff, source) {",
      `function requestAdjust(ctx, positionDiff, source) {
  globalThis.__lab?.mark("list keeps", { by: positionDiff, source, scroll: ctx.state.scroll });`,
    ],
    [
      "function doScrollTo(ctx, params) {",
      `function doScrollTo(ctx, params) {
  globalThis.__lab?.mark("list scrolls", { to: params.offset, animated: !!params.animated, scroll: ctx.state.scroll });`,
    ],
  ]);

const log = (name, data) => `globalThis.__lab?.mark("${name}", ${data});`;
patch("packages/app/src/agent-stream/strategy-native.tsx", [
  [
    "    const isGliding = matchAimRef.current?.glides === true;\n",
    `    ${log("place", `{
      how: how ?? null, inView, viewOffset, topRoom, hasRoom: matchTopRoom, index, depth: match.depth,
      aiming: matchAimRef.current !== null,
      top: state.positionAtIndex(index) ?? null, size: state.sizeAtIndex(index) ?? null,
      guess: getEstimatedItemSize(rows[index]) ?? null, scroll: state.scroll, content: state.contentLength,
      viewport: viewportHeight, lift: keyboardLiftRef.current, bar: findBarRoom, inset: topOverlayInset,
    }`)}
    const isGliding = matchAimRef.current?.glides === true;\n`,
  ],
  [
    "        await aim(tries === 0);\n",
    `        ${log("land aims", "{ tries }")}
        await aim(tries === 0);
        ${log("land aimed", "{ tries, scroll: listRef.current?.getState().scroll }")}\n`,
  ],
  [
    [
      "      if (!matchAimRef.current) placeCurrentMatch();\n",
      `      if (!matchAimRef.current) {
        const aim = placeCurrentMatch();
        if (aim) ${log("watch moves", "null")}
      }\n`,
    ],
    [
      "      if (!isAimingAtMatch()) placeCurrentMatch();\n",
      `      if (!isAimingAtMatch()) {
        const aim = placeCurrentMatch();
        if (aim) ${log("watch moves", "null")}
      }\n`,
    ],
  ],
  [
    "      const match = settlingMatch();\n      if (match) match.changedAt = Date.now();\n",
    `      const match = settlingMatch();
      ${log("row size", `{
        size: info.size, previous: info.previous, index: rowIndexById.get(info.itemData.id) ?? null,
        isMatch: match !== null && getStreamItemMessageId(info.itemData) === match.messageId, settles: match !== null,
      }`)}
      if (match) match.changedAt = Date.now();\n`,
  ],
  [
    [
      "    const canPass = contentHeight - viewportHeight >= matchTopRoom;\n",
      `    const canPass = contentHeight - viewportHeight >= matchTopRoom;
    ${log("room release", "{ room: matchTopRoom, offsetY, canPass, contentHeight, viewportHeight, lift: keyboardLiftRef.current }")}\n`,
    ],
    [
      "    if (scroll > matchTopRoom + 1) return;\n",
      `    ${log("room release", "{ room: matchTopRoom, scroll, contentHeight, viewportHeight, lift: keyboardLiftRef.current }")}
    if (scroll > matchTopRoom + 1) return;\n`,
    ],
    [
      "    if (contentHeight - viewportHeight < matchTopRoom) {\n",
      `    ${log("room release", "{ room: matchTopRoom, contentHeight, viewportHeight, lift: keyboardLiftRef.current }")}
    if (contentHeight - viewportHeight < matchTopRoom) {\n`,
    ],
  ],
  [
    [
      "    if (matchTopRoom > 0) requestAnimationFrame(() => placeCurrentMatch(\"room-added\"));\n",
      `    ${log("room is", "{ room: matchTopRoom }")}
    if (matchTopRoom > 0) requestAnimationFrame(() => placeCurrentMatch("room-added"));\n`,
    ],
    [
      "    if (matchTopRoom > 0) {\n      requestAnimationFrame(",
      `    ${log("room is", "{ room: matchTopRoom }")}
    if (matchTopRoom > 0) {\n      requestAnimationFrame(`,
    ],
  ],
  [
    "    const rises = lift > keyboardLiftRef.current;\n",
    `    const rises = lift > keyboardLiftRef.current;
    ${log("keyboard lift", "{ lift, before: keyboardLiftRef.current }")}\n`,
  ],
  [
    "    scrollKeyboardDismiss.onScroll(event);\n",
    `    scrollKeyboardDismiss.onScroll(event);
    ${log("scrolled", "{ y: contentOffset.y, content: contentSize.height }")}\n`,
  ],
]);
const viewport = readFileSync("packages/app/src/agent-stream/strategy-native.tsx", "utf8");
if (viewport.includes("const hasMatchRows ="))
  patch("packages/app/src/agent-stream/strategy-native.tsx", [
    [
      "    if (!match.isInPlace && !hasMatchRows(match, index)) return null;\n",
      `    if (!match.isInPlace) {
      const isReady = hasMatchRows(match, index);
      ${log("rows ready", "{ isReady, after: Date.now() - match.at, limit: MATCH_ROWS_WAIT_MS }")}
      if (!isReady) return null;
    }\n`,
    ],
  ]);
console.log("probe patches are in");
