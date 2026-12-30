#!/usr/bin/env node
// Writes a made-up usage store for the Agent usage page (docs/usage-page.md): the same tables
// agent-home's `usage store` fills, with deterministic numbers. For development, screenshots and
// load checks; never point it at the real store.
//
//   node scripts/usage-store-fixture.mjs <out.db> [--days 120] [--keys-per-hour 12] [--now <iso>]
//
// Then start a dev daemon with PASEO_USAGE_DB=<out.db>.

import { existsSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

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
CREATE TABLE waits (
  project TEXT NOT NULL, question TEXT NOT NULL, agent TEXT NOT NULL,
  asked TEXT NOT NULL, answered TEXT NOT NULL,
  PRIMARY KEY (project, question));
CREATE TABLE sources (
  source TEXT NOT NULL, host TEXT NOT NULL, newest TEXT NOT NULL, collected TEXT NOT NULL,
  rows INTEGER NOT NULL, PRIMARY KEY (source, host));
CREATE TABLE taps (
  hour TEXT NOT NULL, event TEXT NOT NULL, platform TEXT NOT NULL, form TEXT NOT NULL,
  count INTEGER NOT NULL, PRIMARY KEY (hour, event, platform, form));
`;

// The owner's taps: names from the protocol's list, weighted like a day of real use.
const TAP_EVENTS = [
  ["screen_chat", 8],
  ["chat_opened", 6],
  ["send", 7],
  ["screen_needs_you", 2],
  ["needs_you_answer", 1.5],
  ["screen_settings", 0.6],
  ["screen_agent_usage", 0.4],
  ["screen_new_chat", 1],
  ["new_chat", 0.8],
  ["voice_mode_start", 0.5],
  ["attach", 0.7],
];

const TAP_DEVICES = [
  [["android", "phone"], 6],
  [["desktop", "wide"], 3],
  [["ios", "tablet"], 1],
];

const PROJECTS = [
  ["paseo", 10],
  ["bible-scroll-app", 7],
  ["agent-home", 5],
  ["homelab-config", 4],
  ["fitup", 2],
  ["fretz", 1.5],
];

// Run outcomes as stats records them, weighted near the Omen's real share of fails.
const OUTCOMES = [
  ["fail", 0.015],
  ["cancelled", 0.005],
  ["ok", 0.98],
];

const AGENTS = [
  ["manager", 6],
  ["helper:usage-page", 3],
  ["helper:fork-build", 2],
  ["helper:research", 1.5],
  ["job:watchdog", 0.6],
  ["job:chat-retire", 0.4],
];
// tool, model, account, host, weight
const SEATS = [
  ["omp", "claude-opus-5-5", "Claude 1", "omen", 8],
  ["omp", "claude-sonnet-5-5", "Claude 2", "omen", 5],
  ["claude-code", "claude-opus-5-5", "Claude 1", "macbook", 3],
  ["codex", "gpt-5.6-terra", "ChatGPT", "omen", 1],
  ["openclaw", "gpt-5.6-luna", "ChatGPT", "omen", 0.3],
];
const JOBS = ["implement", "explore", "research", "review", "build", "other"];

function parseArgs(argv) {
  const out = argv[2];
  if (!out || out.startsWith("--")) {
    console.error(
      "usage: usage-store-fixture.mjs <out.db> [--days N] [--keys-per-hour N] [--now ISO]",
    );
    process.exit(2);
  }
  const flag = (name, fallback) => {
    const at = argv.indexOf(name);
    return at === -1 ? fallback : argv[at + 1];
  };
  return {
    out,
    days: Number(flag("--days", "120")),
    keysPerHour: Number(flag("--keys-per-hour", "12")),
    now: new Date(flag("--now", new Date().toISOString())),
  };
}

// A small fixed generator, so the same arguments write the same file.
function generator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function pick(random, weighted) {
  const total = weighted.reduce((sum, entry) => sum + entry[entry.length - 1], 0);
  let at = random() * total;
  for (const entry of weighted) {
    at -= entry[entry.length - 1];
    if (at <= 0) return entry;
  }
  return weighted[weighted.length - 1];
}

function hourKey(ms) {
  return `${new Date(ms).toISOString().slice(0, 13)}:00Z`;
}

function main() {
  const args = parseArgs(process.argv);
  if (existsSync(args.out)) rmSync(args.out);
  const db = new DatabaseSync(args.out);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(SCHEMA);
  db.exec("PRAGMA user_version = 1");
  const random = generator(42);
  // Its own sequence, so the other tables keep the numbers they had before taps.
  const tapRandom = generator(7);
  const nowMs = args.now.getTime();
  const lastHourMs = Math.floor(nowMs / 3_600_000) * 3_600_000;
  const firstHourMs = lastHourMs - args.days * 24 * 3_600_000;

  const insertSpend = db.prepare(`INSERT INTO spend VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT DO UPDATE SET requests = requests + excluded.requests,
      input = input + excluded.input, output = output + excluded.output,
      cost_usd = cost_usd + excluded.cost_usd`);
  const insertRun = db.prepare(`INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const insertWait = db.prepare(`INSERT INTO waits VALUES (?,?,?,?,?)`);
  const insertLimit = db.prepare(`INSERT INTO limits VALUES (?,?,?,?,?,?,?)`);
  const insertSource = db.prepare(`INSERT INTO sources VALUES (?,?,?,?,?)`);
  const insertTap = db.prepare(`INSERT INTO taps VALUES (?,?,?,?,?)
    ON CONFLICT DO UPDATE SET count = count + excluded.count`);

  db.exec("BEGIN");
  let spendRows = 0;
  let tapRows = 0;
  let runId = 0;
  for (let hourMs = firstHourMs; hourMs <= lastHourMs; hourMs += 3_600_000) {
    const localHour = new Date(hourMs).getHours();
    const busy = localHour >= 8 && localHour <= 23 ? 1 : 0.25;
    for (let k = 0; k < args.keysPerHour; k += 1) {
      if (random() > busy) continue;
      const [project] = pick(random, PROJECTS);
      const [agent] = pick(random, AGENTS);
      const [tool, model, account, host] = pick(random, SEATS);
      const requests = 1 + Math.floor(random() * 40);
      const input = requests * Math.floor(2_000 + random() * 8_000);
      const output = requests * Math.floor(200 + random() * 1_500);
      const cacheRead = input * 6;
      const cacheWrite = Math.floor(input / 4);
      const cost = Math.round((input * 5 + output * 25 + cacheRead * 0.5) / 1e4) / 100;
      insertSpend.run(
        hourKey(hourMs),
        host,
        tool,
        project,
        agent,
        model,
        account,
        requests,
        input,
        output,
        cacheRead,
        cacheWrite,
        cost,
      );
      spendRows += 1;
    }
    // Taps: a handful an hour while awake, the last 30 days only.
    if (hourMs > lastHourMs - 30 * 24 * 3_600_000) {
      const tapsThisHour = Math.floor(tapRandom() * 8 * busy * busy);
      for (let n = 0; n < tapsThisHour; n += 1) {
        const [event] = pick(tapRandom, TAP_EVENTS);
        const [[platform, form]] = pick(tapRandom, TAP_DEVICES);
        insertTap.run(hourKey(hourMs), event, platform, form, 1);
        tapRows += 1;
      }
    }
    // Runs: about 50 a day, a few failed or cancelled.
    const runsThisHour = Math.floor(random() * 4 * busy);
    for (let r = 0; r < runsThisHour; r += 1) {
      const startedMs = hourMs + Math.floor(random() * 3_600_000);
      if (startedMs > nowMs) continue;
      const durationS = Math.round(30 + random() * random() * 2_400);
      const [outcome] = pick(random, OUTCOMES);
      const [agent] = pick(random, AGENTS);
      const [, model] = pick(random, SEATS);
      runId += 1;
      insertRun.run(
        `run-${runId}`,
        "omen",
        new Date(startedMs).toISOString(),
        new Date(startedMs + durationS * 1000).toISOString(),
        agent,
        model,
        random() < 0.5 ? "high" : "medium",
        JOBS[Math.floor(random() * JOBS.length)],
        outcome,
        durationS,
      );
    }
  }

  // Questions: one every few hours; most answered within hours, a few still open.
  let question = 100;
  for (
    let askedMs = firstHourMs;
    askedMs < nowMs;
    askedMs += Math.floor(2 + random() * 8) * 3_600_000
  ) {
    question += 1;
    const [project] = pick(random, PROJECTS);
    const [agent] = pick(random, AGENTS);
    const waitMs = Math.floor(random() * random() * 20 * 3_600_000);
    const answeredMs = askedMs + waitMs;
    const answered =
      answeredMs > nowMs || random() < 0.03 ? "" : new Date(answeredMs).toISOString();
    insertWait.run(project, `Q${question}`, agent, new Date(askedMs).toISOString(), answered);
  }

  // Plan limits: one snapshot an hour for the last 15 days. The week limit rises with what the
  // account spent, about a point per `pointUsd`, and starts again every 7 days.
  const limitSeats = [
    ["claude", "Claude 1", "Max 20x", 18, 14],
    ["claude", "Claude 2", "Max 5x", 41, 9],
    ["codex", "ChatGPT", "plus", 0, 3],
  ].map(([provider, account, plan, fiveHour, pointUsd], index) => ({
    provider,
    account,
    plan,
    fiveHour,
    pointUsd,
    used: 0,
    resetsMs: lastHourMs - (12 - index) * 24 * 3_600_000,
  }));
  const spentInHour = db.prepare(
    "SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM spend WHERE account = ? AND hour = ?",
  );
  const limitHours = Math.min(args.days, 15) * 24;
  for (let back = limitHours; back >= 0; back -= 1) {
    const hourMs = lastHourMs - back * 3_600_000;
    for (const seat of limitSeats) {
      const { provider, account, plan, fiveHour } = seat;
      const at = new Date(hourMs).toISOString();
      const drift = back === 0 ? 0 : Math.floor(random() * 10);
      if (hourMs >= seat.resetsMs) {
        seat.used = 0;
        seat.resetsMs += 7 * 24 * 3_600_000;
      } else {
        const { usd } = spentInHour.get(account, hourKey(hourMs - 3_600_000));
        seat.used = Math.min(100, seat.used + (usd / seat.pointUsd) * (0.8 + random() * 0.4));
      }
      insertLimit.run(
        at,
        provider,
        account,
        "5h",
        Math.max(0, fiveHour - drift),
        new Date(hourMs + 3 * 3_600_000).toISOString(),
        plan,
      );
      insertLimit.run(
        at,
        provider,
        account,
        "week",
        Math.floor(seat.used),
        new Date(seat.resetsMs).toISOString(),
        plan,
      );
    }
  }

  const collected = new Date(nowMs).toISOString();
  const newest = hourKey(lastHourMs);
  insertSource.run("omp", "omen", newest, collected, spendRows);
  insertSource.run("claude-code", "macbook", newest, collected, 0);
  insertSource.run("codex", "omen", newest, collected, 0);
  insertSource.run("limits", "omen", newest, collected, limitSeats.length * 2 * (limitHours + 1));
  insertSource.run("runs", "omen", newest, collected, runId);
  insertSource.run("waits", "omen", newest, collected, question - 100);
  db.exec("COMMIT");
  db.close();
  console.log(
    `${args.out}: ${spendRows} spend rows over ${args.days} days, ${runId} runs, ${question - 100} questions, ${tapRows} taps`,
  );
}

main();
