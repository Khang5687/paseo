#!/usr/bin/env node
// Prepares a Paseo home for a daemon from before v0.22.4, which kept chats and workspaces in JSON
// files and refuses the newer paseo.db. Run it with the daemon stopped, before the old build starts:
//   node scripts/fork-storage-back.mjs <paseo home>
// Steps and what they keep: docs/fork-integrator.md, "Going back past the move into paseo.db".
//
// It writes every chat and workspace from paseo.db back to the JSON files, takes those tables out
// and gives the accounts table its old shape. Timelines, queues and logins stay where they are:
// both builds read them there. The next start of a newer build moves the JSON files in again.
// Safe to repeat after a crash or a power cut: the database changes last, in one transaction.
import { execFileSync } from "node:child_process";
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

// Only these versions are known to go back. A newer one needs its own way back written here first.
const KNOWN_VERSIONS = { access: 3, agents: 2, workspaces: 1 };

function fail(message) {
  console.error(`fork-storage-back: ${message}`);
  process.exit(1);
}

function freeName(file) {
  let name = file;
  for (let number = 2; existsSync(name); number += 1) name = `${file}-${number}`;
  return name;
}

function isRunning(pidFile) {
  if (!existsSync(pidFile)) return false;
  try {
    process.kill(JSON.parse(readFileSync(pidFile, "utf8")).pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

const home = process.argv[2] && path.resolve(process.argv[2]);
const file = home && path.join(home, "paseo.db");
if (!home || !existsSync(file)) fail("usage: fork-storage-back.mjs <paseo home with a paseo.db>");
if (isRunning(path.join(home, "paseo.pid"))) fail("the daemon still runs; stop it first");

const db = new DatabaseSync(file);
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'schema_versions'").get()) {
  console.log("Nothing to do: this home was not moved into paseo.db.");
  process.exit(0);
}
const versions = Object.fromEntries(
  db
    .prepare("SELECT module, version FROM schema_versions")
    .all()
    .map((row) => [row.module, row.version]),
);
// Builds from before v0.22.0 have no access store.
const access = versions.access ?? 1;
if (versions.agents === undefined && versions.workspaces === undefined && access === 1) {
  console.log("Nothing to do: this home was not moved into paseo.db.");
  process.exit(0);
}
for (const [module, known] of Object.entries(KNOWN_VERSIONS)) {
  if (versions[module] !== known) {
    fail(
      `store '${module}' has version ${versions[module]}, only ${known} is known. No changes made.`,
    );
  }
}
// Without its marker a store was still being copied, and the JSON files are the complete side.
const isMoved = (metaTable) =>
  db.prepare(`SELECT COUNT(*) AS count FROM ${metaTable}`).get().count > 0;

const backup = freeName(path.join(home, "paseo.db.before-back"));
copyFileSync(file, backup, constants.COPYFILE_FICLONE);

const records = (table) =>
  db
    .prepare(`SELECT record_json FROM ${table} ORDER BY rowid`)
    .all()
    .map((row) => JSON.parse(row.record_json));

function writeAgents() {
  const agents = records("agents");
  const directory = path.join(home, "agents");
  const written = path.join(home, "agents.writing");
  rmSync(written, { recursive: true, force: true });
  mkdirSync(written);
  for (const agent of agents) {
    // The old daemon reads any folder one level down.
    const project = agent.cwd.replace(/[^A-Za-z0-9._-]+/g, "-").slice(-150);
    const folder = path.join(written, `p${project}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, `${agent.id}.json`), JSON.stringify(agent, null, 2));
  }
  if (existsSync(directory)) renameSync(directory, freeName(path.join(home, "agents.before-back")));
  renameSync(written, directory);
  return `${agents.length} chats written back to agents/`;
}

function writeWorkspaces() {
  const workspaces = records("workspaces");
  const target = path.join(home, "projects", "workspaces.v2.json");
  writeFileSync(`${target}.writing`, JSON.stringify(workspaces, null, 2));
  renameSync(`${target}.writing`, target);
  return `${workspaces.length} workspaces written back to projects/workspaces.v2.json`;
}

const done = [
  isMoved("agent_storage_meta") ? writeAgents() : "agents/ kept: its move had not finished",
  isMoved("workspace_registry_meta")
    ? writeWorkspaces()
    : "projects/workspaces.v2.json kept: its move had not finished",
];

// The files must be on the disk before the tables go, or a power cut could lose both.
execFileSync("sync");

db.exec(`
BEGIN IMMEDIATE;
DROP TABLE agent_provider_sessions;
DROP TABLE agents;
DROP TABLE agent_storage_meta;
DROP TABLE workspaces;
DROP TABLE workspace_registry_meta;
DELETE FROM schema_versions WHERE module IN ('agents', 'workspaces');
ALTER TABLE accounts ADD COLUMN kind TEXT NOT NULL DEFAULT 'user'
  CHECK (kind IN ('owner', 'user', 'service'));
UPDATE accounts SET kind = CASE WHEN id = 'owner' THEN 'owner' WHEN service = 1 THEN 'service' ELSE 'user' END;
-- The accounts the new build makes for its plugins. The old build lists them as people with owner
-- rights, and one revoked there keeps its plugin off on the way forward, which makes them again.
DELETE FROM accounts WHERE kind = 'service' AND id LIKE 'plugin:%' AND revoked_at IS NULL
  AND id NOT IN (SELECT created_by_account_id FROM pairing_invitations)
  AND id NOT IN (SELECT target_account_id FROM pairing_invitations WHERE target_account_id IS NOT NULL)
  AND id NOT IN (SELECT account_id FROM device_credentials);
DROP INDEX idx_accounts_external_subject;
ALTER TABLE accounts DROP COLUMN external_subject;
ALTER TABLE accounts DROP COLUMN external_provider;
ALTER TABLE accounts DROP COLUMN metadata_json;
ALTER TABLE accounts DROP COLUMN service;
UPDATE schema_versions SET version = 1, min_reader_version = 1 WHERE module = 'access';
COMMIT;
`);
db.close();
console.log(done.join("\n"));
console.log(`The database as it was: ${backup}`);
