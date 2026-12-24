import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GLOW_FRAGMENT } from "./glow.js";

// Draws the street's glow the way a GPU may hand it over: a little past the shape's edge, and with
// the kind a hair off its whole number. Both are larger than real rounding, so every GPU shows it.

const VERTEX = `
attribute vec2 aCorner; uniform float uPast, uKind;
varying vec2 vQ; varying vec3 vC; varying float vT, vA;
void main(){ vQ = aCorner * uPast; vT = uKind; vC = vec3(1.); vA = 1.; gl_Position = vec4(aCorner, 0., 1.); }`;
const SIZE = 64;
/** `end`: where the light runs out, a beam at its top and a cone on the ground. */
const SHAPES = [
  { name: "a beam", kind: 4, end: 1 },
  { name: "a lamp's cone", kind: 5, end: -1 },
];

let gl: WebGL2RenderingContext;
let program: WebGLProgram;

function attachShader(type: number, source: string): void {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("The browser made no shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) ?? "The shader did not compile");
  }
  gl.attachShader(program, shader);
}

/** The light of every pixel as a float, so "not a number" is still there to see. */
function drawGlow({ kind, past }: { kind: number; past: number }): number[] {
  gl.uniform1f(gl.getUniformLocation(program, "uKind"), kind);
  gl.uniform1f(gl.getUniformLocation(program, "uPast"), past);
  gl.uniform1f(gl.getUniformLocation(program, "uTime"), 1);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  const pixels = new Float32Array(SIZE * SIZE * 4);
  gl.readPixels(0, 0, SIZE, SIZE, gl.RGBA, gl.FLOAT, pixels);
  return Array.from({ length: SIZE * SIZE }, (_, index) => pixels[index * 4]);
}

beforeEach(() => {
  const context = document.createElement("canvas").getContext("webgl2");
  if (!context?.getExtension("EXT_color_buffer_float")) throw new Error("No WebGL2 with floats");
  gl = context;
  program = gl.createProgram();
  attachShader(gl.VERTEX_SHADER, VERTEX);
  attachShader(gl.FRAGMENT_SHADER, GLOW_FRAGMENT);
  gl.linkProgram(program);
  gl.useProgram(program);

  const target = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, target);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, SIZE, SIZE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
  gl.viewport(0, 0, SIZE, SIZE);

  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, "aCorner");
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
});

afterEach(() => {
  gl.getExtension("WEBGL_lose_context")?.loseContext();
});

describe("the street's glow", () => {
  // Past the end a GPU gave "not a number" (the dark square) or some light; it depends on the GPU.
  it.each(SHAPES)("leaves the pixels past the end of $name dark", ({ kind, end }) => {
    const past = 1.5;
    const light = drawGlow({ kind, past });
    const beyond = light.filter((_, index) => {
      const height = ((Math.floor(index / SIZE) + 0.5) / SIZE) * 2 - 1;
      return height * past * end > 1;
    });
    expect(beyond.length).toBeGreaterThan(SIZE);
    // A software GPU's pow() of zero is about 1e-30.
    expect(beyond.filter((value) => !(Math.abs(value) < 1e-6))).toEqual([]);
    expect(Math.max(...light)).toBeGreaterThan(0.05);
  });

  it.each(SHAPES)("draws $name whole when its kind arrives a hair off", ({ kind }) => {
    const exact = drawGlow({ kind, past: 1 });
    expect(drawGlow({ kind: kind - 1e-3, past: 1 })).toEqual(exact);
    expect(drawGlow({ kind: kind + 1e-3, past: 1 })).toEqual(exact);
  });
});
