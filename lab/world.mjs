// Lab only. The chats of the pictures and films, in projects as the owner has them.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const OPEN = "The release is out.\n\nLeft to do:\n- **Me:** open the upstream PR.";
export const VIETNAMESE = "Bản dịch tiếng Việt và phần ghi chú học Kinh Thánh cho người mới bắt đầu";
export const LONG = "Every camera in the shop, which app shows it on the phone and who keeps the password";
/** project folder, title, what is special about it. Oldest first. */
const CHATS = [
  ["rmit-2026c", "School manager", { labels: { role: "main" }, reply: OPEN }],
  ["fretz-hq", LONG, { labels: { role: "main" } }],
  ["homelab-config", "Omen restart on Sunday", {}],
  ["homelab-config", "File bank", { labels: { role: "main" } }],
  ["bible-scroll-app", "Old feed ideas", { archived: true }],
  ["bible-scroll-app", "Reader takes over the feed", { labels: { role: "incoming" } }],
  ["bible-scroll-app", VIETNAMESE, { labels: { role: "main" } }],
  ["paseo", "Voice and earbuds", { labels: { role: "main" }, paused: true }],
  ["paseo", "Fork build and install", {}],
  ["paseo", "Manager", { labels: { role: "main" } }],
  ["paseo", "Release manager", { labels: { role: "main" }, reply: OPEN }],
];

export async function seedWorld(client, root) {
  const chats = {};
  const projects = new Set();
  const start = async (title, workspaceId, cwd, labels, reply) => {
    const { id } = await client.createAgent({
      provider: "mock", model: "e2e-fast-stream", modeId: "load-test", cwd, workspaceId, title, labels,
      initialPrompt: "Start.",
      ...(reply ? { featureValues: { mockAssistantResponses: [reply] } } : {}),
    });
    await client.waitForFinish(id, 60_000);
    chats[title] = { id, workspaceId };
    return id;
  };
  for (const [project, title, { labels, reply, paused, archived }] of CHATS) {
    const cwd = `${root}/${project}`;
    if (!projects.has(cwd)) {
      mkdirSync(cwd, { recursive: true });
      writeFileSync(`${cwd}/README.md`, `# ${project}\n`);
      const git = (...rest) =>
        execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t.t", ...rest]);
      git("init", "-q", "-b", "main");
      git("add", ".");
      git("commit", "-qm", "init");
      projects.add(cwd);
    }
    const made = await client.createWorkspace({ source: { kind: "directory", path: cwd }, title });
    if (!made.workspace) throw new Error(JSON.stringify(made).slice(0, 500));
    projects.add(made.workspace.projectId);
    const id = await start(title, made.workspace.id, cwd, labels, reply);
    if (paused) await client.setAgentPaused(id, true);
    if (archived) await client.archiveAgent(id);
    if (title === "Manager")
      await start("Windows build", made.workspace.id, cwd, { "paseo.parent-agent-id": id });
  }
  const id = (title) => chats[title].id;
  const items = [
    { kind: "question", text: "paseo Q640: which icon does the release card get?" },
    { kind: "timer", text: "Look at the store review every morning" },
    { kind: "left", text: "Me: open the upstream PR for the sidebar order once its maintainer answers" },
  ];
  return {
    chats,
    id,
    check: (...suggest) => ({
      open: true,
      items,
      suggest: suggest.map(([title, why]) => ({ id: id(title), title, why })),
    }),
    cleanup: async () => {
      for (const project of projects) if (!project.startsWith("/")) await client.removeProject(project).catch(() => {});
    },
  };
}
