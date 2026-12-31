import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { createTempDirSync, removeTempDir } from "../../test-utils/temp-dir.js";
import { ffmpegPieceMaker, type PieceMaker, type PieceRunInput } from "./ffmpeg.js";
import {
  SmallCopies,
  SmallCopyOvertakenError,
  SmallCopyTakenError,
  type SmallCopiesOptions,
} from "./index.js";

const HOLIDAY = { file: "/videos/holiday.mp4", revision: "1", size: 90_000_000 };
const LECTURE = { file: "/videos/lecture.mp4", revision: "1", size: 90_000_000 };

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

function makeHome(): string {
  const home = createTempDirSync("small-copies-");
  cleanups.push(() => removeTempDir(home));
  return home;
}

/** A process whose pieces the test finishes by hand. */
class FakeRun {
  killed = false;
  private next: number;
  private exit!: (code: number | null) => void;
  readonly ended = new Promise<number | null>((resolve) => (this.exit = resolve));

  constructor(readonly input: PieceRunInput) {
    this.next = input.first;
  }

  make(count: number, bytes?: number): void {
    for (let made = 0; made < count; made += 1) {
      const text = `${path.basename(this.input.file)} ${this.next}`;
      writeFileSync(
        path.join(this.input.folder, `${this.next}.ts`),
        bytes ? "x".repeat(bytes) : text,
      );
      this.next += 1;
    }
  }

  end(code: number): void {
    this.exit(code);
  }

  kill(): void {
    this.killed = true;
    this.exit(null);
  }
}

function setup(
  options: {
    durationSeconds?: number | null;
    autoMake?: number;
  } & Partial<SmallCopiesOptions> = {},
) {
  const { durationSeconds = 600, autoMake, ...rest } = options;
  const runs: FakeRun[] = [];
  let clock = 0;
  const wait = async (ms: number) => {
    clock += ms;
    await new Promise((resolve) => setImmediate(resolve));
  };
  const host = { durationSeconds, probes: 0 };
  const maker: PieceMaker = {
    maxPieceBytes: 0,
    async probe() {
      host.probes += 1;
      return host.durationSeconds === null ? null : { durationSeconds: host.durationSeconds };
    },
    async run(input) {
      const run = new FakeRun(input);
      runs.push(run);
      if (autoMake) run.make(autoMake);
      return { pid: null, kill: () => run.kill(), ended: run.ended };
    },
  };
  const copies = new SmallCopies({
    paseoHome: makeHome(),
    logger: pino({ level: "silent" }),
    maker,
    now: () => clock,
    wait,
    ...rest,
  });
  cleanups.push(() => copies.close());
  const read = async (index: number, viewing = "phone", source = HOLIDAY) =>
    (await copies.readPiece(source, index, viewing)).toString();
  return { copies, runs, host, read, wait };
}

async function until(isTrue: () => boolean): Promise<void> {
  while (!isTrue()) await new Promise((resolve) => setImmediate(resolve));
}

describe("SmallCopies", () => {
  test("one process makes the pieces that follow each other", async () => {
    const { read, runs } = setup();
    const first = read(0);
    const second = read(1);
    await until(() => runs.length === 1);
    runs[0]!.make(2);

    expect(await first).toBe("holiday.mp4 0");
    expect(await second).toBe("holiday.mp4 1");
    expect(runs).toHaveLength(1);
  });

  test("a jump starts at the asked piece and stops before what is there", async () => {
    const { read, runs } = setup({ autoMake: 3 });
    await read(200);
    expect(await read(190)).toBe("holiday.mp4 190");

    expect(runs.map(({ input }) => [input.first, input.count, input.isLast])).toEqual([
      [200, 100, true],
      [190, 10, false],
    ]);
    expect(runs[0]!.killed).toBe(true);
  });

  test("a jump just ahead waits for the process only when it comes there soon", async () => {
    const { read, runs, wait } = setup();
    const start = read(0);
    await until(() => runs.length === 1);
    await wait(1000);
    runs[0]!.make(4);
    await start;
    const near = read(8);
    await wait(500);
    expect(runs).toHaveLength(1);
    runs[0]!.make(5);
    await near;
    await wait(20_000);
    void read(14).catch(() => undefined);
    await until(() => runs.length === 2);
    expect(runs[1]!.input.first).toBe(14);
  });

  test("a request the player jumped away from does not take the process back", async () => {
    const { copies, read, runs } = setup();
    const before = copies.readPiece(HOLIDAY, 3, "phone");
    const isOvertaken = expect(before).rejects.toBeInstanceOf(SmallCopyOvertakenError);
    await until(() => runs.length === 1);
    const jumped = read(20);
    await isOvertaken;
    await until(() => runs.length === 2);
    runs[1]!.make(1);
    expect(await jumped).toBe("holiday.mp4 20");
    expect(runs).toHaveLength(2);

    const back = read(3);
    await until(() => runs.length === 3);
    runs[2]!.make(1);
    expect(await back).toBe("holiday.mp4 3");
  });

  test("a piece that is there needs no process", async () => {
    const { read, runs } = setup({ autoMake: 3 });
    await read(200);
    await read(10);
    await read(201);
    expect(runs).toHaveLength(2);
    expect(runs[1]!.killed).toBe(false);
  });

  test("the newest viewing has the process, the older one keeps what is there", async () => {
    const { read, runs, copies } = setup({ autoMake: 2 });
    await read(0, "phone");
    await read(0, "laptop", LECTURE);

    expect(runs.map((run) => run.killed)).toEqual([true, false]);
    expect(await read(1, "phone")).toBe("holiday.mp4 1");
    await expect(copies.readPiece(HOLIDAY, 2, "phone")).rejects.toBeInstanceOf(SmallCopyTakenError);
    expect(runs[1]!.killed).toBe(false);

    runs[1]!.end(0);
    const readAgain = () => read(2, "phone").catch(() => "taken");
    await expect.poll(readAgain, { timeout: 10_000 }).toBe("holiday.mp4 2");
  });

  test("ends the process when nobody asks any more", async () => {
    const { read, runs } = setup({ autoMake: 1 });
    await read(0);
    await until(() => runs[0]!.killed);
  });

  test("says so when a video cannot be converted, instead of trying again and again", async () => {
    const { read, runs } = setup();
    const piece = read(0);
    await until(() => runs.length === 1);
    runs[0]!.end(1);
    await expect(piece).rejects.toThrow("could not make this piece");
    expect(runs).toHaveLength(1);
  });

  test("gives up on a piece that never comes", async () => {
    const { read } = setup();
    await expect(read(0)).rejects.toThrow("too long");
  });

  test("refuses a piece past the end", async () => {
    const { read, runs } = setup({ durationSeconds: 5 });
    await expect(read(3)).rejects.toThrow("no such piece");
    expect(runs).toHaveLength(0);
  });

  test("drops the oldest pieces first when the folder is full", async () => {
    const paseoHome = makeHome();
    const { read, runs } = setup({ paseoHome, maxFolderBytes: 25 });
    const lecture = read(0, "phone", LECTURE);
    await until(() => runs.length === 1);
    runs[0]!.make(1, 20);
    await lecture;
    // File times are the order here, and two files can share a millisecond.
    await until(() => Date.now() > statSync(path.join(runs[0]!.input.folder, "0.ts")).mtimeMs + 5);
    const holiday = read(0, "phone");
    await until(() => runs.length === 2);
    runs[1]!.make(1, 20);
    await holiday;
    const jump = read(100, "phone");
    await until(() => runs.length === 3);
    runs[2]!.make(1, 1);
    await jump;

    expect(existsSync(path.join(runs[0]!.input.folder, "0.ts"))).toBe(false);
    expect(readdirSync(runs[1]!.input.folder).toSorted()).toEqual(["0.ts", "100.ts"]);
  });

  test("asks again later for a video that had no copy, and remembers one that has", async () => {
    const { copies, host } = setup({ durationSeconds: null });
    expect(await copies.describe(HOLIDAY)).toBeNull();
    host.durationSeconds = 8;
    expect(await copies.describe(HOLIDAY)).toEqual({ durationSeconds: 8 });
    expect(await copies.describe(HOLIDAY)).toEqual({ durationSeconds: 8 });
    expect(host.probes).toBe(2);
  });
});

const hasFfmpeg = ["ffmpeg", "ffprobe"].every(
  (tool) => spawnSync(tool, ["-version"], { stdio: "ignore" }).status === 0,
);

describe.skipIf(!hasFfmpeg)("SmallCopies with ffmpeg", () => {
  test("a playlist named .mp4 does not open the video it names", async () => {
    const home = makeHome();
    const makeOther =
      "-v error -f lavfi -i testsrc2=size=640x360:rate=30:duration=5 -c:v libx264 " +
      "-preset ultrafast";
    execFileSync("ffmpeg", [...makeOther.split(" "), path.join(home, "other.mp4")]);
    const file = path.join(home, "list.mp4");
    const list =
      '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT5S" ' +
      'profiles="urn:mpeg:dash:profile:isoff-on-demand:2011"><Period>' +
      '<AdaptationSet mimeType="video/mp4"><Representation id="1" bandwidth="1">' +
      "<BaseURL>other.mp4</BaseURL><SegmentBase/>" +
      "</Representation></AdaptationSet></Period></MPD>";
    // Big enough for a video of this length that is worth a copy.
    writeFileSync(file, `${list}<!--${"x".repeat(3_000_000)}-->`);
    const copies = new SmallCopies({ paseoHome: home, logger: pino({ level: "silent" }) });
    cleanups.push(() => copies.close());

    expect(await copies.describe({ file, revision: "1", size: statSync(file).size })).toBeNull();
    const folder = path.join(home, "pieces");
    mkdirSync(folder);
    const run = await ffmpegPieceMaker.run({ file, folder, first: 0, count: 3, isLast: true });
    expect(await run.ended).not.toBe(0);
    expect(readdirSync(folder)).toEqual([]);
  }, 60_000);

  test("the last run ends near the length the header gave", async () => {
    const home = makeHome();
    const file = path.join(home, "longer.webm");
    const makeClip =
      "-v error -f lavfi -i testsrc2=size=640x360:rate=30:duration=12 -c:v libvpx -deadline realtime";
    execFileSync("ffmpeg", [...makeClip.split(" "), file]);
    const folder = path.join(home, "pieces");
    mkdirSync(folder);
    const run = await ffmpegPieceMaker.run({ file, folder, first: 0, count: 2, isLast: true });
    expect(await run.ended).toBe(0);
    const pieces = readdirSync(folder).filter((name) => name.endsWith(".ts"));
    expect(pieces.toSorted()).toEqual(["0.ts", "1.ts", "2.ts"]);
  }, 60_000);

  test("pieces of two runs share one clock, and a small video gets no copy", async () => {
    const home = makeHome();
    const file = path.join(home, "clip.mp4");
    const makeClip =
      "-v error -f lavfi -i testsrc2=size=1600x900:rate=30:duration=5 " +
      "-f lavfi -i sine=duration=5 -c:v libx264 -preset ultrafast -qp 10 -c:a aac";
    execFileSync("ffmpeg", [...makeClip.split(" "), file]);
    const { size } = statSync(file);
    const copies = new SmallCopies({ paseoHome: home, logger: pino({ level: "silent" }) });
    cleanups.push(() => copies.close());

    expect(await copies.describe({ file, revision: "small", size: 100_000 })).toBeNull();
    const source = { file, revision: "1", size };
    const copy = await copies.describe(source);
    expect(copy?.durationSeconds).toBeCloseTo(5, 1);

    const last = await copies.readPiece(source, 2, "phone");
    const first = await copies.readPiece(source, 0, "phone");
    const second = await copies.readPiece(source, 1, "phone");
    const looks = [first, second, last].map((bytes, index) => {
      const piece = path.join(home, `${index}.ts`);
      writeFileSync(piece, bytes);
      const look =
        "-v error -select_streams v:0 -of json -show_entries stream=width,height,start_time";
      const { streams } = JSON.parse(
        execFileSync("ffprobe", [...look.split(" "), piece]).toString(),
      ) as { streams: { width: number; height: number; start_time: string }[] };
      return streams[0]!;
    });
    expect(looks.map(({ width, height }) => [width, height])).toEqual(looks.map(() => [1280, 720]));
    const starts = looks.map((look) => Number(look.start_time));
    expect(starts[1]! - starts[0]!).toBeCloseTo(2, 2);
    expect(starts[2]! - starts[0]!).toBeCloseTo(4, 2);
  }, 60_000);
});
