// Throwaway: pictures of the queue's pill and its list.
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { composerLocator, expectComposerVisible, submitMessageWithButton } from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace, type MockAgentWorkspace } from "../support/helpers/mock-agent";
import { approveClientPluginsInUi } from "../support/helpers/plugin-execution-approval";
import { withInstalledDirectoryPlugins } from "../support/helpers/plugin-fixture";
import { closeSheet } from "../support/helpers/sheet";

const PHONE = { width: 360, height: 792 };
const SCREENS = {
  phone: PHONE,
  "ipad-tall": { width: 820, height: 1180 },
  "ipad-wide": { width: 1180, height: 820 },
  mac: { width: 1440, height: 900 },
};
const DIR = path.resolve(__dirname, "../../test-results/pictures");
const pill = (page: Page) => page.getByTestId(/^composer-queue-(notes-)?pill$/);
const panel = (page: Page) => page.getByTestId("composer-queue-panel");

test.describe.configure({ mode: "parallel", timeout: 420_000 });

async function shoot(page: Page, name: string, schemes: ("light" | "dark")[] = ["light", "dark"]) {
  await mkdir(DIR, { recursive: true });
  for (const colorScheme of schemes) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(DIR, `${name}-${colorScheme}.png`) });
  }
}

async function textSize(page: Page, ui: number, content: number) {
  await page.evaluate(
    ([uiBaseFontSize, contentFontSize]) => {
      const key = "@paseo:app-settings";
      const kept = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(key, JSON.stringify({ ...kept, uiBaseFontSize, contentFontSize }));
    },
    [ui, content],
  );
}

const QUESTION = [
  "The change is ready to go out on XDA. One thing before I go on.",
  "",
  "❓ **Q12** - **Second post**: do I also change the first post?",
  "",
  "➡️ My pick: I change both posts so they say the same.",
].join("\n");

const note = (n: number) =>
  `<system-agent-home kind="script">\nFrom the post card: The change to his post on XDA ("Throwback32 build ${n}") is out. The link is in the post file.\n</system-agent-home>`;

async function openChat(page: Page, size: { width: number; height: number }) {
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "queue-pill-",
    title: "Throwback32",
    initialPrompt: "Post the change on XDA.",
    featureValues: { mockAssistantResponses: [QUESTION] },
  });
  await agent.client.waitForFinish(agent.agentId, 30_000);
  await page.setViewportSize(size);
  await openAgentRoute(page, agent);
  await expectComposerVisible(page);
  await textSize(page, 15, 16);
  await page.reload();
  await expectComposerVisible(page);
  return agent;
}

const queue = (agent: MockAgentWorkspace, text: string) =>
  agent.client.sendAgentMessage(agent.agentId, text, { activeTurnBehavior: "queue" });

async function run(agent: MockAgentWorkspace) {
  await agent.client.sendAgentMessage(agent.agentId, "Hold a running shell tool call for 400000ms");
  await agent.client.waitForAgentUpsert(agent.agentId, (s) => s.status === "running", 15_000);
}

async function open(page: Page) {
  await pill(page).click();
  await expect(panel(page)).toBeVisible();
  await page.waitForTimeout(700);
}

async function close(page: Page) {
  await page.mouse.click(2, 2);
  await expect(panel(page)).toBeHidden();
}

async function art(page: Page) {
  const data = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1080;
    canvas.height = 1600;
    const c = canvas.getContext("2d")!;
    const sky = c.createLinearGradient(0, 0, 0, 1600);
    sky.addColorStop(0, "#ffd36b");
    sky.addColorStop(0.5, "#ff7eb0");
    sky.addColorStop(1, "#5fd0ff");
    c.fillStyle = sky;
    c.fillRect(0, 0, 1080, 1600);
    c.fillStyle = "rgba(255,255,255,.8)";
    for (let i = 0; i < 12; i += 1) c.fillRect(i * 96, 700 + (i % 3) * 90, 60, 900);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  await page.goto("/settings");
  const sidebar = page.getByTestId("settings-sidebar");
  await expect(sidebar).toBeVisible({ timeout: 60_000 });
  await sidebar.getByRole("button", { name: "Appearance", exact: true }).click();
  const chooser = page.waitForEvent("filechooser", { timeout: 10_000 });
  await page.getByTestId("settings-background-add").click();
  await (await chooser).setFiles({ name: "a.png", mimeType: "image/png", buffer: Buffer.from(data, "base64") });
  await expect(page.getByTestId("settings-background-undo")).toBeVisible({ timeout: 15_000 });
}

const CARD_PLUGIN = `import { useEffect } from "react";
import { Pressable, Text, View } from "react-native";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
const CARD = { borderWidth: 1, borderColor: "#8888", borderRadius: 12, padding: 12, gap: 8, backgroundColor: "#8882" };
const FOOT = { flexDirection: "row", gap: 16 };
function Pill() { return <ComposerPill icon="NAMEICON" label="PILLTEXT" onPress={() => {}} />; }
function Card({ isOpen, open, wantsOpen, fold, close }) {
  useEffect(() => wantsOpen?.(true), [wantsOpen]);
  useEffect(() => {
    const ask = () => { wantsOpen(false); wantsOpen(true); };
    globalThis.addEventListener("lab-ask-NAME", ask);
    return () => globalThis.removeEventListener("lab-ask-NAME", ask);
  }, [wantsOpen]);
  if (!isOpen) return <Pressable accessibilityRole="button" onPress={open} testID="line-NAME"><Text style={{ color: "#888" }}>NAME card, folded</Text></Pressable>;
  return (
    <View style={CARD} testID="card-NAME">
      <Text style={{ color: "#888" }}>NAME: the words he checks before they go out. Two lines of them, so the card has a height.</Text>
      <View style={FOOT}>
        <Pressable accessibilityRole="button" onPress={fold} testID="fold-NAME"><Text style={{ color: "#888" }}>Fold</Text></Pressable>
        <Pressable accessibilityRole="button" onPress={close} testID="done-NAME"><Text style={{ color: "#888" }}>Done</Text></Pressable>
      </View>
    </View>
  );
}
export default function contribute(client) {
  const pill = client.addComposerPillItem({ id: "pill", title: "NAME", asksUser: ASKS, Component: Pill });
  const card = CARDS ? client.addComposerCard({ id: "card", Component: Card }) : null;
  return () => { pill(); card?.(); };
}
`;
const plugin = (name: string, icon: string, text: string, asks: boolean, cards: boolean) => ({
  id: `lab-${name}`,
  source: CARD_PLUGIN.replaceAll("NAMEICON", icon)
    .replaceAll("NAME", name)
    .replaceAll("PILLTEXT", text)
    .replaceAll("ASKS", String(asks))
    .replaceAll("CARDS", String(cards)),
});

async function hisCase(page: Page, size: { width: number; height: number }) {
  const agent = await openChat(page, size);
  await submitMessageWithButton(page, "/btw what is left?");
  await expect(page.getByTestId("btw-panel")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("btw-answering")).toHaveCount(0, { timeout: 60_000 });
  if (size.width < 700) await closeSheet(page, "By the way");
  else await page.getByTestId("btw-hide").click();
  await run(agent);
  await queue(agent, note(1));
  await queue(agent, note(2));
  await queue(agent, "Also tell them the battery fix is in this build.");
  await expect(pill(page).first()).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(1500);
  return agent;
}
async function order(page: Page, name: string) {
  const texts = await page.getByTestId("composer-track-scroll").evaluate((row) =>
    [...row.querySelectorAll('[role="button"]')].map((el) => el.textContent),
  );
  console.log("ROW", name, JSON.stringify(texts));
}
const rowTo = (page: Page, left: number) =>
  page.getByTestId("composer-track-scroll").evaluate((row, to) => (row.scrollLeft = to), left);

for (const [screen, size] of Object.entries(SCREENS)) test.describe(`row ${screen}`, () => {
  if (screen !== "mac") test.use({ isMobile: true, hasTouch: true });
  test(`the row on ${screen}`, async ({ page }) => {
    const agent = await hisCase(page, size);
    try {
      await withInstalledDirectoryPlugins(
        [plugin("ready", "Megaphone", "1 post waits", true, false), plugin("sends", "Send", "Posting 3", false, false), plugin("usage", "Gauge", "42% used", false, false)],
        async () => {
          await page.reload();
          await approveClientPluginsInUi(page, ["lab-ready", "lab-sends", "lab-usage"]);
          await expect(page.getByText("Posting 3")).toBeVisible({ timeout: 30_000 });
          await page.waitForTimeout(1500);
          await order(page, screen);
          await shoot(page, `30-${screen}-row`);
          await rowTo(page, 9999);
          await shoot(page, `31-${screen}-row-end`);
          if (screen === "phone") {
            await textSize(page, 18, 18);
            await page.reload();
            await expect(page.getByText("Posting 3")).toBeVisible({ timeout: 30_000 });
            await page.waitForTimeout(1500);
            await shoot(page, "32-phone-text18-row");
            await rowTo(page, 9999);
            await shoot(page, "33-phone-text18-row-end");
            await textSize(page, 15, 16);
          }
          if (screen === "phone" || screen === "mac") {
            await art(page);
            await openAgentRoute(page, agent);
            await expect(page.getByText("Posting 3")).toBeVisible({ timeout: 30_000 });
            await page.waitForTimeout(1500);
            await shoot(page, `34-${screen}-row-picture`);
          }
        },
      );
    } finally {
      await agent.cleanup();
    }
  });
});

test("one card is open at a time", async ({ page }) => {
  const agent = await openChat(page, PHONE);
  try {
    await withInstalledDirectoryPlugins(
      [plugin("send", "Send", "Send waits", true, true), plugin("post", "Megaphone", "Post waits", true, true)],
      async () => {
        await page.reload();
        await approveClientPluginsInUi(page, ["lab-send", "lab-post"]);
        await expect(page.getByTestId(/^card-/)).toHaveCount(1, { timeout: 30_000 });
        await page.waitForTimeout(1000);
        await shoot(page, "40-one-card");
        const first = (await page.getByTestId(/^card-/).getAttribute("data-testid"))!.slice(5);
        const other = first === "send" ? "post" : "send";
        await page.getByTestId(`fold-${first}`).click();
        await expect(page.getByTestId(/^card-/)).toHaveCount(0);
        await shoot(page, "41-both-folded", ["dark"]);
        await page.getByTestId(`line-${first}`).click();
        await expect(page.getByTestId(`card-${first}`)).toBeVisible();
        await page.getByTestId(`line-${other}`).click();
        await expect(page.getByTestId(`card-${other}`)).toBeVisible();
        await expect(page.getByTestId(/^card-/)).toHaveCount(1);
        await page.getByTestId(`fold-${other}`).click();
        await composerLocator(page).click();
        await page.evaluate((name) => window.dispatchEvent(new Event(`lab-ask-${name}`)), other);
        await page.waitForTimeout(500);
        await expect(page.getByTestId(/^card-/)).toHaveCount(0);
        await shoot(page, "43-typing-no-card", ["dark"]);
        await composerLocator(page).blur();
        await expect(page.getByTestId(`card-${other}`)).toBeVisible();
        await composerLocator(page).click();
        await page.waitForTimeout(500);
        await expect(page.getByTestId(`card-${other}`)).toBeVisible();
        await page.getByTestId(`done-${other}`).click();
        await shoot(page, "42-after-done", ["dark"]);
      },
    );
  } finally {
    await agent.cleanup();
  }
});
