import type { DatabaseSync } from "node:sqlite";

export function loadDatabaseSync(): typeof DatabaseSync {
  // Loaded on use, not imported: Node 22 warns that the module is experimental when it loads.
  const sqlite =
    typeof process.getBuiltinModule === "function"
      ? process.getBuiltinModule("node:sqlite")
      : undefined;
  if (!sqlite) throw new Error(`node:sqlite is unavailable in Node ${process.versions.node}`);
  return sqlite.DatabaseSync;
}

/** The store's hour key, `2026-12-12T18:00Z`, of the UTC hour `ms` falls in. */
export function storeHourLabel(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 13)}:00Z`;
}
