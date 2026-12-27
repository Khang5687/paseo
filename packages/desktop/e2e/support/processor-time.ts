import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import type { CDPSession, ElectronApplication } from "@playwright/test";

/** What one kind of process used over a window. */
export interface ProcessUse {
  /** Processor seconds per minute; 60 is one core kept fully busy. */
  cpuSecondsPerMinute: number;
  /** Times a second the process woke an idle core. Electron processes only. */
  wakeupsPerSecond: number | null;
  memoryMb: number;
  processes: number;
}

/** What the page's main thread did over a window. */
export interface PageUse {
  taskMsPerSecond: number;
  scriptMsPerSecond: number;
  layoutMsPerSecond: number;
  styleMsPerSecond: number;
  layoutsPerSecond: number;
  stylesPerSecond: number;
  domNodes: number;
  heapMb: number;
}

export interface WindowUse {
  processes: Record<string, ProcessUse>;
  page: PageUse;
}

interface ProcessReading {
  kind: string;
  cpuSeconds: number;
  memoryMb: number;
  wakeupsPerSecond: number | null;
}

const LINUX_TICKS_PER_SECOND = 100;

/** `ps` prints `[[dd-]hh:]mm:ss[.cc]`. */
function parsePsTime(text: string): number {
  const [clock, days] = text.split("-").toReversed();
  const seconds = clock.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  return seconds + Number(days ?? 0) * 86_400;
}

/** Linux `ps` rounds to whole seconds; `/proc` counts in hundredths. */
function readLinuxCpuSeconds(pid: number): number | null {
  const file = `/proc/${pid}/stat`;
  if (!existsSync(file)) return null;
  const stat = readFileSync(file, "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return (Number(fields[11]) + Number(fields[12])) / LINUX_TICKS_PER_SECOND;
}

function classify(command: string): string {
  if (command.includes("plugin-process")) return "plugins";
  if (command.includes("terminal-worker")) return "terminals";
  return "daemon";
}

/** The daemon and everything it started, plus the Mac's own window compositor. */
function readHostProcesses(electronPid: number): Map<number, ProcessReading> {
  const rows = execFileSync("ps", ["-Ao", "pid=,ppid=,time=,rss=,args="], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  })
    .split("\n")
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(.*)$/.exec(line);
      if (!match) return [];
      return [
        {
          pid: Number(match[1]),
          parent: Number(match[2]),
          time: match[3],
          memoryMb: Number(match[4]) / 1024,
          command: match[5],
        },
      ];
    });
  const ours = new Set([process.pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const row of rows) {
      if (row.pid === electronPid || ours.has(row.pid) || !ours.has(row.parent)) continue;
      ours.add(row.pid);
      grew = true;
    }
  }
  const readings = new Map<number, ProcessReading>();
  for (const row of rows) {
    const windowServer = row.command.includes("WindowServer") && process.platform === "darwin";
    const fromDaemon =
      ours.has(row.pid) && row.pid !== process.pid && !/^(\S*\/)?ps /.test(row.command);
    if (!windowServer && !fromDaemon) continue;
    const cpuSeconds =
      process.platform === "linux" ? readLinuxCpuSeconds(row.pid) : parsePsTime(row.time);
    if (cpuSeconds === null) continue;
    readings.set(row.pid, {
      kind: windowServer ? "WindowServer" : classify(row.command),
      cpuSeconds,
      memoryMb: row.memoryMb,
      wakeupsPerSecond: null,
    });
  }
  return readings;
}

async function readElectronProcesses(
  electron: ElectronApplication,
): Promise<Map<number, ProcessReading>> {
  const metrics = await electron.evaluate(({ app }) =>
    app.getAppMetrics().map((metric) => ({
      pid: metric.pid,
      type: metric.type,
      name: metric.name ?? metric.serviceName ?? "",
      cpuSeconds: metric.cpu.cumulativeCPUUsage ?? 0,
      wakeupsPerSecond: metric.cpu.idleWakeupsPerSecond,
      memoryMb: metric.memory.workingSetSize / 1024,
    })),
  );
  return new Map(
    metrics.map(({ pid, type, name, ...reading }) => {
      const kinds: Record<string, string> = { Browser: "main", Tab: "renderer", GPU: "GPU" };
      return [pid, { ...reading, kind: kinds[type] ?? `helper ${name || type}` }];
    }),
  );
}

async function readPage(session: CDPSession): Promise<Map<string, number>> {
  const { metrics } = await session.send("Performance.getMetrics");
  return new Map(metrics.map((metric) => [metric.name, metric.value]));
}

/** Runs `work` and says what every process of the app used meanwhile. */
export async function measureUse(input: {
  electron: ElectronApplication;
  session: CDPSession;
  work: () => Promise<void>;
}): Promise<WindowUse> {
  const { electron, session, work } = input;
  const electronPid = electron.process().pid;
  if (electronPid === undefined) throw new Error("Electron has no pid");
  await session.send("Performance.enable");
  const read = async () => {
    const page = await readPage(session);
    const host = readHostProcesses(electronPid);
    const app = await readElectronProcesses(electron);
    return { page, processes: new Map([...host, ...app]), at: performance.now() };
  };
  const before = await read();
  await work();
  const after = await read();
  const seconds = (after.at - before.at) / 1000;

  const processes: Record<string, ProcessUse> = {};
  for (const [pid, reading] of after.processes) {
    const earlier = before.processes.get(pid);
    const use = (processes[reading.kind] ??= {
      cpuSecondsPerMinute: 0,
      wakeupsPerSecond: null,
      memoryMb: 0,
      processes: 0,
    });
    const used = reading.cpuSeconds - (earlier?.cpuSeconds ?? 0);
    use.cpuSecondsPerMinute += (used / seconds) * 60;
    use.memoryMb += reading.memoryMb;
    use.processes += 1;
    if (reading.wakeupsPerSecond !== null) {
      use.wakeupsPerSecond = (use.wakeupsPerSecond ?? 0) + reading.wakeupsPerSecond;
    }
  }

  const rate = (name: string) =>
    ((after.page.get(name) ?? 0) - (before.page.get(name) ?? 0)) / seconds;
  return {
    processes,
    page: {
      taskMsPerSecond: rate("TaskDuration") * 1000,
      scriptMsPerSecond: rate("ScriptDuration") * 1000,
      layoutMsPerSecond: rate("LayoutDuration") * 1000,
      styleMsPerSecond: rate("RecalcStyleDuration") * 1000,
      layoutsPerSecond: rate("LayoutCount"),
      stylesPerSecond: rate("RecalcStyleCount"),
      domNodes: after.page.get("Nodes") ?? 0,
      heapMb: (after.page.get("JSHeapUsedSize") ?? 0) / 1024 / 1024,
    },
  };
}
