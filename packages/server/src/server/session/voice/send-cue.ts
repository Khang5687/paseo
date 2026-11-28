// The send beep: a short, soft two-note rise that says "your message is about to go". Built in
// code so it needs no asset and plays through the same audio_output path as speech, on every
// client. It sits well below speech level (RMS about -26 dBFS against Kokoro's -22): high pure
// tones read as louder than they measure, so the notes are low-mid and fade in and out smoothly.

const SAMPLE_RATE = 24000;
export const SEND_CUE_FORMAT = `pcm;rate=${SAMPLE_RATE}`;

const NOTES = [
  { hz: 520, ms: 80 },
  { hz: 660, ms: 100 },
];
const FADE_MS = 25;
const AMPLITUDE = 0.08;

let cached: Buffer | null = null;

/** 16-bit mono PCM at 24 kHz, 180 ms. */
export function sendCuePcm(): Buffer {
  if (cached) return cached;
  const fade = Math.round((SAMPLE_RATE * FADE_MS) / 1000);
  const parts = NOTES.map(({ hz, ms }) => {
    const samples = Math.round((SAMPLE_RATE * ms) / 1000);
    const pcm = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i += 1) {
      // Raised-cosine ramp: zero at the first and last sample, no click at either edge.
      const ramp = Math.min(1, i / fade, (samples - 1 - i) / fade);
      const envelope = 0.5 - 0.5 * Math.cos(Math.PI * ramp);
      const value = Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE) * AMPLITUDE * envelope;
      pcm.writeInt16LE(Math.round(value * 32767), i * 2);
    }
    return pcm;
  });
  cached = Buffer.concat(parts);
  return cached;
}
