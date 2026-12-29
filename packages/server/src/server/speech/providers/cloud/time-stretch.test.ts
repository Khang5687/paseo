import { describe, expect, test } from "vitest";
import { timeStretchPcm16 } from "./time-stretch.js";

const RATE = 24_000;

function tone(seconds: number, hz: number): Buffer {
  const samples = Math.round(RATE * seconds);
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    pcm.writeInt16LE(Math.round(10_000 * Math.sin((2 * Math.PI * hz * i) / RATE)), i * 2);
  }
  return pcm;
}

function risingZeroCrossingsPerSecond(pcm: Buffer): number {
  let crossings = 0;
  let previous = pcm.readInt16LE(0);
  for (let i = 2; i < pcm.length - 1; i += 2) {
    const sample = pcm.readInt16LE(i);
    if (previous < 0 && sample >= 0) crossings++;
    previous = sample;
  }
  return crossings / (pcm.length / 2 / RATE);
}

describe("timeStretchPcm16", () => {
  test.each([1.17, 1.5])("shortens audio by the factor %s and keeps its pitch", (factor) => {
    const input = tone(2, 220);

    const output = timeStretchPcm16(input, RATE, factor);

    expect(output.length / input.length).toBeCloseTo(1 / factor, 1);
    expect(risingZeroCrossingsPerSecond(output)).toBeCloseTo(220, -1);
  });

  test("lengthens audio when the factor is below 1", () => {
    const input = tone(2, 220);

    const output = timeStretchPcm16(input, RATE, 0.8);

    expect(output.length / input.length).toBeCloseTo(1.25, 1);
    expect(risingZeroCrossingsPerSecond(output)).toBeCloseTo(220, -1);
  });

  test("returns audio shorter than two windows untouched", () => {
    const input = tone(0.05, 220);

    expect(timeStretchPcm16(input, RATE, 1.5)).toBe(input);
  });
});
