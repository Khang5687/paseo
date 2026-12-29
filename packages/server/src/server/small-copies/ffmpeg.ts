import { setPriority } from "node:os";
import path from "node:path";
import { z } from "zod";
import { findExecutable } from "../../executable-resolution/executable-resolution.js";
import { execCommand, spawnProcess, waitForSpawnedPid } from "../../utils/spawn.js";

export const PIECE_SECONDS = 2;
/** The short side. Phone text and 13 px code on a 1920x1080 screen stay readable; at 540 they do not. */
const SHORT_SIDE = 720;
const MAX_BITS_PER_SECOND = 2_000_000;
/** Below this the original is about as small as its copy. */
const WORTH_BITS_PER_SECOND = 2_500_000;
/** A 4K frame. Decoding a bigger one takes more memory than a copy may use. */
const MAX_SOURCE_PIXELS = 4096 * 2304;
/** Tone mapping needs filters most ffmpeg builds lack, and without it an HDR copy looks washed out. */
const HDR_TRANSFERS = new Set(["smpte2084", "arib-std-b67"]);
const PROBE_TIMEOUT_MS = 10_000;
/** A run that starts at zero would shift its clock by the frames it reorders; later ones do not. */
const CLOCK_START_SECONDS = 10;

export interface PieceMaker {
  maxPieceBytes: number;
  /** The length of the copy, or null for a video that gets none. */
  probe(file: string, size: number): Promise<{ durationSeconds: number } | null>;
  /** Writes `count` pieces `<index>.ts` from `first` on; each name appears when the piece is whole. */
  run(input: PieceRunInput): Promise<PieceRun>;
}

export interface PieceRunInput {
  file: string;
  folder: string;
  first: number;
  count: number;
  /** Whether this run goes to the end of the video. */
  isLast: boolean;
}

export interface PieceRun {
  pid: number | null;
  kill(): void;
  /** Resolves with the exit code when the process has ended, however it ended. */
  ended: Promise<number | null>;
}

const ProbeSchema = z.object({
  streams: z
    .array(
      z.object({
        width: z.number(),
        height: z.number(),
        color_transfer: z.string().optional(),
        duration: z.string().optional(),
      }),
    )
    .min(1),
  format: z.object({ duration: z.string().optional() }),
});

export const ffmpegPieceMaker: PieceMaker = {
  // Video, sound and what wraps them.
  maxPieceBytes: ((MAX_BITS_PER_SECOND + 96_000) * PIECE_SECONDS * 1.2) / 8,
  async probe(file, size) {
    const [ffprobe, ffmpeg] = await Promise.all([
      findExecutable("ffprobe"),
      findExecutable("ffmpeg"),
    ]);
    if (!ffprobe || !ffmpeg) return null;
    const { stdout } = await execCommand(
      ffprobe,
      [
        ...words("-v error -select_streams v:0 -of json"),
        ...words("-show_entries stream=width,height,color_transfer,duration:format=duration"),
        `file:${file}`,
      ],
      { timeout: PROBE_TIMEOUT_MS },
    );
    const { streams, format } = ProbeSchema.parse(JSON.parse(stdout));
    const video = streams[0]!;
    const durationSeconds = Number(video.duration ?? format.duration);
    if (!(durationSeconds > 0)) return null;
    if (video.width * video.height > MAX_SOURCE_PIXELS) return null;
    if (HDR_TRANSFERS.has(video.color_transfer ?? "")) return null;
    if ((size * 8) / durationSeconds < WORTH_BITS_PER_SECOND) return null;
    // A last piece of a frame or two may never be written.
    const rest = durationSeconds % PIECE_SECONDS;
    return { durationSeconds: rest < 0.1 ? durationSeconds - rest : durationSeconds };
  },

  async run(input) {
    const ffmpeg = await findExecutable("ffmpeg");
    if (!ffmpeg) throw new Error("ffmpeg is missing on this host.");
    const child = spawnProcess(ffmpeg, pieceArguments(input), { stdio: "ignore" });
    const ended = new Promise<number | null>((resolve) => {
      child.once("error", () => resolve(null));
      child.once("exit", (code) => resolve(code));
    });
    const pid = await waitForSpawnedPid(child);
    if (pid !== null) {
      try {
        setPriority(pid, 10);
      } catch {
        // Already over, or not allowed here. It then runs at the daemon's priority.
      }
    }
    return { pid, kill: () => void child.kill("SIGKILL"), ended };
  },
};

function pieceArguments(input: PieceRunInput): string[] {
  const start = input.first * PIECE_SECONDS;
  const size = `if(gt(iw,ih),-2,min(${SHORT_SIDE},iw))':'if(gt(iw,ih),min(${SHORT_SIDE},ih),-2)`;
  return [
    ...words(`-nostdin -v error -threads 2 -ss ${start}`),
    ...(input.isLast ? [] : words(`-t ${input.count * PIECE_SECONDS}`)),
    "-i",
    `file:${input.file}`,
    ...words("-map 0:v:0 -map 0:a:0? -sn -dn"),
    ...words(`-vf scale='${size}':flags=bicubic,fps=30,format=yuv420p`),
    ...words("-c:v libx264 -preset veryfast -crf 26 -threads 2"),
    ...words(`-maxrate ${MAX_BITS_PER_SECOND} -bufsize ${MAX_BITS_PER_SECOND}`),
    // Every run cuts at the same moments, so its pieces fit behind those of another run.
    ...words(`-force_key_frames expr:gte(t,n_forced*${PIECE_SECONDS})`),
    ...words("-c:a aac -b:a 96k -ac 2"),
    ...words(`-output_ts_offset ${start + CLOCK_START_SECONDS}`),
    ...words(`-f hls -hls_time ${PIECE_SECONDS} -hls_playlist_type vod`),
    ...words(`-hls_flags temp_file -start_number ${input.first}`),
    "-hls_segment_filename",
    // A percent sign in the folder's own name would be read as a number's place.
    `${input.folder.replaceAll("%", "%%")}${path.sep}%d.ts`,
    path.join(input.folder, "ffmpeg.m3u8"),
  ];
}

function words(line: string): string[] {
  return line.split(" ");
}
