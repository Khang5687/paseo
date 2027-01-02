// Runs on a worker thread, one per picture; see preprocess-image.ts. An error ends the thread and
// reaches the daemon as the worker's `error` event.
import { parentPort, workerData } from "node:worker_threads";
// Pure-WASM codec (Electron builds with npmRebuild: false).
import photon, { type PhotonImage } from "@silvia-odwyer/photon-node";
import { applyExifOrientation } from "./exif-orientation.js";

const JPEG_QUALITIES = [80, 70, 55, 40];
const JPEG_EOI = Buffer.from([0xff, 0xd9]);
const SCALE_STEP = 0.75;
const MIN_DIMENSION = 320;

export interface ClampImageJob {
  input: Uint8Array;
  maxDimension: number;
  maxBytes: number;
}

function base64Length(byteLength: number): number {
  return Math.ceil(byteLength / 3) * 4;
}

interface Encoded {
  bytes: Uint8Array;
  mimeType: string;
}

export interface ClampedImage extends Encoded {
  width: number;
  height: number;
  fits: boolean;
}

type EncodeAttempt = { fits: true; encoded: Encoded } | { fits: false; smallest: Encoded };

function encodeWithinBudget(image: PhotonImage, maxBytes: number): EncodeAttempt {
  const png = image.get_bytes();
  if (base64Length(png.byteLength) <= maxBytes) {
    return { fits: true, encoded: { bytes: png, mimeType: "image/png" } };
  }
  let jpeg: Uint8Array | undefined;
  for (const quality of JPEG_QUALITIES) {
    jpeg = image.get_bytes_jpeg(quality);
    if (base64Length(jpeg.byteLength) <= maxBytes) {
      return { fits: true, encoded: { bytes: jpeg, mimeType: "image/jpeg" } };
    }
  }
  return { fits: false, smallest: { bytes: jpeg!, mimeType: "image/jpeg" } };
}

function fitWithin(width: number, height: number, max: number): [number, number] {
  if (width <= max && height <= max) {
    return [width, height];
  }
  const scale = max / Math.max(width, height);
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

function clampToBudget(options: {
  decoded: PhotonImage;
  target: [number, number];
  maxBytes: number;
}): ClampedImage {
  const { decoded, maxBytes } = options;
  let [targetWidth, targetHeight] = options.target;
  let smallest: ClampedImage | undefined;
  let source = decoded;
  try {
    for (;;) {
      const scaled =
        source.get_width() === targetWidth && source.get_height() === targetHeight
          ? source
          : photon.resize(source, targetWidth, targetHeight, photon.SamplingFilter.Lanczos3);
      if (source !== decoded && source !== scaled) {
        source.free();
      }
      source = scaled;
      const width = scaled.get_width();
      const height = scaled.get_height();
      const attempt = encodeWithinBudget(scaled, maxBytes);
      if (attempt.fits) {
        return { ...attempt.encoded, width, height, fits: true };
      }
      if (!smallest || attempt.smallest.bytes.byteLength < smallest.bytes.byteLength) {
        smallest = { ...attempt.smallest, width, height, fits: false };
      }
      const nextWidth = Math.floor(targetWidth * SCALE_STEP);
      const nextHeight = Math.floor(targetHeight * SCALE_STEP);
      if (Math.min(nextWidth, nextHeight) < MIN_DIMENSION) {
        break;
      }
      targetWidth = nextWidth;
      targetHeight = nextHeight;
    }
  } finally {
    if (source !== decoded) {
      source.free();
    }
  }
  return smallest!;
}

function decodePhotonImage(input: Uint8Array): PhotonImage {
  try {
    return photon.PhotonImage.new_from_byteslice(input);
  } catch (error) {
    // Some Android encoders omit the trailing JPEG EOI marker (0xFF 0xD9), which causes
    // photon_rs to panic on decode even when the scan data is complete.
    const isJpeg = input[0] === 0xff && input[1] === 0xd8;
    const hasEnd = input[input.length - 2] === 0xff && input[input.length - 1] === 0xd9;
    if (!isJpeg || hasEnd) throw error;
    return photon.PhotonImage.new_from_byteslice(Buffer.concat([input, JPEG_EOI]));
  }
}

function clampImage({ input, maxDimension, maxBytes }: ClampImageJob): ClampedImage {
  const raw = decodePhotonImage(input);
  const decoded = applyExifOrientation({ photon, image: raw, originalBytes: input });
  if (decoded !== raw) {
    raw.free();
  }
  return clampToBudget({
    decoded,
    target: fitWithin(decoded.get_width(), decoded.get_height(), maxDimension),
    maxBytes,
  });
}

const clamped = clampImage(workerData as ClampImageJob);
parentPort!.postMessage(clamped, [clamped.bytes.buffer as ArrayBuffer]);
