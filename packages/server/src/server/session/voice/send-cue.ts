// The send beep: a short, soft two-note rise that says "your message is about to go". Built in
// code so it needs no asset and plays through the same audio_output path as speech, on every
// client. It sits well below speech level (RMS about -26 dBFS against Kokoro's -22): high pure
// tones read as louder than they measure, so the notes are low-mid and fade in and out smoothly.
//
// Both cues start with SEND_CUE_LEAD_SILENCE_MS of silence. Bluetooth earbuds can drop the first
// few hundred milliseconds of a sound that starts after quiet while their audio link wakes, which
// would swallow the notes whole.
//
// The wake cue is the send beep's quieter sibling (about -30 dBFS): a lower rise that says
// "listening again" when the wake word or a tap opens a sleeping mic.

const SAMPLE_RATE = 24000;
export const SEND_CUE_FORMAT = `pcm;rate=${SAMPLE_RATE}`;
export const SEND_CUE_LEAD_SILENCE_MS = 400;

interface Note {
  hz: number;
  ms: number;
}

const SEND_NOTES: Note[] = [
  { hz: 520, ms: 80 },
  { hz: 660, ms: 100 },
];
const WAKE_NOTES: Note[] = [
  { hz: 440, ms: 70 },
  { hz: 587, ms: 90 },
];
const FADE_MS = 25;

function buildCue(notes: Note[], amplitude: number, leadSilenceMs = 0): Buffer {
  const lead = Buffer.alloc(Math.round((SAMPLE_RATE * leadSilenceMs) / 1000) * 2);
  const fade = Math.round((SAMPLE_RATE * FADE_MS) / 1000);
  const parts = notes.map(({ hz, ms }) => {
    const samples = Math.round((SAMPLE_RATE * ms) / 1000);
    const pcm = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i += 1) {
      // Raised-cosine ramp: zero at the first and last sample, no click at either edge.
      const ramp = Math.min(1, i / fade, (samples - 1 - i) / fade);
      const envelope = 0.5 - 0.5 * Math.cos(Math.PI * ramp);
      const value = Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE) * amplitude * envelope;
      pcm.writeInt16LE(Math.round(value * 32767), i * 2);
    }
    return pcm;
  });
  return Buffer.concat([lead, ...parts]);
}

let sendCue: Buffer | null = null;
let wakeCue: Buffer | null = null;

/** 16-bit mono PCM at 24 kHz: 400 ms of silence, then 180 ms of notes. */
export function sendCuePcm(): Buffer {
  sendCue ??= buildCue(SEND_NOTES, 0.08, SEND_CUE_LEAD_SILENCE_MS);
  return sendCue;
}

/** 16-bit mono PCM at 24 kHz: 400 ms of silence, then 160 ms of notes, quieter and lower. */
export function wakeCuePcm(): Buffer {
  wakeCue ??= buildCue(WAKE_NOTES, 0.05, SEND_CUE_LEAD_SILENCE_MS);
  return wakeCue;
}
