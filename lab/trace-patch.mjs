// Adds `--trace <dir>` to measure-app-speed.mjs: the browser's own recording of each opening, and the
// same chat drawn from its finished HTML and styles on an empty page, with none of our code.
import { readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2];
let source = readFileSync(file, "utf8");
const replace = (from, to) => {
  if (source.split(from).length !== 2)
    throw new Error(`not exactly once: ${from} (${source.split(from).length - 1})`);
  source = source.replace(from, () => to);
};
replace(`    json: { type: "string" },`, `    json: { type: "string" },\n    trace: { type: "string" },\n    why: { type: "boolean", default: false },\n    without: { type: "string" },`);
replace(
  `addEventListener(type, () => (meter.start ??= performance.now()), true);`,
  `addEventListener(type, () => {
      if (meter.start !== null) return;
      meter.start = performance.now();
      performance.mark("lab-tap");
    }, true);`,
);
replace(
  `  globalThis.__speed = meter;`,
  `  globalThis.__speed = meter;
  // Every change to a style sheet, and to the page's outer elements, with who made it.
  const changes = (globalThis.__styleChanges = []);
  const note = (what, text) =>
    changes.push([Math.round(performance.now() - (meter.start ?? 0)), what, String(text).slice(0, 160), new Error().stack.split("\\n").slice(3, 7).map((line) => line.trim().slice(0, 90))]);
  for (const Sheet of [CSSStyleSheet, CSSGroupingRule]) {
    for (const name of ["insertRule", "deleteRule"]) {
      const real = Sheet.prototype[name];
      Sheet.prototype[name] = function (...rest) {
        note(Sheet.name + "." + name, rest[0]);
        return real.apply(this, rest);
      };
    }
  }
  const wrap = (owner, name, say) => {
    const real = owner?.[name];
    if (typeof real !== "function") return;
    owner[name] = function (...rest) {
      note(name, say ? say(rest, this) : rest[0]);
      return real.apply(this, rest);
    };
  };
  wrap(Object.getPrototypeOf(document.fonts), "add", ([face]) => face.family);
  wrap(Object.getPrototypeOf(document.fonts), "delete", ([face]) => face.family);
  wrap(CSSKeyframesRule.prototype, "appendRule");
  wrap(CSSStyleSheet.prototype, "replaceSync");
  wrap(CSSStyleSheet.prototype, "addRule");
  const text = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, "cssText");
  Object.defineProperty(CSSStyleDeclaration.prototype, "cssText", {
    ...text,
    set(value) {
      if (this.parentRule) note("rule text", this.parentRule.selectorText + " " + this.cssText + " => " + value);
      text.set.call(this, value);
    },
  });
  if (globalThis.__without === "deletes") CSSGroupingRule.prototype.deleteRule = function () {};
  const outer = (element) => element === document.documentElement || element === document.body || element?.id === "root" || element?.tagName === "STYLE";
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes" && outer(record.target)) note("attribute", record.target.tagName + " " + record.attributeName + "=" + record.target.getAttribute(record.attributeName));
      if (record.type === "childList" && [...record.addedNodes, ...record.removedNodes].some((node) => node.tagName === "STYLE" || node.tagName === "LINK")) note("style tag", [...record.addedNodes, ...record.removedNodes].map((node) => (node.outerHTML ?? "").slice(0, 100)));
    }
  }).observe(document, { subtree: true, childList: true, attributes: true });
  document.fonts?.addEventListener?.("loadingdone", (event) => note("font", event.fontfaces.map((face) => face.family + " " + face.weight)));`,
);
replace(
  `        meter.seen = performance.now();
        return;`,
  `        meter.seen = performance.now();
        performance.mark("lab-seen");
        return;`,
);
replace(
  `    const before = await work(cdp);
    await act();
    await page.waitForFunction(() => globalThis.__speed.seen !== null, null, { polling: 50 });
    await settle(page);`,
  `    const before = await work(cdp);
    if (args.trace) {
      mkdirSync(args.trace, { recursive: true });
      const included = ["devtools.timeline", "disabled-by-default-devtools.timeline", "v8.execute", "v8", "blink.user_timing", "cc", "disabled-by-default-devtools.timeline.stack", ...(args.why ? ["disabled-by-default-devtools.timeline.invalidationTracking"] : [])];
      device.tracer ??= await browser.newBrowserCDPSession();
      await device.tracer.send("Tracing.start", {
        transferMode: "ReturnAsStream",
        traceConfig: { recordMode: "recordUntilFull", traceBufferSizeInKb: 1_500_000, includedCategories: included },
      });
    }
    await act();
    await page.waitForFunction(() => globalThis.__speed.seen !== null, null, { polling: 50 });
    await settle(page);
    if (args.trace) {
      const complete = new Promise((resolve) => device.tracer.once("Tracing.tracingComplete", resolve));
      await device.tracer.send("Tracing.end");
      const { stream } = await complete;
      const chunks = [];
      for (;;) {
        const { data, eof, base64Encoded } = await device.tracer.send("IO.read", { handle: stream });
        chunks.push(base64Encoded ? Buffer.from(data, "base64").toString("utf8") : data);
        if (eof) break;
      }
      writeFileSync(\`\${args.trace}/\${part}-\${Date.now()}.json\`, chunks.join(""));
      console.log(part, JSON.stringify(await page.evaluate(() => globalThis.__styleChanges.splice(0))));
    }
    if (args.trace)
      console.log(part, await page.evaluate(() => {
        const count = (root) => root.querySelectorAll("*").length;
        const most = [];
        const walk = (element, deep) => {
          const n = count(element);
          if (n < 300 || deep > 60) return;
          const id = element.dataset?.testid;
          if (id) most.push(id.slice(0, 60) + "=" + n + (element.getBoundingClientRect().width ? "" : " hidden"));
          for (const child of element.children) walk(child, deep + 1);
        };
        walk(document.body, 0);
        return "all " + count(document) + " " + most.join(", ");
      }));`,
);
replace(
  `  await context.addInitScript(installMeter);`,
  `  await context.addInitScript(\`globalThis.__without = \${JSON.stringify(args.without ?? null)}\`);
  await context.addInitScript(installMeter);`,
);
replace(
  `const measureScroll = async (device) => {`,
  `/** The open chat, or one line of text, put on an empty page by a tap. */
async function measureFloor(device, chat) {
  const parts = await device.page.evaluate((selector) => {
    const root = document.querySelector(selector);
    const box = root.getBoundingClientRect();
    const css = [...document.styleSheets].flatMap((sheet) => {
      try {
        return [...sheet.cssRules].map((rule) => rule.cssText);
      } catch {
        return [];
      }
    });
    const page = document.documentElement;
    return {
      html: root.outerHTML,
      elements: root.querySelectorAll("*").length,
      css: css.join("\\n"),
      box: { left: box.left, top: box.top, width: box.width, height: box.height },
      attributes: [page, document.body].map((element) =>
        [...element.attributes].map(({ name, value }) => [name, value]),
      ),
    };
  }, \`[data-testid="\${deckKey(chat)}"]\`);
  const page = await device.context.newPage();
  const cdp = await device.context.newCDPSession(page);
  await cdp.send("Performance.enable", { timeDomain: "threadTicks" });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
  const empty = { page, cdp };
  for (const [part, html] of [
    ["floor-line", '<span data-testid="assistant-message">One line of text.</span>'],
    ["floor-chat", parts.html],
  ]) {
    await page.route("**/lab-floor", (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html><title>floor</title>" }),
    );
    await page.goto(\`\${args.url}/lab-floor\`);
    await page.evaluate(
      ({ part, html, parts }) => {
        document.documentElement.replaceChildren(document.createElement("head"), document.createElement("body"));
        [document.documentElement, document.body].forEach((element, index) => {
          for (const [name, value] of parts.attributes[index]) element.setAttribute(name, value);
        });
        const style = document.createElement("style");
        style.textContent = part === "floor-chat" ? parts.css : "";
        document.head.append(style);
        const place = document.createElement("div");
        place.style.cssText = \`position:absolute;display:flex;left:\${parts.box.left}px;top:\${parts.box.top}px;width:\${parts.box.width}px;height:\${parts.box.height}px\`;
        const button = document.createElement("button");
        button.style.cssText = "position:absolute;left:0;top:0;width:60px;height:60px";
        button.id = "go";
        document.body.append(place, button);
        button.addEventListener("click", () => {
          place.innerHTML = html;
        });
      },
      { part, html, parts },
    );
    await measure(empty, part, \`meter.shown('[data-testid="assistant-message"]')\`, () =>
      page.locator("#go").tap(),
    );
    rows.get(part).at(-1).elements = part === "floor-chat" ? parts.elements : 1;
    if (args.trace && rows.get(part).length === 1)
      await page.screenshot({ path: \`\${args.trace}/\${part}.png\` });
  }
  await page.close();
}

const measureScroll = async (device) => {`,
);
replace(
  `    for (const index of [20, 21, 22]) await openChat(device, "open-short", pick(index));`,
  `    for (const index of [20, 21, 22]) {
      await openChat(device, "open-short", pick(index));
      if (args.trace) await measureFloor(device, pick(index));
    }`,
);
writeFileSync(file, source);

// A build with __readAhead stands for a mouse that was over the row for a moment before the tap.
replace(
  `  await measure(device, part, chatShown(chat), () => row.tap());`,
  `  if (part === "open-short" && (await page.evaluate(([server, agent]) => {
    if (!globalThis.__readAhead) return false;
    return globalThis.__readAhead(server, agent).then(() => true);
  }, [world.serverId, chat.agentId]))) await settle(page);
  await measure(device, part, chatShown(chat), () => row.tap());`,
);
