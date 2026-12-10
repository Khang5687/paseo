import { describe, expect, test } from "vitest";
import { SEND_CUE_LEAD_SILENCE_MS, sendCuePcm, wakeCuePcm } from "./send-cue.js";

const LEAD_BYTES = (24000 * SEND_CUE_LEAD_SILENCE_MS * 2) / 1000;

function stats(pcm: Buffer) {
  const samples = pcm.length / 2;
  let peak = 0;
  let sumSquares = 0;
  for (let i = 0; i < samples; i += 1) {
    const value = pcm.readInt16LE(i * 2) / 32768;
    peak = Math.max(peak, Math.abs(value));
    sumSquares += value * value;
  }
  return {
    samples,
    peakDb: 20 * Math.log10(peak),
    rmsDb: 20 * Math.log10(Math.sqrt(sumSquares / samples)),
  };
}

/** The sounding part of the send beep, after its lead silence. */
function sendNotes(): Buffer {
  return sendCuePcm().subarray(LEAD_BYTES);
}

describe("sendCuePcm", () => {
  test("starts with 400 ms of silence so Bluetooth earbuds are awake for the notes", () => {
    const lead = sendCuePcm().subarray(0, LEAD_BYTES);
    expect(lead.length).toBe(LEAD_BYTES);
    expect(lead.every((byte) => byte === 0)).toBe(true);
    expect(sendNotes().length).toBeGreaterThan(0);
  });

  test("sits clearly below speech level (Kokoro: RMS -22 dBFS, peak -6 dBFS)", () => {
    const { rmsDb, peakDb } = stats(sendNotes());
    expect(rmsDb).toBeLessThan(-24);
    expect(peakDb).toBeLessThan(-18);
  });

  test("its notes are short and have no hard edges", () => {
    const pcm = sendNotes();
    const { samples } = stats(pcm);
    expect((samples / 24000) * 1000).toBeLessThan(200);
    const first = Math.abs(pcm.readInt16LE(0));
    const last = Math.abs(pcm.readInt16LE(pcm.length - 2));
    expect(first).toBeLessThanOrEqual(2);
    expect(last).toBeLessThanOrEqual(2);
    // No sample-to-sample jump anywhere (a click shows up as a jump).
    let maxJump = 0;
    for (let i = 1; i < samples; i += 1) {
      maxJump = Math.max(maxJump, Math.abs(pcm.readInt16LE(i * 2) - pcm.readInt16LE((i - 1) * 2)));
    }
    expect(maxJump).toBeLessThan(0.02 * 32768);
  });
});

describe("wakeCuePcm", () => {
  test("starts with the same 400 ms of silence as the send beep", () => {
    const lead = wakeCuePcm().subarray(0, LEAD_BYTES);
    expect(lead.every((byte) => byte === 0)).toBe(true);
    expect(wakeCuePcm().length).toBeGreaterThan(LEAD_BYTES);
  });

  test("is quieter than the send beep and short, with no hard edges", () => {
    const pcm = wakeCuePcm().subarray(LEAD_BYTES);
    const wake = stats(pcm);
    const send = stats(sendNotes());
    expect(wake.rmsDb).toBeLessThan(send.rmsDb - 3);
    expect(wake.rmsDb).toBeLessThan(-28);
    expect((wake.samples / 24000) * 1000).toBeLessThan(200);
    expect(Math.abs(pcm.readInt16LE(0))).toBeLessThanOrEqual(2);
    expect(Math.abs(pcm.readInt16LE(pcm.length - 2))).toBeLessThanOrEqual(2);
  });
});
