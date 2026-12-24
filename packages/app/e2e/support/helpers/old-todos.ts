import path from "node:path";
import { DatabaseSync } from "node:sqlite";

interface StoredTodos {
  ownerTodos: { listedAt: string; lastListedAt?: string }[];
}

/**
 * Moves every to-do of the stored chat back, as if its last reply was `days` days ago.
 * Call it while the daemon is stopped: a running one writes its own copy over this.
 */
export function ageStoredTodos(paseoHome: string, agentId: string, days: number): void {
  const database = new DatabaseSync(path.join(paseoHome, "paseo.db"));
  try {
    const row = database.prepare("SELECT record_json FROM agents WHERE id = ?").get(agentId);
    if (typeof row?.record_json !== "string") {
      throw new Error(`No stored chat ${agentId} in ${paseoHome}`);
    }
    const record: StoredTodos = JSON.parse(row.record_json);
    const then = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    record.ownerTodos = record.ownerTodos.map((todo) => ({
      ...todo,
      listedAt: then,
      lastListedAt: then,
    }));
    database
      .prepare("UPDATE agents SET record_json = ? WHERE id = ?")
      .run(JSON.stringify(record), agentId);
  } finally {
    database.close();
  }
}
