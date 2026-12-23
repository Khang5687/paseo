import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/** Moves every to-do of the stored chat back, as if its last reply was `days` days ago. */
export async function ageStoredTodos(
  paseoHome: string,
  agentId: string,
  days: number,
): Promise<void> {
  const root = path.join(paseoHome, "agents");
  const file = (await readdir(root, { recursive: true })).find(
    (entry) => path.basename(entry) === `${agentId}.json`,
  );
  if (!file) throw new Error(`No stored chat ${agentId} under ${root}`);
  const record: { ownerTodos: { listedAt: string; lastListedAt?: string }[] } = JSON.parse(
    await readFile(path.join(root, file), "utf8"),
  );
  const then = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  record.ownerTodos = record.ownerTodos.map((todo) => ({
    ...todo,
    listedAt: then,
    lastListedAt: then,
  }));
  await writeFile(path.join(root, file), JSON.stringify(record));
}
