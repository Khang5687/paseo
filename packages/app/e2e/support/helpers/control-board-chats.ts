import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Page } from "../fixtures";
import { createSmallAssistantPng } from "./assistant-images";
import { openAgentRoute, seedMockAgentWorkspace, type MockAgentWorkspace } from "./mock-agent";

// The chats the control board's specs start from.

interface AskedCard {
  label: string;
  title: string;
  body?: string;
  pick: string;
}

export function questionsReply(cards: AskedCard[]): string {
  return [
    "Before I go on.",
    "",
    ...cards.flatMap((card, index) => [
      ...(index > 0 ? ["---", ""] : []),
      `❓ **${card.label}** - **${card.title}**: ${card.body ?? "which one?"}`,
      "",
      `➡️ ${card.pick}`,
      "",
    ]),
  ].join("\n");
}

export interface Seeded {
  alpha: MockAgentWorkspace;
  beta: MockAgentWorkspace;
}

export async function seedTwoWaitingChats(prefix: string): Promise<Seeded> {
  const alpha = await seedMockAgentWorkspace({
    repoPrefix: `${prefix}alpha-`,
    title: "Alpha chat",
    initialPrompt: "Plan alpha.",
    featureValues: {
      mockAssistantResponses: [
        questionsReply([
          { label: "Q400", title: "Alpha colors", pick: "blue" },
          { label: "Q401", title: "Alpha fonts", pick: "serif" },
        ]),
        "Thanks.",
      ],
    },
  });
  const beta = await seedMockAgentWorkspace({
    repoPrefix: `${prefix}beta-`,
    title: "Beta chat",
    initialPrompt: "Plan beta.",
    featureValues: {
      mockAssistantResponses: [
        questionsReply([{ label: "Q500", title: "Beta layout", pick: "grid" }]),
        "Thanks.",
      ],
    },
  });
  await alpha.client.waitForFinish(alpha.agentId, 30_000);
  await beta.client.waitForFinish(beta.agentId, 30_000);
  return { alpha, beta };
}

export async function expectOwnAnswersOnly(page: Page, { alpha, beta }: Seeded) {
  await openAgentRoute(page, alpha);
  const alphaSent = page.getByTestId("user-message").filter({ hasText: "Q400" });
  await expect(alphaSent).toContainText('Q400 (Alpha colors) go with the agent\'s pick "blue"', {
    timeout: 30_000,
  });
  await expect(alphaSent).not.toContainText("Q401");
  await expect(alphaSent).not.toContainText("Q500");

  await openAgentRoute(page, beta);
  const betaSent = page.getByTestId("user-message").filter({ hasText: "Q500" });
  await expect(betaSent).toContainText("Q500 (Beta layout) cards in a list", { timeout: 30_000 });
  await expect(betaSent).not.toContainText("Q400");
}

/** A chat whose `Left to do` names one command for the owner (docs/owner-todos.md). */
export const TODO_REPLY = [
  "The demo page is ready.",
  "",
  "C1: prints a hello line",
  "```bash",
  "echo hello-from-board",
  "```",
  "",
  "Done: no, because one step is yours.",
  "",
  "Left to do:",
  "- **You:** run C1 (prints a hello line);",
  "- **You:** install the phone app by hand once;",
  "- **Me:** start the build.",
].join("\n");

/** Three commands that are the steps of one job. */
export const STEPS_REPLY = [
  "The site is built. The rest needs your account.",
  "",
  "C4: make the Cloudflare token the site needs and save it for the agents",
  "```bash",
  "echo token-saved",
  "```",
  "",
  "C5: let agents publish theLink's site from this machine",
  "```bash",
  "sudo systemctl restart agent-broker",
  "```",
  "",
  "C6: check that the site answers, it only reads",
  "```bash",
  "curl -sI https://thelink.example",
  "```",
  "",
  "Left to do:",
  "- **You:** make the token, then run C4, C5, C6",
  "- **Me:** publish the site.",
].join("\n");

/** A chat that waits on nothing. */
export function seedIdleChat(prefix: string): Promise<MockAgentWorkspace> {
  return seedMockAgentWorkspace({
    repoPrefix: `${prefix}idle-`,
    title: "Idle chat",
    initialPrompt: "Hello.",
    featureValues: { mockAssistantResponses: ["Hi."] },
  });
}

/** A waiting chat with ❓ questions, settled before the next one so the queue order is fixed. */
export async function seedAsking(
  prefix: string,
  title: string,
  cards: AskedCard[],
): Promise<MockAgentWorkspace> {
  const chat = await seedMockAgentWorkspace({
    repoPrefix: prefix,
    title,
    initialPrompt: `Plan ${title}.`,
    featureValues: { mockAssistantResponses: [questionsReply(cards), "Thanks."] },
  });
  await chat.client.waitForFinish(chat.agentId, 30_000);
  return chat;
}

export async function seedFinished(prefix: string, title: string, reply: string) {
  const chat = await seedMockAgentWorkspace({
    repoPrefix: prefix,
    title,
    initialPrompt: `Finish ${title}.`,
    featureValues: { mockAssistantResponses: [reply, "Noted."] },
  });
  await chat.client.waitForFinish(chat.agentId, 30_000);
  return chat;
}

/** A chat that waits on a permission box. */
export async function seedPermission(
  prefix: string,
  prompt = "Emit a synthetic permission with long options.",
): Promise<MockAgentWorkspace> {
  const chat = await seedMockAgentWorkspace({
    repoPrefix: prefix,
    title: "Permission chat",
    initialPrompt: prompt,
  });
  await chat.client.waitForFinish(chat.agentId, 30_000);
  return chat;
}

export function seedFailed(prefix: string): Promise<MockAgentWorkspace> {
  return seedMockAgentWorkspace({
    repoPrefix: prefix,
    title: "Broken chat",
    initialPrompt: "Emit a synthetic turn failure.",
  });
}

export const PICTURE_ALT = "Login page picture";

export interface ChatRound {
  idle: MockAgentWorkspace;
  /** Two questions, a picture, a file link and a code change. */
  login: MockAgentWorkspace;
  /** One question. */
  invoices: MockAgentWorkspace;
}

export async function seedChatRound(prefix: string): Promise<ChatRound> {
  const idle = await seedIdleChat(prefix);
  await idle.client.waitForFinish(idle.agentId, 30_000);
  const login = await seedMockAgentWorkspace({
    repoPrefix: `${prefix}login-`,
    // On its base branch a checkout counts its changes against the remote; ignore that remote's files.
    repo: { withRemote: true, files: [{ path: ".gitignore", content: "/remote.git/\n" }] },
    title: "Login page",
    initialPrompt: "Build the login page.",
    featureValues: {
      mockAssistantResponses: [
        [
          "The login page is built. The form checks the email while you type.",
          "",
          `![${PICTURE_ALT}](login.png)`,
          "",
          "What each field does is in [notes.md](notes.md).",
          "",
          questionsReply([
            { label: "Q901", title: "Button color", pick: "blue" },
            { label: "Q902", title: "Password rule", pick: "8 letters" },
          ]),
        ].join("\n"),
        "Thanks.",
      ],
    },
  });
  await createSmallAssistantPng(
    { repoPath: login.cwd },
    { alt: PICTURE_ALT, fileName: "login.png", width: 320, height: 200 },
  );
  await writeFile(path.join(login.cwd, "notes.md"), "The email field takes one address.\n");
  await login.client.waitForFinish(login.agentId, 30_000);
  await login.client.checkoutRefresh(login.cwd);
  const invoices = await seedAsking(`${prefix}invoices-`, "Invoices", [
    { label: "Q911", title: "Due date", pick: "30 days" },
  ]);
  return { idle, login, invoices };
}

export async function cleanChatRound({ idle, login, invoices }: ChatRound): Promise<void> {
  await invoices.cleanup();
  await login.cleanup();
  await idle.cleanup();
}
