import type { ControlBoardVolume } from "@/hooks/use-settings/storage";

// The control board's two sounds (docs/control-board.md), drawn here as small WAV clips so they
// need no audio files and play through the app's audio engine like any other clip. Both follow
// the approved mock-up: chime A, two soft rising sine notes, and a 20 ms key click of band-passed
// noise. The volume step scales the samples, so no player needs a volume control.

const SAMPLE_RATE = 22_050;

export const VOLUME_GAIN: Record<ControlBoardVolume, number> = {
  low: 0.35,
  medium: 0.7,
  high: 1,
};

/** One sine note with a 12 ms rise and an exponential fall, mixed into `out` from `startSec`. */
function addNote(
  out: Float32Array,
  frequency: number,
  startSec: number,
  durationSec: number,
  peak: number,
): void {
  const start = Math.round(startSec * SAMPLE_RATE);
  const length = Math.round(durationSec * SAMPLE_RATE);
  const attack = Math.round(0.012 * SAMPLE_RATE);
  const floor = 0.0001;
  for (let i = 0; i < length && start + i < out.length; i += 1) {
    const envelope =
      i < attack
        ? floor * Math.pow(peak / floor, i / attack)
        : peak * Math.pow(floor / peak, (i - attack) / Math.max(1, length - attack));
    out[start + i] += envelope * Math.sin((2 * Math.PI * frequency * i) / SAMPLE_RATE);
  }
}

function chimeSamples(gain: number): Float32Array {
  const out = new Float32Array(Math.round(0.8 * SAMPLE_RATE));
  addNote(out, 659.25, 0, 0.45, 0.32 * gain);
  addNote(out, 880, 0.17, 0.6, 0.32 * gain);
  return out;
}

/** 20 ms of noise that dies away fast, band-passed at 3.2 kHz: a switch closing. */
function clickSamples(gain: number): Float32Array {
  const length = Math.round(0.02 * SAMPLE_RATE);
  const out = new Float32Array(length);
  // A fixed seed, so every click is the same click.
  let seed = 0x2f6b3a1d;
  const noise = () => {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    return seed / 0x8000_0000 - 1;
  };
  // RBJ band-pass, constant peak gain, Q 0.9.
  const w0 = (2 * Math.PI * 3200) / SAMPLE_RATE;
  const alpha = Math.sin(w0) / (2 * 0.9);
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const b2 = -alpha / a0;
  const a1 = (-2 * Math.cos(w0)) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < length; i += 1) {
    const x = noise() * Math.pow(1 - i / length, 4);
    const y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    out[i] = y * 0.55 * gain;
  }
  return out;
}

/** 16-bit mono PCM in a RIFF/WAVE container. */
export function encodeWav(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(44 + i * 2, Math.round(clamped * 0x7fff), true);
  }
  return bytes;
}

export type BoardSound = "chime" | "click";

const clips = new Map<string, Uint8Array>();

/** The clip for a sound at a volume step, drawn once and kept. */
export function boardSoundClip(sound: BoardSound, volume: ControlBoardVolume): Uint8Array {
  const key = `${sound}:${volume}`;
  const cached = clips.get(key);
  if (cached) return cached;
  const gain = VOLUME_GAIN[volume];
  const clip = encodeWav(sound === "chime" ? chimeSamples(gain) : clickSamples(gain));
  clips.set(key, clip);
  return clip;
}
