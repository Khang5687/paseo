import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const HOUR_MS = 3_600_000;

/** The tables of agent-home's usage store that the "What 1% of the limit buys" card reads. */
const SCHEMA = `
CREATE TABLE spend (
  hour TEXT NOT NULL, host TEXT NOT NULL, tool TEXT NOT NULL, project TEXT NOT NULL,
  agent TEXT NOT NULL, model TEXT NOT NULL, account TEXT NOT NULL,
  requests INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL,
  cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, cost_usd REAL NOT NULL,
  PRIMARY KEY (hour, host, tool, project, agent, model, account));
CREATE TABLE limits (
  at TEXT NOT NULL, provider TEXT NOT NULL, account TEXT NOT NULL, window TEXT NOT NULL,
  used_pct REAL NOT NULL, resets_at TEXT NOT NULL, plan TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (at, provider, account, window));
CREATE TABLE runs (
  id TEXT PRIMARY KEY, host TEXT NOT NULL, started TEXT NOT NULL, ended TEXT NOT NULL,
  agent TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL, job TEXT NOT NULL,
  outcome TEXT NOT NULL, duration_s REAL NOT NULL);
`;

const PLANS = {
  claude: { provider: "omp-claude", model: "anthropic/claude-opus-5-6" },
  chatgpt: { provider: "omp-chatgpt", model: "openai-codex/gpt-6.3-astra" },
} as const;

/** A week limit's rise, read `hoursAgo` whole hours before now. */
export interface SeededLimitStep {
  hoursAgo: number;
  points: number;
  /** Absent when the store missed the requests that raised the limit. */
  costUsd?: number;
  /** Agent runs that filled the hour before the reading. */
  agents?: number;
}

export interface SeededLogin {
  account: string;
  plan: string;
  firstHoursAgo: number;
  steps: readonly SeededLimitStep[];
  /** The store does not say that this login paid, like one from before logins were recorded. */
  unnamedSpend?: boolean;
}

export type SeededLimits = Partial<Record<keyof typeof PLANS, readonly SeededLogin[]>>;

/**
 * Writes a usage store whose logins' week limits rose by these steps, oldest first. Each step's dollars fall
 * in the hour before its reading. A first reading stands `firstHoursAgo` hours back.
 */
export function writeUsageStore(file: string, limits: SeededLimits): void {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${file}${suffix}`, { force: true });
  const thisHourMs = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
  const iso = (hoursAgo: number) => new Date(thisHourMs - hoursAgo * HOUR_MS).toISOString();
  const db = new DatabaseSync(file);
  try {
    db.exec(SCHEMA);
    db.exec("BEGIN");
    const insertLimit = db.prepare("INSERT INTO limits VALUES (?,?,?,'week',?,?,?)");
    const insertSpend = db.prepare(
      "INSERT INTO spend VALUES (?,'host','omp','made-up','manager',?,?,1,1000,100,0,0,?)",
    );
    const insertRun = db.prepare(
      "INSERT INTO runs VALUES (?,'host',?,?,'omp',?,'high','implement','ok',3600)",
    );
    const resetsAt = iso(-48);
    const seedLogin = (plan: keyof typeof PLANS, login: SeededLogin) => {
      const { provider, model } = PLANS[plan];
      const { account } = login;
      let used = 1;
      const read = (hoursAgo: number) =>
        insertLimit.run(iso(hoursAgo), provider, account, used, resetsAt, login.plan);
      read(login.firstHoursAgo);
      for (const step of login.steps) {
        used += step.points;
        read(step.hoursAgo);
        if (step.costUsd !== undefined) {
          const payer = login.unnamedSpend ? "" : account;
          insertSpend.run(iso(step.hoursAgo + 1), model, payer, step.costUsd);
        }
        for (let run = 0; run < (step.agents ?? 0); run += 1) {
          const id = `${account}-${step.hoursAgo}-${run}`;
          insertRun.run(id, iso(step.hoursAgo + 1), iso(step.hoursAgo), model);
        }
      }
    };
    for (const plan of ["claude", "chatgpt"] as const) {
      for (const login of limits[plan] ?? []) seedLogin(plan, login);
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}
