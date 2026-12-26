// Lab only. Finds everything that paints a page's own colour straight over the picture behind the app.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import type { Page, TestInfo } from "@playwright/test";

const OUT = "/tmp/audit";

function look() {
  const colors = (globalThis as any).__labColors?.();
  const art = [...document.querySelectorAll("img")].find((it) =>
    it.src.startsWith("data:image/jpeg;base64,/9j/") && it.getBoundingClientRect().width >= innerWidth - 2);
  if (!colors || !art) return [];
  const context = ((globalThis as any).__labContext ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true }));
  const cache = ((globalThis as any).__labCache ??= new Map());
  const rgba = (value: string) => {
    if (!cache.has(value)) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = "#0000";
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      cache.set(value, [...context.getImageData(0, 0, 1, 1).data]);
    }
    return cache.get(value);
  };
  const names = new Map<string, string>();
  for (const name of ["surfaceWorkspace", "surfaceSidebar", "surface0"]) names.set(rgba(colors[name]).slice(0, 3).join(), name);
  const allNames = new Map(names);
  for (const [name, value] of Object.entries(colors))
    if (/^surface/.test(name) && typeof value === "string" && !allNames.has(rgba(value).slice(0, 3).join()))
      allNames.set(rgba(value).slice(0, 3).join(), name);
  const nameOf = (value: string, from = names) => {
    const [r, g, b, a] = rgba(value);
    return a > 12 ? from.get([r, g, b].join()) : undefined;
  };
  const found: any[] = [];
  for (const el of document.querySelectorAll("body *")) {
    const isStop = el.tagName === "stop";
    if (!isStop && el instanceof SVGElement) continue;
    const box = (isStop ? el.closest("svg")! : el).getBoundingClientRect();
    if (box.width * box.height < 9 || box.bottom <= 0 || box.right <= 0 || box.top >= innerHeight || box.left >= innerWidth) continue;
    const style = getComputedStyle(el);
    const paints: string[] = [];
    if (isStop) {
      const name = nameOf(style.stopColor, allNames);
      if (name && Number(style.stopOpacity) > 0.05) paints.push(`fade:${name}`);
    } else {
      const fill = nameOf(style.backgroundColor);
      if (fill) paints.push(`fill:${fill}`);
      for (const side of ["Top", "Left"] as const)
        if (parseFloat(style[`border${side}Width`]) > 0) {
          const name = nameOf(style[`border${side}Color`]);
          if (name) { paints.push(`border:${name}`); break; }
        }
      if (/gradient/.test(style.backgroundImage)) paints.push(`css-gradient`);
    }
    if (paints.length === 0) continue;
    let opacity = 1;
    let onPage = false;
    const path: string[] = [];
    for (let it: Element | null = el; it; it = it.parentElement) {
      if (it !== el && it.contains(art)) { onPage = true; break; }
      const s = getComputedStyle(it);
      opacity *= Number(s.opacity);
      if (s.visibility === "hidden" || s.display === "none") { opacity = 0; break; }
      if (it !== el && rgba(s.backgroundColor)[3] > 230) break;
      const id = it.getAttribute("data-testid");
      if (id && path.length < 3) path.push(id.replace(/[0-9a-f]{8}[0-9a-f-]*|\d+|\/tmp\/\S*|:.*$/g, "#"));
    }
    if (!onPage || opacity < 0.05) continue;
    const size = box.width * box.height > innerWidth * innerHeight * 0.5 ? "page" : box.width < 40 && box.height < 40 ? "small" : "box";
    for (const paint of paints)
      found.push({ paint, path: path.join(" < "), size, opacity: Math.round(opacity * 100) / 100,
        box: [box.x, box.y, box.width, box.height].map(Math.round), screen: [innerWidth, innerHeight],
        at: location.pathname.replace(/[0-9a-f]{8}[0-9a-f-]*|[A-Za-z0-9_-]{20,}/g, "#"), html: el.outerHTML.slice(0, 160) });
  }
  return found;
}

export function audit(page: Page, testInfo: TestInfo): () => Promise<void> {
  mkdirSync(OUT, { recursive: true });
  let isOver = false;
  const run = (async () => {
    while (!isOver) {
      await new Promise((resolve) => setTimeout(resolve, 700));
      if (isOver || page.isClosed()) return;
      const found = await page.evaluate(look).catch(() => []);
      const fresh = found.filter((it: any) => {
        const key = createHash("md5").update([it.paint, it.path || it.html.replace(/\d+/g, ""), it.size, it.screen[0] < 700].join("|")).digest("hex").slice(0, 10);
        it.key = key;
        if (existsSync(`${OUT}/${key}.json`)) return false;
        writeFileSync(`${OUT}/${key}.json`, "{}");
        return true;
      });
      if (fresh.length === 0) continue;
      const shot = `${fresh[0].key}.jpg`;
      await page.screenshot({ path: `${OUT}/${shot}`, type: "jpeg", quality: 70, timeout: 8000 }).catch(() => undefined);
      for (const it of fresh)
        writeFileSync(`${OUT}/${it.key}.json`, JSON.stringify({ ...it, shot, test: `${testInfo.titlePath.join(" > ")}` }));
    }
  })();
  return async () => {
    isOver = true;
    await run;
  };
}
