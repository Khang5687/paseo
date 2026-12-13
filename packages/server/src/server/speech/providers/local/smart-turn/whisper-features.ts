// Whisper-style log-mel features for Smart Turn: the same numbers as the Hugging Face
// `WhisperFeatureExtractor(chunk_length=8)` that the model was trained with, in plain JS so the
// daemon needs no Python. Tests compare against the reference output.

export const SMART_TURN_SAMPLE_RATE = 16_000;
export const SMART_TURN_WINDOW_SECONDS = 8;
export const SMART_TURN_WINDOW_SAMPLES = SMART_TURN_SAMPLE_RATE * SMART_TURN_WINDOW_SECONDS;

const N_FFT = 400;
const HOP = 160;
const N_MELS = 80;
const N_BINS = N_FFT / 2 + 1;
export const SMART_TURN_FRAMES = SMART_TURN_WINDOW_SAMPLES / HOP;
const FFT_FACTORS = [5, 5, 2, 2, 2, 2];
const MEL_FLOOR = 1e-10;

// Slaney mel scale, the one Whisper uses.
const F_SP = 200 / 3;
const MIN_LOG_HZ = 1000;
const MIN_LOG_MEL = MIN_LOG_HZ / F_SP;
const LOG_STEP = Math.log(6.4) / 27;

function hzToMel(hz: number): number {
  return hz >= MIN_LOG_HZ ? MIN_LOG_MEL + Math.log(hz / MIN_LOG_HZ) / LOG_STEP : hz / F_SP;
}

function melToHz(mel: number): number {
  return mel >= MIN_LOG_MEL ? MIN_LOG_HZ * Math.exp(LOG_STEP * (mel - MIN_LOG_MEL)) : mel * F_SP;
}

interface Tables {
  window: Float64Array;
  cos: Float64Array;
  sin: Float64Array;
  /** Dense [N_MELS][N_BINS] triangular filters, Slaney-normalised. */
  mel: Float64Array;
  /** First and last non-zero bin of each mel filter. */
  melStart: Int32Array;
  melEnd: Int32Array;
}

let tables: Tables | null = null;

function getTables(): Tables {
  if (tables) return tables;
  const window = new Float64Array(N_FFT);
  for (let i = 0; i < N_FFT; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N_FFT);
  const cos = new Float64Array(N_FFT);
  const sin = new Float64Array(N_FFT);
  for (let i = 0; i < N_FFT; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / N_FFT);
    sin[i] = -Math.sin((2 * Math.PI * i) / N_FFT);
  }

  const maxHz = SMART_TURN_SAMPLE_RATE / 2;
  const edges = new Float64Array(N_MELS + 2);
  const minMel = hzToMel(0);
  const maxMel = hzToMel(maxHz);
  for (let i = 0; i < edges.length; i++) {
    edges[i] = melToHz(minMel + ((maxMel - minMel) * i) / (N_MELS + 1));
  }
  const mel = new Float64Array(N_MELS * N_BINS);
  const melStart = new Int32Array(N_MELS);
  const melEnd = new Int32Array(N_MELS);
  for (let m = 0; m < N_MELS; m++) {
    const left = edges[m];
    const center = edges[m + 1];
    const right = edges[m + 2];
    const norm = 2 / (right - left);
    let start = -1;
    let end = -1;
    for (let k = 0; k < N_BINS; k++) {
      const hz = (maxHz * k) / (N_BINS - 1);
      const weight = Math.max(
        0,
        Math.min((hz - left) / (center - left), (right - hz) / (right - center)),
      );
      if (weight > 0) {
        mel[m * N_BINS + k] = weight * norm;
        if (start < 0) start = k;
        end = k;
      }
    }
    melStart[m] = Math.max(start, 0);
    melEnd[m] = end;
  }
  tables = { window, cos, sin, mel, melStart, melEnd };
  return tables;
}

// Mixed-radix decimation-in-time FFT for N = 400 = 5·5·2·2·2·2. Reads `inRe/inIm` with a
// stride and writes `n` contiguous outputs at `outOff`.
function fftRec(
  t: Tables,
  n: number,
  inRe: Float64Array,
  inIm: Float64Array,
  inOff: number,
  stride: number,
  outRe: Float64Array,
  outIm: Float64Array,
  outOff: number,
  level: number,
  tmpRe: Float64Array,
  tmpIm: Float64Array,
): void {
  if (n === 1) {
    outRe[outOff] = inRe[inOff];
    outIm[outOff] = inIm[inOff];
    return;
  }
  const p = FFT_FACTORS[level];
  const m = n / p;
  for (let r = 0; r < p; r++) {
    fftRec(
      t,
      m,
      inRe,
      inIm,
      inOff + r * stride,
      stride * p,
      outRe,
      outIm,
      outOff + r * m,
      level + 1,
      tmpRe,
      tmpIm,
    );
  }
  const twiddleStep = N_FFT / n;
  for (let k = 0; k < m; k++) {
    for (let r = 0; r < p; r++) {
      const idx = ((r * k * twiddleStep) % N_FFT) | 0;
      const re = outRe[outOff + r * m + k];
      const im = outIm[outOff + r * m + k];
      tmpRe[r] = re * t.cos[idx] - im * t.sin[idx];
      tmpIm[r] = re * t.sin[idx] + im * t.cos[idx];
    }
    for (let q = 0; q < p; q++) {
      let sumRe = 0;
      let sumIm = 0;
      for (let r = 0; r < p; r++) {
        const idx = ((r * q * m * twiddleStep) % N_FFT) | 0;
        sumRe += tmpRe[r] * t.cos[idx] - tmpIm[r] * t.sin[idx];
        sumIm += tmpRe[r] * t.sin[idx] + tmpIm[r] * t.cos[idx];
      }
      outRe[outOff + q * m + k] = sumRe;
      outIm[outOff + q * m + k] = sumIm;
    }
  }
}

/**
 * Model input for the last 8 s of `samples` (float PCM in [-1, 1], 16 kHz): `80 × 800` log-mel
 * values, row-major (mel bin major). Shorter audio is zero-padded at the end, as the reference does.
 */
export function smartTurnFeatures(samples: Float32Array): Float32Array {
  const t = getTables();
  const audio =
    samples.length > SMART_TURN_WINDOW_SAMPLES
      ? samples.subarray(samples.length - SMART_TURN_WINDOW_SAMPLES)
      : samples;
  const length = audio.length;

  // Zero mean, unit variance over the real audio; the zero padding stays zero.
  let sum = 0;
  for (let i = 0; i < length; i++) sum += audio[i];
  const mean = length > 0 ? sum / length : 0;
  let variance = 0;
  for (let i = 0; i < length; i++) variance += (audio[i] - mean) * (audio[i] - mean);
  variance = length > 0 ? variance / length : 0;
  const scale = 1 / Math.sqrt(variance + 1e-7);
  const wave = new Float64Array(SMART_TURN_WINDOW_SAMPLES);
  for (let i = 0; i < length; i++) wave[i] = (audio[i] - mean) * scale;

  // Reflect-padded view: frame f covers padded samples [f·HOP, f·HOP + N_FFT).
  const half = N_FFT / 2;
  const sampleAt = (index: number): number => {
    let i = index - half;
    if (i < 0) i = -i;
    if (i >= SMART_TURN_WINDOW_SAMPLES) i = 2 * (SMART_TURN_WINDOW_SAMPLES - 1) - i;
    return wave[i];
  };

  const logMel = new Float32Array(N_MELS * SMART_TURN_FRAMES);
  const frameRe = new Float64Array(N_FFT);
  const frameIm = new Float64Array(N_FFT);
  const outRe = new Float64Array(N_FFT);
  const outIm = new Float64Array(N_FFT);
  const tmpRe = new Float64Array(8);
  const tmpIm = new Float64Array(8);
  const power = new Float64Array(N_BINS);
  // Frames made only of padding are all zeros: every mel bin sits on the floor.
  const lastLiveFrame = Math.min(SMART_TURN_FRAMES - 1, Math.ceil((length + half) / HOP));
  const floorLog = Math.log10(MEL_FLOOR);
  let globalMax = -Infinity;

  for (let f = 0; f < SMART_TURN_FRAMES; f++) {
    if (f > lastLiveFrame) {
      for (let m = 0; m < N_MELS; m++) logMel[m * SMART_TURN_FRAMES + f] = floorLog;
      globalMax = Math.max(globalMax, floorLog);
      continue;
    }
    const base = f * HOP;
    for (let i = 0; i < N_FFT; i++) {
      frameRe[i] = sampleAt(base + i) * t.window[i];
      frameIm[i] = 0;
    }
    fftRec(t, N_FFT, frameRe, frameIm, 0, 1, outRe, outIm, 0, 0, tmpRe, tmpIm);
    for (let k = 0; k < N_BINS; k++) power[k] = outRe[k] * outRe[k] + outIm[k] * outIm[k];
    for (let m = 0; m < N_MELS; m++) {
      let acc = 0;
      const row = m * N_BINS;
      for (let k = t.melStart[m]; k <= t.melEnd[m]; k++) acc += t.mel[row + k] * power[k];
      const value = Math.log10(Math.max(MEL_FLOOR, acc));
      logMel[m * SMART_TURN_FRAMES + f] = value;
      if (value > globalMax) globalMax = value;
    }
  }

  const floor = globalMax - 8;
  for (let i = 0; i < logMel.length; i++) {
    logMel[i] = (Math.max(logMel[i], floor) + 4) / 4;
  }
  return logMel;
}
