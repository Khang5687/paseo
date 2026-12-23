// Waveform-similarity overlap-add (WSOLA) time stretch for mono PCM16. Changes the length of
// speech without changing its pitch. ElevenLabs accepts a speed of 0.7 to 1.2 only and Voxtral
// takes none, so the part of the read-back speed a cloud voice cannot do is applied here.

const WINDOW_MS = 40;
const SEARCH_MS = 10;

/**
 * Returns `pcm` played `factor` times faster (factor > 1 is shorter). `pcm` is PCM16LE mono at
 * `sampleRate`.
 */
export function timeStretchPcm16(pcm: Buffer, sampleRate: number, factor: number): Buffer {
  // Copied: a Buffer slice can start at an odd offset, which an Int16Array view cannot.
  const input = new Int16Array(new Uint8Array(pcm.subarray(0, pcm.length & ~1)).buffer);
  const windowSize = Math.max(16, Math.round((sampleRate * WINDOW_MS) / 1000) & ~1);
  const outHop = windowSize / 2;
  const inHop = outHop * factor;
  const tolerance = Math.round((sampleRate * SEARCH_MS) / 1000);
  if (input.length < windowSize * 2 || !(factor > 0)) return pcm;

  const frames = Math.max(1, Math.floor((input.length - windowSize) / inHop));
  const outLength = (frames - 1) * outHop + windowSize;
  const output = new Float32Array(outLength);
  const weight = new Float32Array(outLength);
  const hann = new Float32Array(windowSize);
  for (let i = 0; i < windowSize; i++) {
    hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / windowSize);
  }

  let previous = 0;
  for (let frame = 0; frame < frames; frame++) {
    let start = 0;
    if (frame > 0) {
      // The tail of the previous frame, continued naturally, is what this frame must blend
      // into: pick the start near the nominal one whose first half matches it best.
      const reference = previous + outHop;
      const nominal = Math.round(frame * inHop);
      const low = Math.max(0, nominal - tolerance);
      const high = Math.min(input.length - windowSize, nominal + tolerance);
      let best = Number.NEGATIVE_INFINITY;
      start = Math.min(high, Math.max(low, nominal));
      for (let candidate = low; candidate <= high; candidate++) {
        let score = 0;
        for (let i = 0; i < outHop; i += 2) {
          score += input[reference + i] * input[candidate + i];
        }
        if (score > best) {
          best = score;
          start = candidate;
        }
      }
    }
    const outStart = frame * outHop;
    for (let i = 0; i < windowSize; i++) {
      output[outStart + i] += hann[i] * input[start + i];
      weight[outStart + i] += hann[i];
    }
    previous = start;
  }

  const result = Buffer.alloc(outLength * 2);
  for (let i = 0; i < outLength; i++) {
    const sample = weight[i] > 1e-3 ? output[i] / weight[i] : output[i];
    result.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sample))), i * 2);
  }
  return result;
}
