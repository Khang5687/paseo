// The hero shop, three.js way: every mesh and pixel texture is made by this code at start-up.
// Pipeline (the HD-2D / The Last Night recipe on WebGL2): pixel-art textures on simple 3D geometry, many small
// lights computed per pixel, a ray-marched haze pass that shows light shafts, a planar mirror for the wet road,
// then bloom, depth blur and a film grade. One merged mesh carries almost all the art, so draw calls stay low.
// Copied from the board's model-compare page (agent-home demos/paseo/model-compare/three/src/scene.js). The board's
// copy is a function, so the page can make the shop again on a new canvas after the GPU drops the old one, and it
// draws only between resume() and pause(). docs/control-board.md, "Scene (test)".
import * as THREE from "three";
import { buildArt, TPM, AW, AH, rng } from "./art.js";

const ASK = [0.42, 0.24, 1.0]; // #a78bfa, the asking colour on the board, pushed in saturation so the glow stays purple after tone mapping
const DONE = [0.2, 0.83, 0.6]; // #34d399
const QUALITY = {
  low: {
    fps: 30,
    dpr: 1,
    maxPx: 0.45e6,
    maxW: 1280,
    fog: 0,
    fogRes: 0,
    mirror: 0,
    bloom: 3,
    dof: false,
    bump: false,
    rain: 700,
    splash: 80,
    grain: 0.02,
    ca: 0,
  },
  medium: {
    fps: 60,
    dpr: 1.5,
    maxPx: 0.75e6,
    maxW: 1600,
    fog: 9,
    fogRes: 4,
    mirror: 4,
    bloom: 4,
    dof: true,
    bump: false,
    rain: 1500,
    splash: 160,
    grain: 0.035,
    ca: 0,
  },
  high: {
    fps: 60,
    dpr: 2,
    maxPx: 1.5e6,
    maxW: 2048,
    fog: 14,
    fogRes: 2,
    mirror: 2,
    bloom: 5,
    dof: true,
    bump: true,
    rain: 2600,
    splash: 300,
    grain: 0.045,
    ca: 0.0016,
  },
};
export const QUALITY_NAMES = Object.keys(QUALITY);

// hooks: { quality, capMax, onStat(message), onFrame(live) }. Throws when the canvas gives no WebGL2 context.
// oxlint-disable-next-line complexity -- the compare page's scene, kept whole inside one function so the page can make it again.
export function createShop(canvas, hooks) {
  let qName = QUALITY[hooks.quality] ? hooks.quality : "medium";
  let capMax = !!hooks.capMax;
  const post = (m) => hooks.onStat(m);

  /* ---------- renderer ---------- */
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    alpha: false,
    stencil: false,
    powerPreference: "high-performance",
  });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.info.autoReset = false;
  const gl = renderer.getContext();
  let gpuName = "unknown";
  try {
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    gpuName = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  } catch {}
  const HALF =
    renderer.extensions.has("EXT_color_buffer_float") ||
    renderer.extensions.has("EXT_color_buffer_half_float");
  const RT_TYPE = HALF ? THREE.HalfFloatType : THREE.UnsignedByteType;

  /* ---------- art ---------- */
  const ART = buildArt(),
    R = ART.R;
  const mkTex = (c) => {
    const t = new THREE.CanvasTexture(c);
    t.flipY = false;
    t.magFilter = t.minFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.colorSpace = THREE.NoColorSpace;
    return t;
  };
  const texA = mkTex(ART.cA),
    texE = mkTex(ART.cE);

  /* ---------- channels: one number per light group, set each frame (flicker, blink, events) ---------- */
  const CH = {
    one: 0,
    P: 1,
    A: 2,
    S: 3,
    E: 4,
    O: 5,
    blade: 6,
    inLamp: 7,
    screen: 8,
    tv: 9,
    beacon: 10,
    bill: 11,
    parcel: 12,
    vend: 13,
    post: 14,
    warm: 15,
    teal: 16,
    ask: 17,
    billLamp: 18,
    nbSign: 19,
    tower: 20,
    nbWin: 21,
    bokeh: 22,
    glass: 23,
  };
  const NCH = 24;
  const chv = new Float32Array(NCH).fill(1);

  /* ---------- geometry builder: one merged mesh, per-vertex atlas rect, channel and animation ---------- */
  function Builder() {
    return { pos: [], nor: [], uv: [], rect: [], fx: [], piv: [], idx: [], n: 0 };
  }
  const V = {
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    len: (a) => Math.hypot(a[0], a[1], a[2]),
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a, b) => [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ],
    norm: (a) => {
      const l = Math.hypot(a[0], a[1], a[2]) || 1;
      return [a[0] / l, a[1] / l, a[2] / l];
    },
    mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k],
  };
  // s: { t: rect name, world: tile by metres, uv:[u0,v0,u1,v1], ch, an, a1, a2, a3, piv, cut, inside, fg }
  function quad(B, o, u, v, s) {
    const r = R[s.t];
    if (!r) throw new Error("no art " + s.t);
    const n = V.norm(V.cross(u, v));
    let uv = s.uv;
    const tp = s.tpm || TPM;
    if (!uv && s.world) {
      const lu = V.len(u),
        lv = V.len(v),
        uh = V.norm(u),
        vh = V.norm(v),
        ou = (V.dot(o, uh) * tp) / r.w,
        ov = (V.dot(o, vh) * tp) / r.h;
      uv = [ou, ov, ou + (lu * tp) / r.w, ov + (lv * tp) / r.h];
    }
    if (!uv) uv = [0, 0, 1, 1];
    // world tiles keep a positive range so fract() lands inside the tile
    if (s.world) {
      const fu = Math.floor(Math.min(uv[0], uv[2])),
        fv = Math.floor(Math.min(uv[1], uv[3]));
      uv = [uv[0] - fu + 1, uv[1] - fv + 1, uv[2] - fu + 1, uv[3] - fv + 1];
    }
    const flags =
      (s.cut ? 1 : 0) + (s.inside ? 2 : 0) + (s.fg ? 4 : 0) + (s.world || s.tile ? 8 : 0);
    const corners = [o, V.add(o, u), V.add(V.add(o, u), v), V.add(o, v)],
      cuv = [
        [uv[0], uv[1]],
        [uv[2], uv[1]],
        [uv[2], uv[3]],
        [uv[0], uv[3]],
      ];
    const piv = s.piv || [0, 0, 0];
    for (let i = 0; i < 4; i++) {
      B.pos.push(...corners[i]);
      B.nor.push(...n);
      B.uv.push(...cuv[i]);
      B.rect.push(r.x / AW, r.y / AH, r.w / AW, r.h / AH);
      B.fx.push((s.ch || 0) + 64 * flags, s.an || 0, s.a1 || 0, s.a2 || 0);
      B.piv.push(piv[0], piv[1], piv[2], s.a3 || 0);
    }
    B.idx.push(B.n, B.n + 1, B.n + 2, B.n, B.n + 2, B.n + 3);
    B.n += 4;
  }
  // axis box; f: one spec or {px,nx,py,ny,pz,nz} (null skips a face)
  function box(B, x0, y0, z0, x1, y1, z1, f) {
    const dx = x1 - x0,
      dy = y1 - y0,
      dz = z1 - z0,
      g = (k) => (f.t ? f : f[k]);
    if (g("pz")) quad(B, [x0, y0, z1], [dx, 0, 0], [0, dy, 0], g("pz"));
    if (g("nz")) quad(B, [x1, y0, z0], [-dx, 0, 0], [0, dy, 0], g("nz"));
    if (g("px")) quad(B, [x1, y0, z1], [0, 0, -dz], [0, dy, 0], g("px"));
    if (g("nx")) quad(B, [x0, y0, z0], [0, 0, dz], [0, dy, 0], g("nx"));
    if (g("py")) quad(B, [x0, y1, z1], [dx, 0, 0], [0, 0, -dz], g("py"));
    if (g("ny")) quad(B, [x0, y0, z0], [dx, 0, 0], [0, 0, dz], g("ny"));
  }
  function prism(B, cx, cz, r, y0, y1, sides, s, top) {
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2,
        a1 = ((i + 1) / sides) * Math.PI * 2;
      const p0 = [cx + Math.cos(a0) * r, y0, cz + Math.sin(a0) * r],
        p1 = [cx + Math.cos(a1) * r, y0, cz + Math.sin(a1) * r];
      quad(B, p1, V.sub(p0, p1), [0, y1 - y0, 0], s);
    }
    if (top)
      for (let i = 0; i < sides; i++) {
        const a0 = (i / sides) * Math.PI * 2,
          a1 = ((i + 1) / sides) * Math.PI * 2;
        const c = [cx, y1, cz],
          p0 = [cx + Math.cos(a0) * r, y1, cz + Math.sin(a0) * r],
          p1 = [cx + Math.cos(a1) * r, y1, cz + Math.sin(a1) * r];
        quad(B, c, V.sub(p1, c), V.sub(p0, p1), top);
      }
  }
  // a wall in the z plane with rectangular holes (the holes share rows)
  function wallHoles(B, x0, x1, y0, y1, z, holes, s) {
    const ys = [...new Set([y0, y1, ...holes.flatMap((h) => [h[1], h[3]])])]
      .filter((y) => y >= y0 && y <= y1)
      .sort((a, b) => a - b);
    for (let i = 0; i < ys.length - 1; i++) {
      const ya = ys[i],
        yb = ys[i + 1],
        hs = holes.filter((h) => h[1] < yb - 1e-6 && h[3] > ya + 1e-6).sort((a, b) => a[0] - b[0]);
      let x = x0;
      for (const h of hs) {
        if (h[0] > x) quad(B, [x, ya, z], [h[0] - x, 0, 0], [0, yb - ya, 0], s);
        x = Math.max(x, h[2]);
      }
      if (x < x1) quad(B, [x, ya, z], [x1 - x, 0, 0], [0, yb - ya, 0], s);
    }
  }
  // a thin hanging cable: ribbon segments along a sagging curve
  function cable(B, a, b, sag, w, s, seg = 10) {
    for (let i = 0; i < seg; i++) {
      const t0 = i / seg,
        t1 = (i + 1) / seg,
        p = (t) => [
          a[0] + (b[0] - a[0]) * t,
          a[1] + (b[1] - a[1]) * t - Math.sin(Math.PI * t) * sag,
          a[2] + (b[2] - a[2]) * t,
        ];
      const p0 = p(t0),
        p1 = p(t1);
      quad(B, V.add(p0, [0, -w / 2, 0]), V.sub(p1, p0), [0, w, 0], s);
      quad(B, V.add(p0, [0, 0, -w / 2]), V.sub(p1, p0), [0, 0, w], s);
    }
  }

  /* ---------- the model ---------- */
  const W = Builder(),
    FG = Builder();
  const conc = { t: "conc", world: true },
    side = { t: "concSide", world: true },
    nb = { t: "nbWall", world: true },
    dark = { t: "darkMetal", world: true },
    metal = { t: "metal", world: true },
    blk = { t: "black" };
  const IN = (s) => Object.assign({}, s, { inside: true });
  const winCx = [-3.1, -1.05, 1.05, 3.1],
    winRows = [5.6, 9.6],
    WW = 1.25,
    WH = 1.625;
  // shop front, ground floor: left wall strip, glass 7 m, a pier, the door 1.2 m, edge
  const GL0 = -3.9,
    GL1 = 3.1,
    GY0 = 0.3,
    GY1 = 3.3,
    DR0 = 3.25,
    DR1 = 4.45,
    DOORH = 2.4;
  {
    const holes = [
      [GL0, GY0, GL1, GY1],
      [DR0, 0, DR1, DOORH],
    ];
    for (const y of winRows)
      for (const cx of winCx) holes.push([cx - WW / 2, y, cx + WW / 2, y + WH]);
    wallHoles(W, -4.5, 4.5, 0, 12, 0, holes, conc);
    // side walls, back, roof
    quad(W, [-4.5, 0, -7], [0, 0, 7], [0, 12, 0], side);
    quad(W, [4.5, 0, 0], [0, 0, -7], [0, 12, 0], side);
    quad(W, [-4.5, 12, 0], [9, 0, 0], [0, 0, -7], { t: "roof", world: true });
    // parapet
    box(W, -4.5, 12, -7, 4.5, 12.45, -6.8, conc);
    box(W, -4.5, 12, -0.2, 4.5, 12.45, 0.05, conc);
    box(W, -4.5, 12, -7, -4.3, 12.45, 0, conc);
    box(W, 4.3, 12, -7, 4.5, 12.45, 0, conc);
    box(W, -4.55, 12.4, -7.05, 4.55, 12.5, 0.1, { t: "metal", world: true });
    // a ledge between floors
    for (const y of [4, 8]) box(W, -4.55, y - 0.12, 0, 4.55, y, 0.14, conc);
    // upper windows: recess, back plate with the room, sill
    const lit = {
      "0,0": "winBlind",
      "0,2": "winPlant",
      "0,3": "winShadow",
      "1,1": "winTV",
      "1,3": "winCurtain",
    };
    const chOf = {
      winBlind: CH.warm,
      winPlant: CH.teal,
      winShadow: CH.warm,
      winTV: CH.tv,
      winCurtain: CH.warm,
    };
    winRows.forEach((y, ri) =>
      winCx.forEach((cx, ci) => {
        const x0 = cx - WW / 2,
          x1 = cx + WW / 2,
          d = -0.28,
          name = lit[ri + "," + ci] || "winDark";
        quad(W, [x0, y, d], [WW, 0, 0], [0, WH, 0], { t: name, ch: chOf[name] || 0 });
        quad(W, [x0, y, 0], [0, 0, d], [0, WH, 0], side);
        quad(W, [x1, y, d], [0, 0, -d], [0, WH, 0], side);
        quad(W, [x0, y + WH, d], [WW, 0, 0], [0, 0, -d], side);
        quad(W, [x0, y, 0], [WW, 0, 0], [0, 0, d], side);
        box(W, x0 - 0.08, y - 0.1, 0, x1 + 0.08, y, 0.16, { t: "metal", world: true });
        if (name === "winShadow")
          quad(W, [cx - 0.25, y + 0.05, d + 0.04], [0.5, 0, 0], [0, 1.12, 0], {
            t: "shadowMan",
            cut: true,
            an: 6,
            a1: 0.35,
            a2: 0.32,
          });
      }),
    );
    // shop: lit room behind the glass
    const ry0 = 0,
      ry1 = 3.9,
      rz = -6.2;
    quad(W, [-4.3, ry0, rz], [8.6, 0, 0], [0, ry1, 0], IN({ t: "inWall", world: true }));
    quad(W, [-4.3, ry0, 0], [0, 0, rz], [0, ry1, 0], IN({ t: "inWall", world: true }));
    quad(W, [4.3, ry0, rz], [0, 0, -rz], [0, ry1, 0], IN({ t: "inWall", world: true }));
    quad(W, [-4.3, 0.01, 0], [8.6, 0, 0], [0, 0, rz], IN({ t: "inFloor", world: true }));
    quad(W, [-4.3, ry1, rz], [8.6, 0, 0], [0, 0, -rz], IN({ t: "inCeil", world: true }));
    quad(W, [-3, 1.15, rz + 0.06], [6, 0, 0], [0, 1.75, 0], IN({ t: "shelf" }));
    box(W, -3.05, 1.1, rz, 3.05, 1.15, rz + 0.35, IN({ t: "wood", world: true }));
    box(W, -3.0, 0, -4.6, 2.2, 1.1, -4.0, {
      pz: IN({ t: "counter" }),
      py: IN({ t: "wood", world: true }),
      px: IN({ t: "wood", world: true }),
      nx: IN({ t: "wood", world: true }),
    });
    box(W, -3.05, 1.1, -4.65, 2.25, 1.16, -3.9, IN({ t: "wood", world: true }));
    for (const x of [-2.4, -1.3, -0.2, 0.9]) {
      box(W, x - 0.03, 0, -3.63, x + 0.03, 0.72, -3.57, IN(metal));
      box(W, x - 0.2, 0.72, -3.8, x + 0.2, 0.8, -3.4, IN({ t: "seat", world: true }));
      box(W, x - 0.16, 0.0, -3.76, x + 0.16, 0.03, -3.44, IN(metal));
    }
    // people inside: worker behind the counter (wipes, 4 frames), customer on a stool (breathes, 2 frames)
    quad(
      W,
      [0.15, 0.42, -5.05],
      [1, 0, 0],
      [0, 1.75, 0],
      IN({ t: "worker", uv: [0, 0, 0.25, 1], cut: true, an: 4, a1: 3, a3: 4 }),
    );
    quad(
      W,
      [-1.8, 0.42, -3.62],
      [1, 0, 0],
      [0, 1.75, 0],
      IN({ t: "customer", uv: [0, 0, 0.5, 1], cut: true, an: 4, a1: 0.8, a3: 2 }),
    );
    // hanging lamps, screen, ceiling fan
    for (const x of [-1.5, 1.4]) {
      box(W, x - 0.01, 3.2, -3.61, x + 0.01, 3.9, -3.59, IN(blk));
      box(W, x - 0.25, 2.9, -3.85, x + 0.25, 3.2, -3.35, IN({ t: "lampShade" }));
    }
    box(W, -2.9, 2.2, -4.56, -1.2, 3.15, -4.5, {
      pz: IN({ t: "screen", tile: true, ch: CH.screen, an: 7, a1: 0.3 }),
      nz: IN(blk),
      px: IN(blk),
      nx: IN(blk),
      py: IN(blk),
      ny: IN(blk),
    });
    for (const x of [-2.7, -1.4]) box(W, x - 0.01, 3.15, -4.54, x + 0.01, 3.9, -4.52, IN(blk));
    box(W, -0.06, 3.55, -2.26, 0.06, 3.9, -2.14, IN(blk));
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2,
        c = Math.cos(a),
        s = Math.sin(a),
        sp = { t: "darkMetal", inside: true, an: 2, a1: 2.6, piv: [0, 3.6, -2.2] };
      const p0 = [c * 0.08, 3.58, -2.2 + s * 0.08],
        u = [c * 0.85, 0, s * 0.85],
        w = [-s * 0.16, 0, c * 0.16];
      quad(W, V.sub(p0, V.mul(w, 0.5)), u, w, sp);
    }
    // glass mullions and the door frame, riser under the glass
    box(W, GL0, 0, -0.05, GL1, GY0, 0.04, conc);
    for (const x of [-1.6, 0.8]) box(W, x - 0.04, GY0, -0.05, x + 0.04, GY1, 0.03, dark);
    box(W, GL0, 2.52, -0.05, GL1, 2.58, 0.03, dark);
    box(W, GL0, GY0 - 0.04, -0.05, GL1, GY0, 0.05, dark);
    box(W, GL0, GY1, -0.05, GL1, GY1 + 0.05, 0.05, dark);
    quad(W, [DR0, 0, -0.02], [DR1 - DR0, 0, 0], [0, DOORH, 0], { t: "door", cut: true });
    // reveal faces of the openings
    quad(W, [GL0, GY0, 0], [0, 0, -0.06], [0, GY1 - GY0, 0], side);
    quad(W, [GL1, GY0, -0.06], [0, 0, 0.06], [0, GY1 - GY0, 0], side);
    // left strip poster
    quad(W, [-4.42, 0.9, 0.01], [0.48, 0, 0], [0, 0.72, 0], { t: "poster0", cut: true });
    // awning: striped cloth sagging between two arms, a valance edge
    const AX0 = -4.4,
      AX1 = 3.2,
      AZ = 1.35,
      NS = 10,
      NR = 3,
      ay = (s, r) => 3.68 - r * 0.62 - Math.sin(Math.PI * s) * 0.14 * r;
    for (let i = 0; i < NS; i++)
      for (let j = 0; j < NR; j++) {
        const s0 = i / NS,
          s1 = (i + 1) / NS,
          r0 = j / NR,
          r1 = (j + 1) / NR,
          x0 = AX0 + (AX1 - AX0) * s0,
          x1 = AX0 + (AX1 - AX0) * s1;
        const p00 = [x0, ay(s0, r0), r0 * AZ],
          p10 = [x1, ay(s1, r0), r0 * AZ],
          p01 = [x0, ay(s0, r1), r1 * AZ];
        const u = V.sub(p10, p00),
          v = V.sub(p01, p00);
        const cu = x0 - AX0,
          cv = r0 * 1.5;
        quad(W, p00, u, v, {
          t: "awning",
          world: true,
          uv: [(cu * TPM) / 16, (cv * TPM) / 16, ((x1 - AX0) * TPM) / 16, (r1 * 1.5 * TPM) / 16],
        });
      }
    for (let i = 0; i < NS; i++) {
      const s0 = i / NS,
        s1 = (i + 1) / NS,
        x0 = AX0 + (AX1 - AX0) * s0,
        x1 = AX0 + (AX1 - AX0) * s1;
      quad(W, [x0, ay(s0, 1) - 0.25, AZ], [x1 - x0, ay(s1, 1) - ay(s0, 1), 0], [0, 0.25, 0], {
        t: "awningEdge",
        world: true,
        cut: true,
        uv: [((x0 - AX0) * TPM) / 16, 0, ((x1 - AX0) * TPM) / 16, 0.999],
      });
    }
    for (const x of [AX0 + 0.1, AX1 - 0.1])
      cable(W, [x, 3.7, 0.02], [x, 3.0, AZ], -0.05, 0.04, blk, 3);
    // neon PASEO on a dark board, each letter on its own channel (E flickers)
    box(W, -2.55, 4.18, 0.05, 2.55, 5.18, 0.16, {
      pz: { t: "neonBoard" },
      py: dark,
      ny: dark,
      px: dark,
      nx: dark,
    });
    "PASEO".split("").forEach((c, i) =>
      quad(W, [-2.2 + i * 0.9, 4.18, 0.2], [0.75, 0, 0], [0, 1.0, 0], {
        t: "neon" + c,
        cut: true,
        ch: CH[c],
      }),
    );
    for (const x of [-2.2, 2.2]) box(W, x - 0.03, 4.3, 0, x + 0.03, 4.36, 0.2, blk);
    // blade sign 24H, turned toward the street
    {
      const c = [-4.35, 4.6, 0.75],
        hw = 0.4,
        a = 0.9,
        u = [Math.sin(a) * 2 * hw, 0, -Math.cos(a) * 2 * hw * -1];
      const o = [c[0] - u[0] / 2, c[1], c[2] - u[2] / 2];
      quad(W, o, u, [0, 4, 0], { t: "blade", ch: CH.blade });
      quad(W, V.add(o, u), V.mul(u, -1), [0, 4, 0], { t: "blade", ch: CH.blade });
      box(W, -4.5, 5.0, 0, -4.2, 5.06, 0.6, blk);
      box(W, -4.5, 8.2, 0, -4.2, 8.26, 0.6, blk);
    }
    // air conditioners with turning fans
    for (const [cx, y] of [
      [3.1, 4.9],
      [-3.1, 8.95],
    ]) {
      box(W, cx - 0.45, y, 0, cx + 0.45, y + 0.56, 0.5, {
        pz: { t: "acFront" },
        py: metal,
        px: metal,
        nx: metal,
        ny: metal,
      });
      const fc = [cx - 0.45 + ((0.28 * 0.9) / 0.5) * 0.5 + 0.03, y + 0.28, 0.51];
      quad(W, [fc[0] - 0.22, fc[1] - 0.22, fc[2]], [0.44, 0, 0], [0, 0.44, 0], {
        t: "acFan",
        cut: true,
        an: 1,
        a1: 7,
        piv: fc,
      });
      box(W, cx - 0.3, y - 0.12, 0.05, cx - 0.26, y, 0.45, blk);
      box(W, cx + 0.26, y - 0.12, 0.05, cx + 0.3, y, 0.45, blk);
    }
    // balcony on the third floor: slab, rail, plant, laundry that swings
    {
      const x0 = 0.15,
        x1 = 1.95,
        y = 9.35,
        d = 0.95;
      box(W, x0, y - 0.15, 0, x1, y, d, conc);
      quad(W, [x0, y, d], [x1 - x0, 0, 0], [0, 0.95, 0], { t: "rail", world: true, cut: true });
      quad(W, [x0, y, 0], [0, 0, d], [0, 0.95, 0], { t: "rail", world: true, cut: true });
      quad(W, [x1, y, d], [0, 0, -d], [0, 0.95, 0], { t: "rail", world: true, cut: true });
      quad(W, [1.25, y, 0.45], [0.75, 0, 0], [0, 0.95, 0], { t: "plant", cut: true });
      cable(W, [x0, 10.55, 0.75], [x1, 10.55, 0.75], 0.06, 0.02, blk, 6);
      [
        ["shirt", 0.3, 0.62, 0.75],
        ["towel", 0.85, 0.5, 0.88],
        ["pants", 1.25, 0.56, 1.0],
      ].forEach(([t, x, w, h], k) =>
        quad(W, [x0 + x, 10.53 - h, 0.75], [w, 0, 0], [0, h, 0], {
          t,
          cut: true,
          an: 3,
          a1: 1.6 + k * 0.3,
          a2: k * 2.1,
          piv: [0, 10.53, 0],
        }),
      );
    }
    // wall dressing: pipes, cable bundles, box, vent, posters, tag
    box(W, 4.18, 0, 0.02, 4.3, 12.3, 0.14, metal);
    box(W, 4.34, 3.4, 0.02, 4.44, 12.3, 0.12, { t: "rust", world: true });
    box(W, -4.66, 0, -2.06, -4.54, 12.3, -1.94, metal);
    box(W, 3.9, 7.4, 0.02, 4.3, 7.5, 0.14, metal);
    for (let k = 0; k < 3; k++)
      cable(
        W,
        [-4.5, 3.92 - k * 0.04, 0.12 + k * 0.03],
        [4.5, 3.9 - k * 0.05, 0.12 + k * 0.03],
        0.16 + k * 0.05,
        0.035,
        blk,
        12,
      );
    for (const x of [-4.4, 0, 4.4]) box(W, x - 0.04, 3.75, 0, x + 0.04, 3.98, 0.18, blk);
    for (let k = 0; k < 3; k++)
      cable(
        W,
        [-4.56, 7.6 - k * 0.05, 0],
        [-4.56, 7.4 - k * 0.04, -7],
        0.4 + k * 0.1,
        0.04,
        blk,
        10,
      );
    quad(W, [-4.56, 1.1, -0.9], [0, 0, -0.62], [0, 0.88, 0], { t: "elec" });
    box(W, -4.62, 1.1, -1.55, -4.5, 1.98, -0.9, {
      px: null,
      nx: { t: "elec" },
      py: metal,
      pz: metal,
      nz: metal,
      ny: metal,
    });
    quad(W, [-4.56, 2.3, -2.4], [0, 0, -0.75], [0, 0.5, 0], { t: "vent" });
    quad(W, [-4.56, 0.8, -3.0], [0, 0, -0.62], [0, 0.93, 0], { t: "poster1", cut: true });
    quad(W, [-4.56, 0.9, -3.75], [0, 0, -0.62], [0, 0.93, 0], { t: "poster2", cut: true });
    quad(W, [-4.56, 1.5, -4.5], [0, 0, -0.62], [0, 0.93, 0], { t: "poster3", cut: true });
    quad(W, [-4.56, 0.2, -4.6], [0, 0, -2.5], [0, 0.88, 0], { t: "tag", cut: true });
    // roof: water tank on legs, antennas, beacon, billboard with a frame
    for (const [x, z] of [
      [2.2, -3.4],
      [3.4, -3.4],
      [2.2, -4.6],
      [3.4, -4.6],
    ])
      box(W, x - 0.05, 12, z - 0.05, x + 0.05, 13.3, z + 0.05, { t: "rust", world: true });
    prism(W, 2.8, -4, 0.85, 13.3, 14.8, 10, { t: "tank", world: true }, { t: "roof", world: true });
    for (const [x, z, h] of [
      [-3.6, -1.6, 3.6],
      [-0.6, -6.0, 2.6],
    ]) {
      box(W, x - 0.03, 12, z - 0.03, x + 0.03, 12 + h, z + 0.03, metal);
      for (let k = 0; k < 4; k++)
        box(
          W,
          x - 0.5 + k * 0.08,
          12 + h - 0.3 - k * 0.35,
          z - 0.015,
          x + 0.5 - k * 0.08,
          12 + h - 0.27 - k * 0.35,
          z + 0.015,
          metal,
        );
    }
    box(W, -3.66, 15.6, -1.66, -3.54, 15.72, -1.54, { t: "white", ch: CH.beacon });
    // stair hut with a bulb over its door: the light that shows the roof, the tank and the antennas
    box(W, 1.6, 12, -6.9, 3.9, 14.3, -5.4, { t: "concSide", world: true });
    box(W, 1.5, 14.3, -7.0, 4.0, 14.42, -5.3, metal);
    quad(W, [2.3, 12, -5.38], [0.9, 0, 0], [0, 2.0, 0], { t: "shutter" });
    box(W, 2.65, 14.05, -5.4, 2.85, 14.15, -5.25, { t: "white", ch: CH.inLamp });
    quad(W, [-3.4, 13.1, -3.0], [4.8, 0, 0], [0, 1.8, 0], { t: "bill", ch: CH.bill });
    box(W, -3.5, 13.0, -3.12, 1.5, 13.1, -3.02, metal);
    box(W, -3.5, 14.9, -3.12, 1.5, 15.0, -3.02, metal);
    box(W, -3.5, 13.0, -3.12, -3.4, 15.0, -3.02, metal);
    box(W, 1.4, 13.0, -3.12, 1.5, 15.0, -3.02, metal);
    for (const x of [-3.0, 1.0]) {
      box(W, x - 0.05, 12, -3.2, x + 0.05, 13.0, -3.1, metal);
      box(W, x - 0.04, 12, -3.9, x + 0.04, 13.0, -3.8, metal);
      box(W, x - 0.03, 12.2, -3.85, x + 0.03, 12.95, -3.12, metal);
    }
    for (let k = 0; k < 6; k++) {
      const x = -3.0 + k * 0.8;
      box(W, x - 0.02, 15.0, -3.1, x + 0.02, 15.0 + 0.04, -2.6, blk);
      box(W, x - 0.1, 15.0, -2.66, x + 0.1, 15.08, -2.5, metal);
    }
    // a cable run from the roof antenna out of the frame (the skyline wires of the stills)
    cable(W, [-3.6, 15.2, -1.6], [-16, 13.5, 6], 0.8, 0.04, blk, 14);
    cable(W, [-3.6, 14.9, -1.6], [10, 12.5, 9], 1.2, 0.04, blk, 14);
    cable(W, [-0.6, 14.4, -6], [-20, 12, -10], 0.6, 0.04, blk, 12);
  }
  /* ---------- the street ---------- */
  const PAVE_Y = 0.15;
  {
    // kerbs: the street is drawn by its own shader; kerb faces and the far pavement edge are geometry
    box(W, -40, 0, 2.92, 40, PAVE_Y, 3.08, {
      pz: { t: "concSide", world: true },
      py: { t: "metal", world: true },
    });
    box(W, -40, 0, 6.92, 40, PAVE_Y, 7.08, {
      nz: { t: "concSide", world: true },
      py: { t: "metal", world: true },
    });
    // lamp post at the alley mouth: pole, arm, head
    box(W, -6.26, 0, 2.54, -6.14, 6.3, 2.66, dark);
    box(W, -6.26, 6.2, 2.56, -5.1, 6.28, 2.64, dark);
    box(W, -5.55, 6.02, 2.42, -5.05, 6.2, 2.78, {
      py: dark,
      pz: dark,
      nz: dark,
      px: dark,
      nx: dark,
      ny: { t: "white", ch: CH.post },
    });
    // vending machine, bin, bike, parcel
    box(W, 5.0, 0, 0.05, 5.9, 1.85, 0.8, {
      pz: { t: "vend", ch: CH.vend },
      py: metal,
      px: metal,
      nx: metal,
    });
    box(W, -5.75, PAVE_Y, 0.25, -5.2, 1.0, 0.8, {
      pz: { t: "bin" },
      py: dark,
      px: { t: "bin" },
      nx: { t: "bin" },
    });
    quad(W, [-3.3, PAVE_Y, 2.55], [1.75, 0, 0], [0, 1.12, 0], { t: "bike", cut: true });
    box(W, 4.5, PAVE_Y, 0.15, 4.95, PAVE_Y + 0.32, 0.5, { t: "parcel", ch: CH.parcel });
    box(W, 4.55, PAVE_Y + 0.32, 0.2, 4.85, PAVE_Y + 0.5, 0.45, { t: "parcel", ch: CH.parcel });
    // the person outside, under an umbrella (raises a hand when something asks)
    quad(W, [1.6, PAVE_Y, 1.75], [1.5, 0, 0], [0, 2.25, 0], {
      t: "umbrella",
      uv: [0, 0, 0.5, 1],
      cut: true,
      an: 5,
    });
    // neighbours: a two-floor shop across the alley, a closed shop on the right, taller blocks behind
    quad(W, [-20, 0, -0.5], [13, 0, 0], [0, 8, 0], { t: "nbWin", world: true, ch: CH.nbWin });
    quad(W, [-7, 0, -0.5], [0, 0, -7.5], [0, 8, 0], nb);
    quad(W, [-11.5, 0, -0.45], [4, 0, 0], [0, 2.6, 0], { t: "shutter", ch: CH.nbSign });
    quad(W, [-20, 8, -0.5], [13, 0, 0], [0, 0, -8], { t: "roof", world: true });
    quad(W, [-7, 0, -8], [2.5, 0, 0], [0, 8, 0], nb);
    quad(W, [4.5, 0, -0.2], [14, 0, 0], [0, 9.5, 0], { t: "nbWin", world: true, ch: CH.nbWin });
    quad(W, [6.2, 0, -0.15], [4, 0, 0], [0, 2.6, 0], { t: "shutter", ch: CH.nbSign });
    quad(W, [4.5, 9.5, -0.2], [14, 0, 0], [0, 0, -8], { t: "roof", world: true });
    for (const [x0, x1, h, z] of [
      [-34, -20, 22, -2],
      [18.5, 30, 17, -1],
      [-14, 1, 19, -30],
      [7, 17, 24, -38],
    ]) {
      quad(W, [x0, 0, z], [x1 - x0, 0, 0], [0, h, 0], { t: "nbWin", world: true, ch: CH.nbWin });
    }
    // far towers in the haze
    const q = rng(77);
    for (let i = 0; i < 16; i++) {
      const x = -110 + i * 14 + q() * 6,
        z = -75 - q() * 90,
        w = 8 + q() * 12,
        h = 35 + q() * 80;
      const tw = { t: "tower", world: true, tpm: 3, ch: CH.tower };
      box(W, x, 0, z - w * 0.6, x + w, h, z, { pz: tw, px: tw, nx: tw });
    }
  }
  /* ---------- a string of warm bulbs over the street (the hanging bulbs of the stills) ---------- */
  const BULBS = [];
  {
    const a = [-7, 7.4, 0.3],
      b = [11, 8.3, 7.6],
      sag = 1.25,
      p = (t) => [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t - Math.sin(Math.PI * t) * sag,
        a[2] + (b[2] - a[2]) * t,
      ];
    cable(W, a, b, sag, 0.03, blk, 18);
    for (let i = 1; i < 11; i++) {
      const c = p(i / 11);
      BULBS.push(c);
      box(W, c[0] - 0.06, c[1] - 0.2, c[2] - 0.06, c[0] + 0.06, c[1] - 0.08, c[2] + 0.06, {
        t: "white",
        ch: CH.inLamp,
      });
      box(W, c[0] - 0.005, c[1] - 0.08, c[2] - 0.005, c[0] + 0.005, c[1], c[2] + 0.005, blk);
    }
  }
  /* ---------- close foreground (moves with the camera, blurred by depth) ---------- */
  // a balcony ledge the camera stands behind: the rail's posts stand on it and it runs off the bottom edge
  quad(FG, [-3.2, -7, 0.02], [7.2, 0, 0], [0, 5.95, 0], { t: "white", fg: true });
  quad(FG, [-2.6, -1.1, 0], [3.4, 0, 0], [0, 1.4, 0], {
    t: "fgRail",
    cut: true,
    fg: true,
    world: false,
  });
  quad(FG, [-2.9, -1.3, 0.05], [1.9, 0, 0], [0, 1.9, 0], { t: "fgPlant", cut: true, fg: true });
  quad(FG, [1.6, -1.3, -0.1], [1.4, 0, 0], [0, 1.2, 0], {
    t: "fgPlant",
    cut: true,
    fg: true,
    uv: [1, 0, 0, 1],
  });

  function toGeo(B) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(B.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(B.nor, 3));
    g.setAttribute("aUv", new THREE.Float32BufferAttribute(B.uv, 2));
    g.setAttribute("aRect", new THREE.Float32BufferAttribute(B.rect, 4));
    g.setAttribute("aFx", new THREE.Float32BufferAttribute(B.fx, 4));
    g.setAttribute("aPiv", new THREE.Float32BufferAttribute(B.piv, 4));
    g.setIndex(
      B.n > 65535
        ? new THREE.Uint32BufferAttribute(B.idx, 1)
        : new THREE.Uint16BufferAttribute(B.idx, 1),
    );
    g.computeBoundingSphere();
    return g;
  }

  /* ---------- lights ---------- */
  const NL = 16;
  // zone: 1 street, 2 inside, 3 both; spot: [dir, cos]; vol: shows in the haze
  const LIGHTS = [
    { p: [0, 4.7, 0.9], r: 8, c: [1.0, 0.2, 0.62], k: 2.6, zone: 1, ch: CH.A, vol: 1 },
    {
      p: [-5.3, 6.0, 2.6],
      r: 9.5,
      c: [0.55, 0.75, 1.0],
      k: 4.0,
      zone: 1,
      ch: CH.post,
      spot: [[0.04, -1, 0.0], 0.82],
      vol: 1,
    },
    { p: [-2.0, 1.7, 0.6], r: 6, c: [1.0, 0.6, 0.28], k: 2.1, zone: 1, ch: CH.inLamp },
    { p: [1.7, 1.7, 0.6], r: 6, c: [1.0, 0.6, 0.28], k: 2.1, zone: 1, ch: CH.inLamp },
    { p: [5.45, 1.1, 1.3], r: 3.6, c: [0.45, 0.85, 1.0], k: 1.4, zone: 1, ch: CH.vend, vol: 1 },
    { p: [-4.1, 6.6, 1.2], r: 4.5, c: [1.0, 0.42, 0.12], k: 1.8, zone: 1, ch: CH.blade, vol: 1 },
    { p: [-3.6, 15.9, -1.6], r: 6, c: [1.0, 0.08, 0.05], k: 2.5, zone: 1, ch: CH.beacon, vol: 1 },
    {
      p: [-1.0, 15.4, -2.4],
      r: 6,
      c: [1.0, 0.85, 0.65],
      k: 0.35,
      zone: 1,
      ch: CH.billLamp,
      vol: 1,
    },
    { p: [2.75, 13.9, -4.9], r: 6.5, c: [1.0, 0.68, 0.36], k: 1.6, zone: 1, ch: CH.inLamp, vol: 1 },
    { p: [1.05, 6.4, 0.6], r: 3.2, c: [0.3, 0.9, 0.85], k: 0.9, zone: 1, ch: CH.teal },
    { p: [-1.05, 10.4, 0.6], r: 3.2, c: [0.35, 0.6, 1.0], k: 1.0, zone: 1, ch: CH.tv },
    { p: [-1.5, 2.75, -3.6], r: 5.5, c: [1.0, 0.62, 0.3], k: 3.6, zone: 2, ch: CH.inLamp },
    { p: [1.4, 2.75, -3.6], r: 5.5, c: [1.0, 0.62, 0.3], k: 3.6, zone: 2, ch: CH.inLamp },
    { p: [-2.0, 2.6, -4.2], r: 3.0, c: [0.2, 0.85, 0.95], k: 1.2, zone: 2, ch: CH.screen },
    { p: [0, 14, 0.8], r: 14, c: ASK, k: 2.4, zone: 1, ch: CH.ask, vol: 1 },
    { p: [4.7, 0.6, 0.9], r: 3.0, c: DONE, k: 2.2, zone: 1, ch: CH.parcel, vol: 1 },
  ];
  const uLP = new Float32Array(NL * 4),
    uLC = new Float32Array(NL * 4),
    uLD = new Float32Array(NL * 4);
  function uploadLights() {
    LIGHTS.forEach((L, i) => {
      const k = L.k * chv[L.ch];
      uLP.set([L.p[0], L.p[1], L.p[2], L.r], i * 4);
      uLC.set([L.c[0] * k, L.c[1] * k, L.c[2] * k, L.zone + (L.vol ? 4 : 0)], i * 4);
      if (L.spot) {
        const d = V.norm(L.spot[0]);
        uLD.set([d[0], d[1], d[2], L.spot[1]], i * 4);
      } else uLD.set([0, -1, 0, -2], i * 4);
    });
  }

  /* ---------- shared GLSL ---------- */
  const LIGHT_GLSL = `
uniform vec4 uLP[${NL}], uLC[${NL}], uLD[${NL}];
uniform vec3 uAmbTop, uAmbBot, uKey; uniform float uFlash;
vec3 lightAt(vec3 p, vec3 n, float zone){
  vec3 c = mix(uAmbBot, uAmbTop, n.y * .5 + .5);
  for (int i = 0; i < ${NL}; i++) {
    float z = mod(uLC[i].w, 4.);
    if (mod(floor(z / zone), 2.) < .5) continue;
    vec3 d = uLP[i].xyz - p; float r = length(d); float R = uLP[i].w;
    if (r > R) continue;
    vec3 l = d / r; float att = 1. - r / R; att *= att;
    float nd = max(dot(n, l), 0.) * .85 + .15 * max(dot(n, l) + .5, 0.);
    if (uLD[i].w > -1.5) att *= smoothstep(uLD[i].w, uLD[i].w + .1, dot(-l, uLD[i].xyz)) * 1.6 + .04;
    c += uLC[i].rgb * att * nd;
  }
  if (zone < 1.5) c += uKey * max(dot(n, vec3(-.45, .55, .7)), 0.);
  c += vec3(.55, .65, 1.) * uFlash * 1.6 * max(dot(n, normalize(vec3(-.55, .75, .35))), 0.) * (zone > 1.5 ? .15 : 1.);
  return c;
}`;

  /* ---------- main material: atlas pixels, per-pixel lights, channels, animation ---------- */
  const sharedU = {
    uTime: { value: 0 },
    uFlash: { value: 0 },
    uWind: { value: 0.2 },
    uAsk: { value: 0 },
    uAmbTop: { value: new THREE.Vector3(0.022, 0.036, 0.055) },
    uKey: { value: new THREE.Vector3(0.05, 0.075, 0.1) },
    uAmbBot: { value: new THREE.Vector3(0.006, 0.007, 0.01) },
    uLP: { value: uLP },
    uLC: { value: uLC },
    uLD: { value: uLD },
    uCh: { value: chv },
    uMatFog: { value: 0 },
    uFogCol: { value: new THREE.Vector3(0.012, 0.03, 0.042) },
    uFogK: { value: 0.03 },
    uBump: { value: 0 },
    uCamPos: { value: new THREE.Vector3() },
  };
  const mainMat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: Object.assign({ tA: { value: texA }, tE: { value: texE } }, sharedU),
    vertexShader: `
attribute vec2 aUv; attribute vec4 aRect, aFx, aPiv;
uniform float uTime, uWind, uAsk; uniform float uCh[${NCH}];
varying vec2 vUv; varying vec4 vRect; varying vec3 vW, vN; varying float vCh, vFlag;
vec3 rotY(vec3 v, float a){ float c = cos(a), s = sin(a); return vec3(c*v.x + s*v.z, v.y, -s*v.x + c*v.z); }
vec3 rotZ(vec3 v, float a){ float c = cos(a), s = sin(a); return vec3(c*v.x - s*v.y, s*v.x + c*v.y, v.z); }
void main(){
  vec3 p = position, n = normal; vec4 rect = aRect; vec2 uv = aUv;
  float an = aFx.y;
  if (an == 1.) { float a = uTime * aFx.z; p = aPiv.xyz + rotZ(p - aPiv.xyz, a); }
  else if (an == 2.) { float a = uTime * aFx.z; p = aPiv.xyz + rotY(p - aPiv.xyz, a); n = rotY(n, a); }
  else if (an == 3.) { float k = max(0., aPiv.y - p.y); float w = sin(uTime * aFx.z + aFx.w) * .5 + .5; p.z += k * (.12 + uWind * .5) * w; p.x += k * .06 * sin(uTime * aFx.z * 1.3 + aFx.w); }
  else if (an == 4.) { float f = mod(floor(uTime * aFx.z), aPiv.w); uv.x += f / aPiv.w; }
  else if (an == 5.) { uv.x += uAsk > .5 ? .5 : 0.; }
  else if (an == 6.) { p.x += sin(uTime * aFx.z) * aFx.w; }
  else if (an == 7.) { uv.y += uTime * aFx.z; }
  float fl = floor(aFx.x / 64.); float ch = aFx.x - fl * 64.;
  vCh = uCh[int(ch)]; vFlag = fl;
  vUv = uv; vRect = rect; vN = n;
  vec4 w = modelMatrix * vec4(p, 1.); vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`,
    fragmentShader: `
precision highp float;
uniform sampler2D tA, tE; uniform float uTime, uMatFog, uFogK, uBump; uniform vec3 uFogCol, uCamPos;
varying vec2 vUv; varying vec4 vRect; varying vec3 vW, vN; varying float vCh, vFlag;
${LIGHT_GLSL}
float lum(vec2 a){ return dot(texture2D(tA, a).rgb, vec3(.3, .59, .11)); }
void main(){
  float F = floor(vFlag + .5);   // the flag is a whole number; interpolation can leave it at 11.9999
  float tiled = mod(floor(F / 8.), 2.);
  vec2 t = tiled > .5 ? fract(vUv) : clamp(vUv, 0., .9999);
  vec2 a = vRect.xy + vec2(t.x * vRect.z, (1. - t.y) * vRect.w);
  vec4 al = texture2D(tA, a);
  if (mod(F, 2.) > .5 && al.a < .5) discard;
  if (mod(floor(F / 4.), 2.) > .5) { gl_FragColor = vec4(vec3(.0015, .002, .003) + al.rgb * .01 + vec3(.05, .06, .09) * uFlash * .3, 1.); return; }
  vec3 n = normalize(vN); if (!gl_FrontFacing) n = -n;
  if (uBump > .5) {
    vec2 e = vec2(1. / ${AW}., 0.);
    float hx = lum(a - e.xy) - lum(a + e.xy), hy = lum(a + e.yx) - lum(a - e.yx);
    vec3 tu = abs(n.y) > .9 ? vec3(1., 0., 0.) : normalize(cross(vec3(0., 1., 0.), n)); vec3 tv = cross(n, tu);
    n = normalize(n + (tu * hx + tv * hy) * 1.6);
  }
  float zone = mod(floor(F / 2.), 2.) > .5 ? 2. : 1.;
  vec3 alb = pow(al.rgb, vec3(2.2));
  vec3 col = alb * lightAt(vW, n, zone);
  col += pow(texture2D(tE, a).rgb, vec3(2.2)) * vCh * 3.2;
  if (uMatFog > .5) { float d = length(vW - uCamPos); col = mix(col, uFogCol, 1. - exp(-d * uFogK)); }
  gl_FragColor = vec4(col, 1.);
}`,
  });
  const mainMesh = new THREE.Mesh(toGeo(W), mainMat);
  mainMesh.frustumCulled = false;
  const fgMesh = new THREE.Mesh(toGeo(FG), mainMat);
  fgMesh.frustumCulled = false;

  /* ---------- the street surface: pavement and wet road, puddles that mirror ---------- */
  const groundMat = new THREE.ShaderMaterial({
    uniforms: Object.assign(
      {
        tMir: { value: null },
        uMirVP: { value: new THREE.Matrix4() },
        uUseMir: { value: 0 },
        uRain: { value: 0.5 },
      },
      sharedU,
    ),
    vertexShader: `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `
precision highp float;
varying vec3 vW; uniform sampler2D tMir; uniform mat4 uMirVP; uniform float uUseMir, uTime, uRain, uMatFog, uFogK; uniform vec3 uFogCol, uCamPos;
${LIGHT_GLSL}
float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
void main(){
  vec2 px = floor(vW.xz * ${TPM}.) / ${TPM}.;           // the street is pixel art too: one colour per texel
  bool pave = (vW.z < 3. || vW.z > 7.);
  vec3 base; float grout = 0.;
  if (pave) { vec2 g = fract(px / .5); grout = step(g.x, .07) + step(g.y, .07); base = vec3(.16, .165, .175) * (.75 + .5 * h21(floor(px / .5))); }
  else { base = vec3(.085, .088, .095) * (.8 + .4 * h21(px * 3.1)); if (abs(vW.z - 5.) < .06 && fract(vW.x / 3.) < .55) base = vec3(.5, .45, .3); }
  base *= 1. - min(grout, 1.) * .5;
  float puddle = smoothstep(.5, .62, vn(px * vec2(.55, 1.2)) * .7 + vn(px * 1.9) * .3);
  if (pave && vW.z < 3.) puddle *= .6;
  float wet = .35 + .65 * puddle;
  // rain rings bend the reflection
  vec2 rp = vec2(0.);
  { vec2 cell = floor(px / .7); float ph = h21(cell); float tt = fract(uTime * (.7 + uRain) + ph); vec2 c = (cell + .25 + .5 * vec2(h21(cell + 3.), h21(cell + 7.))) * .7; float d = length(px - c); float ring = smoothstep(.06, 0., abs(d - tt * .35)) * (1. - tt) * uRain; rp = (px - c) * ring * .5; }
  vec3 n = normalize(vec3(rp.x, 1., rp.y));
  vec3 lit = lightAt(vW + vec3(0., .05, 0.), n, 1.);
  vec3 col = base * lit * (1. - wet * .5);
  // reflection: the mirror pass where it exists, else a sharp highlight from every light
  vec3 v = normalize(uCamPos - vW);
  float fres = .25 + .75 * pow(1. - max(v.y, 0.), 4.);
  vec3 refl = vec3(0.);
  if (uUseMir > .5) {
    vec4 cp = uMirVP * vec4(vW, 1.); vec2 uv = cp.xy / cp.w * .5 + .5 + rp * .15;
    refl = texture2D(tMir, uv).rgb * .5 + texture2D(tMir, uv + vec2(0., .006)).rgb * .3 + texture2D(tMir, uv + vec2(0., .016)).rgb * .2;
  }
  // long streaks under every street light: the wet-road look of the stills, on every quality
  for (int i = 0; i < ${NL}; i++) {
    if (mod(uLC[i].w, 2.) < .5) continue;
    vec3 lp = uLP[i].xyz; vec3 l = normalize(lp - vW); vec3 h = normalize(l + v);
    vec3 hn = h - n * dot(h, n);
    float s = exp(-(hn.x * hn.x) * 900. - (hn.z * hn.z) * 25.);
    refl += uLC[i].rgb * s * (uUseMir > .5 ? .3 : .5);
  }
  col += refl * wet * fres * 1.3;
  if (uMatFog > .5) { float d = length(vW - uCamPos); col = mix(col, uFogCol, 1. - exp(-d * uFogK)); }
  gl_FragColor = vec4(col, 1.);
}`,
  });
  const groundGeo = new THREE.BufferGeometry();
  {
    const P = [],
      I = [];
    const strip = (z0, z1, y) => {
      const n = P.length / 3;
      P.push(-80, y, z0, 80, y, z0, 80, y, z1, -80, y, z1);
      I.push(n, n + 2, n + 1, n, n + 3, n + 2);
    };
    strip(-0.5, 3, PAVE_Y);
    strip(3, 7, 0);
    strip(7, 60, PAVE_Y);
    strip(-12, -0.5, 0.0);
    groundGeo.setAttribute("position", new THREE.Float32BufferAttribute(P, 3));
    groundGeo.setIndex(I);
  }
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.frustumCulled = false;

  /* ---------- sky ---------- */
  const skyMat = new THREE.ShaderMaterial({
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uTime: sharedU.uTime,
      uFlash: sharedU.uFlash,
      uStorm: { value: 0 },
      uInvVP: { value: new THREE.Matrix4() },
      uCamPos: sharedU.uCamPos,
      uAsk: sharedU.uAsk,
    },
    vertexShader: `varying vec2 vS; void main(){ vS = position.xy; gl_Position = vec4(position.xy, .9999, 1.); }`,
    fragmentShader: `precision highp float; varying vec2 vS; uniform float uTime, uFlash, uStorm, uAsk; uniform mat4 uInvVP; uniform vec3 uCamPos;
float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
void main(){
  vec4 w = uInvVP * vec4(vS, 1., 1.); vec3 d = normalize(w.xyz / w.w - uCamPos);
  float y = d.y;
  vec3 c = mix(vec3(.05, .1, .16), vec3(.01, .03, .06), smoothstep(0., .35, y)); c = mix(c, vec3(.002, .005, .012), smoothstep(.35, .8, y));
  vec2 q = d.xz / max(d.y + .25, .05);
  float cl = vn(q * 1.4 + vec2(uTime * .02, 0.)) * .6 + vn(q * 3.7 - vec2(uTime * .03, 0.)) * .4;
  c += vec3(.012, .022, .03) * cl * (.6 + uStorm * .8) * smoothstep(-.05, .4, y);
  c *= 1. - uStorm * .35;
  c += vec3(.45, .55, .85) * uFlash * (.25 + cl) * smoothstep(-.1, .5, y + .2);
  c += vec3(.655, .545, .98) * uAsk * .05 * smoothstep(.0, .4, y);
  gl_FragColor = vec4(c, 1.);
}`,
  });
  const sky = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), skyMat);
  sky.frustumCulled = false;
  sky.renderOrder = -10;

  /* ---------- additive glows: halos, bokeh, steam, drips, the ask beam, lamp cone ---------- */
  const GLOWS = [];
  const glow = (type, c, size, col, ch, a = {}) =>
    GLOWS.push({ type, c, size, col, ch, ph: a.ph || 0, a1: a.a1 || 0, a2: a.a2 || 0 });
  glow(0, [0, 4.68, 0.45], [8, 3.4], [1.0, 0.18, 0.6], CH.A);
  glow(0, [0, 4.68, 0.4], [4.5, 1.4], [1.0, 0.35, 0.75], CH.A);
  glow(0, [-4.0, 6.6, 1.0], [2.0, 5.2], [1.0, 0.42, 0.12], CH.blade);
  glow(0, [-5.3, 6.05, 2.6], [1.1, 0.8], [0.7, 0.85, 1.0], CH.post);
  glow(0, [-5.3, 6.0, 2.6], [4, 3], [0.3, 0.45, 0.7], CH.post);
  glow(5, [-5.3, 3.0, 2.6], [4.2, 6.1], [0.35, 0.5, 0.75], CH.post);
  for (const x of [-1.5, 1.4]) glow(0, [x, 2.88, -3.6], [1.6, 1.2], [1.0, 0.6, 0.25], CH.inLamp);
  glow(0, [-2.05, 2.7, -4.4], [2.4, 1.4], [0.15, 0.7, 0.85], CH.screen);
  glow(0, [5.45, 1.1, 0.9], [2.2, 2.8], [0.35, 0.75, 1.0], CH.vend);
  glow(0, [-3.6, 15.66, -1.6], [1.4, 1.4], [1.0, 0.1, 0.05], CH.beacon);
  glow(0, [2.75, 14.0, -5.2], [1.3, 1.0], [1.0, 0.7, 0.35], CH.inLamp);
  for (const c of BULBS) {
    glow(0, [c[0], c[1] - 0.14, c[2]], [0.9, 0.9], [1.0, 0.72, 0.36], CH.inLamp);
    glow(0, [c[0], c[1] - 0.14, c[2]], [0.25, 0.25], [1.0, 0.85, 0.6], CH.inLamp);
  }
  glow(0, [4.72, 0.5, 0.4], [1.8, 1.4], DONE, CH.parcel);
  glow(0, [-9.5, 2.2, -0.2], [5, 2], [0.2, 0.75, 0.7], CH.nbSign);
  glow(0, [8.2, 2.2, 0.1], [4.5, 1.8], [0.3, 0.6, 0.75], CH.nbSign);
  [
    [-3.1, 6.41, 0.12, CH.warm, [1, 0.6, 0.25]],
    [1.05, 6.41, 0.12, CH.teal, [0.25, 0.8, 0.75]],
    [3.1, 6.41, 0.12, CH.warm, [1, 0.6, 0.25]],
    [-1.05, 10.41, 0.12, CH.tv, [0.3, 0.5, 1]],
    [3.1, 10.41, 0.12, CH.warm, [1, 0.5, 0.25]],
  ].forEach(([x, y, z, ch, c]) => glow(0, [x, y, z], [2.4, 2.6], c, ch));
  for (let k = 0; k < 6; k++)
    if (k % 2 === 0 || k === 5)
      glow(0, [-3.0 + k * 0.8, 15.0, -2.5], [0.7, 0.7], [1.0, 0.85, 0.6], CH.billLamp);
  glow(4, [0, 12.6, 0.6], [1.1, 34], ASK, CH.ask);
  glow(4, [0, 12.6, 0.6], [4.0, 30], ASK, CH.ask);
  glow(0, [0, 12.6, 0.6], [5, 3], ASK, CH.ask);
  {
    const q = rng(9);
    for (let i = 0; i < 34; i++) {
      const z = -35 - q() * 70,
        x = -45 + q() * 90,
        y = 1 + q() * 22;
      const c = [
        [1, 0.7, 0.35],
        [1, 0.4, 0.5],
        [0.4, 0.8, 0.9],
        [1, 0.85, 0.5],
      ][(q() * 4) | 0];
      glow(1, [x, y, z], [1.2 + q() * 1.8, 0], c, CH.bokeh, { ph: q() });
    }
  }
  for (let i = 0; i < 10; i++)
    glow(2, [-4.75, 2.55, -2.75], [1.1, 0], [0.12, 0.14, 0.16], CH.one, { ph: i / 10, a1: 0.18 });
  for (let i = 0; i < 8; i++)
    glow(2, [-1.2, 0.05, 5.2], [1.6, 0], [0.1, 0.11, 0.13], CH.one, { ph: i / 8, a1: 0.12 });
  for (const [x, y] of [
    [3.1, 4.88],
    [-3.1, 8.93],
  ])
    for (let i = 0; i < 3; i++)
      glow(3, [x - 0.2 + i * 0.2, y, 0.42], [0.025, 0.09], [0.5, 0.6, 0.7], CH.one, {
        ph: i / 3 + x,
        a1: 0.7,
        a2: y - 0.1,
      });
  for (let i = 0; i < 12; i++)
    glow(3, [-4.3 + i * 0.62 + (i % 3) * 0.1, 3.0, 1.36], [0.02, 0.08], [0.6, 0.55, 0.6], CH.one, {
      ph: i * 0.37,
      a1: 0.9,
      a2: 2.9,
    });
  const glowGeo = new THREE.BufferGeometry();
  {
    const C = [],
      Q = [],
      S = [],
      COL = [],
      G = [],
      I = [];
    GLOWS.forEach((g, i) => {
      for (const [qx, qy] of [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ]) {
        C.push(...g.c);
        Q.push(qx, qy);
        S.push(...g.size);
        COL.push(...g.col, g.ch);
        G.push(g.type, g.ph, g.a1, g.a2);
      }
      const n = i * 4;
      I.push(n, n + 1, n + 2, n, n + 2, n + 3);
    });
    glowGeo.setAttribute("position", new THREE.Float32BufferAttribute(C, 3));
    glowGeo.setAttribute("aQ", new THREE.Float32BufferAttribute(Q, 2));
    glowGeo.setAttribute("aS", new THREE.Float32BufferAttribute(S, 2));
    glowGeo.setAttribute("aCol", new THREE.Float32BufferAttribute(COL, 4));
    glowGeo.setAttribute("aG", new THREE.Float32BufferAttribute(G, 4));
    glowGeo.setIndex(I);
  }
  const glowMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: sharedU.uTime,
      uCh: sharedU.uCh,
      uWind: sharedU.uWind,
      uCone: { value: 1 },
      uCamPos: sharedU.uCamPos,
      uFlash: sharedU.uFlash,
    },
    vertexShader: `
attribute vec2 aQ, aS; attribute vec4 aCol, aG; uniform float uTime, uWind, uCone; uniform float uCh[${NCH}];
varying vec2 vQ; varying vec3 vC; varying float vT, vA;
void main(){
  vec3 c = position; vec2 s = aS; float type = aG.x; float a = uCh[int(aCol.w)];
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  if (type == 1.) { s.y = s.x; a *= .55 + .45 * sin(uTime * .4 + aG.y * 30.); }
  if (type == 2.) { float l = fract(uTime * aG.z + aG.y); c += vec3(uWind * l * 1.5, l * 2.2, l * .4); s = vec2(s.x * (.4 + l * 1.4)); a *= sin(3.1416 * l) * .8; }
  if (type == 3.) { float l = fract(uTime * aG.z + aG.y); c.y -= l * l * aG.w; a *= step(l, .97); }
  if (type == 4. || type == 5.) { up = vec3(0., 1., 0.); right = normalize(cross(up, normalize(cameraPosition - c))) * -1.; if (type == 5.) a *= uCone; }
  if (type == 4.) { c.y += s.y * .5; }
  vQ = aQ; vT = type; vC = aCol.rgb * a;
  float dist = length(cameraPosition - c); vA = exp(-dist * .012);
  vec3 p = c + right * aQ.x * s.x * .5 + up * aQ.y * s.y * .5;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`,
    fragmentShader: `
precision highp float; varying vec2 vQ; varying vec3 vC; varying float vT, vA; uniform float uTime;
void main(){
  float r = length(vQ), a;
  if (vT == 1.) a = smoothstep(1., .86, r) * (.55 + .45 * r) * .9;
  else if (vT == 2.) a = smoothstep(1., 0., r) * .5 * (.7 + .3 * sin(vQ.x * 4. + uTime));
  else if (vT == 3.) a = smoothstep(1., .2, r) * 1.5;
  else if (vT == 4.) { float y = vQ.y * .5 + .5; a = exp(-vQ.x * vQ.x * 7.) * pow(1. - y, 1.5) * (.75 + .25 * sin(y * 40. - uTime * 6.)) * 2.2; }
  else if (vT == 5.) { float y = vQ.y * .5 + .5; float w = mix(1., .12, y); a = smoothstep(w, w * .2, abs(vQ.x)) * pow(y, .7) * .22 * (1. - smoothstep(.92, 1., y)); }
  else { float k = max(0., 1. - r); a = k * k * .55 + exp(-r * r * 18.) * .6; }
  gl_FragColor = vec4(vC * a * vA, 1.);
}`,
  });
  const glowMesh = new THREE.Mesh(glowGeo, glowMat);
  glowMesh.frustumCulled = false;
  glowMesh.renderOrder = 5;

  /* ---------- shop glass: rain runs down it, a faint street reflection ---------- */
  const glassMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: sharedU.uTime, uFlash: sharedU.uFlash },
    vertexShader: `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `precision highp float; varying vec3 vW; uniform float uTime, uFlash;
float h(float x){ return fract(sin(x * 91.7) * 4375.5); }
void main(){
  vec2 p = floor(vW.xy * 16.) / 16.;
  float col = floor(p.x * 6.); float sp = .3 + h(col) * .5; float y = fract(p.y * .25 + uTime * sp * .2 + h(col + 3.));
  float drop = step(.985, h(col * 1.7)) * smoothstep(.0, .06, y) * step(y, .12);
  float trail = step(.97, h(col * 2.3)) * .25;
  vec3 c = vec3(.02, .035, .05) * (1. - p.y / 3.5) + vec3(.4, .5, .6) * (drop + trail * .3) * .25 + vec3(.3, .35, .5) * uFlash * .08;
  gl_FragColor = vec4(c, 1.);
}`,
  });
  const glassGeo = new THREE.BufferGeometry();
  {
    const P = [
      GL0,
      GY0,
      0.02,
      GL1,
      GY0,
      0.02,
      GL1,
      GY1,
      0.02,
      GL0,
      GY1,
      0.02,
      DR0 + 0.12,
      0.12,
      0.0,
      DR1 - 0.12,
      0.12,
      0.0,
      DR1 - 0.12,
      DOORH - 0.12,
      0.0,
      DR0 + 0.12,
      DOORH - 0.12,
      0.0,
    ];
    glassGeo.setAttribute("position", new THREE.Float32BufferAttribute(P, 3));
    glassGeo.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  }
  const glassMesh = new THREE.Mesh(glassGeo, glassMat);
  glassMesh.frustumCulled = false;
  glassMesh.renderOrder = 4;

  /* ---------- rain and splashes: instanced, moved on the GPU ---------- */
  const RAIN_CAP = 2600,
    SPL_CAP = 300;
  function instQuad(cap, seed) {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute(
      "position",
      new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 3),
    );
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const r = rng(seed),
      a = new Float32Array(cap * 4);
    for (let i = 0; i < a.length; i++) a[i] = r();
    g.setAttribute("iSeed", new THREE.InstancedBufferAttribute(a, 4));
    g.instanceCount = cap;
    return g;
  }
  const rainU = {
    uTime: sharedU.uTime,
    uWind: sharedU.uWind,
    uLP: sharedU.uLP,
    uLC: sharedU.uLC,
    uFocus: { value: new THREE.Vector3() },
    uAmt: { value: 0.5 },
    uFlash: sharedU.uFlash,
  };
  const rainMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: rainU,
    vertexShader: `
attribute vec4 iSeed; uniform float uTime, uWind, uAmt, uFlash; uniform vec3 uFocus; uniform vec4 uLP[${NL}], uLC[${NL}];
varying float vA; varying vec3 vC;
void main(){
  if (iSeed.w > uAmt) { gl_Position = vec4(2., 2., 2., 1.); return; }
  float z = -1. + iSeed.z * max(uFocus.z - 5., 3.);
  float span = (uFocus.z - z) * 1.3 + 4.;
  float H = 22.; float sp = 9. + iSeed.w * 3.;
  float y = uFocus.y + 12. - mod(uTime * sp + iSeed.y * H * 5., H);
  float x = uFocus.x + (iSeed.x - .5) * span + y * uWind * .3;
  float len = .45 + iSeed.w * .3;
  vec3 p = vec3(x + position.x * .022 - position.y * len * uWind * .5, y + position.y * len, z);
  vec3 c = vec3(.025, .04, .05) + vec3(.4, .5, .7) * uFlash * .3;
  for (int i = 0; i < ${NL}; i++) { if (mod(uLC[i].w, 2.) < .5) continue; vec3 d = uLP[i].xyz - p; float att = max(0., 1. - length(d) / (uLP[i].w * 1.3)); c += uLC[i].rgb * att * att * .2; }
  vC = c; vA = .4 * smoothstep(3., 9., uFocus.z - z);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`,
    fragmentShader: `precision highp float; varying float vA; varying vec3 vC; void main(){ gl_FragColor = vec4(vC * vA, 1.); }`,
  });
  const rainMesh = new THREE.Mesh(instQuad(RAIN_CAP, 42), rainMat);
  rainMesh.frustumCulled = false;
  rainMesh.renderOrder = 6;
  const splashMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: rainU,
    vertexShader: `
attribute vec4 iSeed; uniform float uTime, uAmt; uniform vec3 uFocus; uniform vec4 uLP[${NL}], uLC[${NL}];
varying vec2 vQ; varying float vL; varying vec3 vC;
float h(float x){ return fract(sin(x * 127.1) * 43758.5); }
void main(){
  if (iSeed.w > uAmt) { gl_Position = vec4(2., 2., 2., 1.); return; }
  float rate = 1.6 + iSeed.y; float k = uTime * rate + iSeed.x * 10.; float cyc = floor(k); float l = fract(k);
  float x = uFocus.x + (h(cyc + iSeed.z * 50.) - .5) * 26.; float z = -0.3 + h(cyc * 1.7 + iSeed.x * 9.) * 14.;
  float y = (z < 3. || z > 7.) ? ${PAVE_Y} + .01 : .01;
  float s = .05 + l * .22;
  vec3 p = vec3(x + (position.x - .5) * s, y, z + (position.y - .5) * s * .9);
  vec3 c = vec3(.05, .07, .09);
  for (int i = 0; i < ${NL}; i++) { if (mod(uLC[i].w, 2.) < .5) continue; vec3 d = uLP[i].xyz - p; float att = max(0., 1. - length(d) / (uLP[i].w * 1.2)); c += uLC[i].rgb * att * att * .4; }
  vQ = position.xy - .5; vL = l; vC = c;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`,
    fragmentShader: `precision highp float; varying vec2 vQ; varying float vL; varying vec3 vC; void main(){ float r = length(vQ) * 2.; float ring = smoothstep(.25, 0., abs(r - .8)) * (1. - vL); gl_FragColor = vec4(vC * ring * 1.4, 1.); }`,
  });
  const splashMesh = new THREE.Mesh(instQuad(SPL_CAP, 43), splashMat);
  splashMesh.frustumCulled = false;
  splashMesh.renderOrder = 6;

  const scene = new THREE.Scene();
  scene.add(sky, ground, mainMesh, fgMesh, glassMesh, glowMesh, rainMesh, splashMesh);
  const camera = new THREE.PerspectiveCamera(38, 1, 0.3, 400);
  const mirCam = new THREE.PerspectiveCamera(38, 1, 0.3, 400);

  /* ---------- post ---------- */
  const postScene = new THREE.Scene(),
    postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const postQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  postQuad.frustumCulled = false;
  postScene.add(postQuad);
  const PV = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }`;
  const fogMat = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tDepth: { value: null },
      uInvProj: { value: new THREE.Matrix4() },
      uCamW: { value: new THREE.Matrix4() },
      uCamPos: sharedU.uCamPos,
      uLP: sharedU.uLP,
      uLC: sharedU.uLC,
      uLD: sharedU.uLD,
      uTime: sharedU.uTime,
      uDen: { value: 0.05 },
      uSteps: { value: 12 },
      uAmb: { value: new THREE.Vector3(0.013, 0.032, 0.045) },
      uFlash: sharedU.uFlash,
      uWin: { value: 1 },
      uWind: sharedU.uWind,
    },
    vertexShader: PV,
    fragmentShader: `
precision highp float; varying vec2 vUv;
uniform sampler2D tDepth; uniform mat4 uInvProj, uCamW; uniform vec3 uCamPos, uAmb; uniform vec4 uLP[${NL}], uLC[${NL}], uLD[${NL}];
uniform float uTime, uDen, uSteps, uFlash, uWin, uWind;
float h31(vec3 p){ return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float vn(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(mix(h31(i), h31(i + vec3(1,0,0)), f.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), f.x), f.y), mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), f.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), f.x), f.y), f.z); }
void main(){
  float d = texture2D(tDepth, vUv).x;
  vec4 vp = uInvProj * vec4(vUv * 2. - 1., d * 2. - 1., 1.); vp /= vp.w;
  vec3 wp = (uCamW * vec4(vp.xyz, 1.)).xyz; vec3 rd = normalize(wp - uCamPos);
  float dist = d >= .99999 ? 70. : min(length(wp - uCamPos), 70.);
  float dt = dist / uSteps;
  float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))));
  vec3 S = vec3(0.); float T = 1.;
  vec3 WS = vec3(-.4, 1.9, -3.4);   // the shop's light, as if from one point inside: rays through the glass make the shafts
  for (int s = 0; s < 24; s++) {
    if (float(s) >= uSteps) break;
    vec3 p = uCamPos + rd * ((float(s) + j) * dt);
    float den = uDen * (exp(-max(p.y, 0.) * .08) + exp(-max(p.y, 0.) * .55)) * (.45 + 1.1 * vn(p * .45 + vec3(uTime * .3 + uWind * uTime, -uTime * .05, uTime * .1)));
    // no rain haze inside the shop: the room behind the glass stays clear
    den *= 1. - .9 * step(p.z, -.05) * step(-6.2, p.z) * step(-4.4, p.x) * step(p.x, 4.6) * step(p.y, 3.4);
    vec3 L = uAmb * (1. + uFlash * 6.);
    for (int i = 0; i < ${NL}; i++) {
      float w = uLC[i].w; if (mod(w, 2.) < .5 || w < 4.) continue;
      vec3 dv = uLP[i].xyz - p; float r2 = dot(dv, dv); float R = uLP[i].w * 1.4; if (r2 > R * R) continue;
      float att = (1. - sqrt(r2) / R) / (1. + r2 * .5);
      if (uLD[i].w > -1.5) att = (1. - sqrt(r2) / R) * smoothstep(uLD[i].w, uLD[i].w + .05, dot(-normalize(dv), uLD[i].xyz)) * 1.4;
      L += uLC[i].rgb * att * 1.1;
    }
    if (p.z > .03 && uWin > 0.) {
      float k = -WS.z / (p.z - WS.z); vec3 q = WS + (p - WS) * k;
      float g = step(${GL0}, q.x) * step(q.x, ${GL1}) * step(${GY0}, q.y) * step(q.y, ${GY1}) * step(.05, abs(q.x + 1.6)) * step(.05, abs(q.x - .8)) * step(.04, abs(q.y - 2.55));
      g += step(${DR0 + 0.12}, q.x) * step(q.x, ${DR1 - 0.12}) * step(.12, q.y) * step(q.y, ${DOORH - 0.12}) * .8;
      g *= 1. - step(${-4.4}, p.x) * step(p.x, 3.2) * step(3.0, p.y) * step(p.z, 1.4) * step(p.y, 3.8);   // the awning stops the light above
      float dd = length(p - q); L += vec3(1., .58, .26) * g * uWin * 2.2 / (1. + dd * dd * .5);
    }
    // the first metres in front of the lens hold little haze, so a close-up shows the room, not milk
    float sd = den * dt * mix(.15, 1., smoothstep(.5, 6., (float(s) + j) * dt)); S += T * L * sd; T *= exp(-sd * 1.2);
  }
  // soft knee: bright haze right next to the camera (window close-up) stops at milk, wide views barely change
  gl_FragColor = vec4(S / (1. + dot(S, vec3(.3, .5, .2)) * 1.6), T);
}`,
  });
  const fogApplyMat = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    transparent: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.SrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
    uniforms: { tFog: { value: null }, uTx: { value: new THREE.Vector2() } },
    vertexShader: PV,
    // a small tent blur hides the march noise when the haze is drawn at a quarter of the size
    fragmentShader: `precision highp float; varying vec2 vUv; uniform sampler2D tFog; uniform vec2 uTx;
  void main(){ gl_FragColor = (texture2D(tFog, vUv + uTx * vec2(-.75, -.75)) + texture2D(tFog, vUv + uTx * vec2(.75, -.75)) + texture2D(tFog, vUv + uTx * vec2(-.75, .75)) + texture2D(tFog, vUv + uTx * vec2(.75, .75))) * .25; }`,
  });
  const downMat = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: { src: { value: null }, texel: { value: new THREE.Vector2() }, uThr: { value: 0 } },
    vertexShader: PV,
    fragmentShader: `precision highp float; varying vec2 vUv; uniform sampler2D src; uniform vec2 texel; uniform float uThr;
  vec3 s(vec2 o){ vec3 c = texture2D(src, vUv + o * texel).rgb; if (uThr > 0.) { float m = max(c.r, max(c.g, c.b)); c *= max(m - uThr, 0.) / max(m, 1e-4); } return c; }
  void main(){ vec3 c = s(vec2(0.)) * 4. + s(vec2(-1., -1.)) + s(vec2(1., -1.)) + s(vec2(-1., 1.)) + s(vec2(1., 1.)); gl_FragColor = vec4(c / 8., 1.); }`,
  });
  const upMat = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    transparent: true,
    blending: THREE.AdditiveBlending,
    uniforms: { src: { value: null }, texel: { value: new THREE.Vector2() } },
    vertexShader: PV,
    fragmentShader: `precision highp float; varying vec2 vUv; uniform sampler2D src; uniform vec2 texel;
  void main(){ vec3 c = texture2D(src, vUv + vec2(-1., -1.) * texel).rgb + texture2D(src, vUv + vec2(1., -1.) * texel).rgb + texture2D(src, vUv + vec2(-1., 1.) * texel).rgb + texture2D(src, vUv + vec2(1., 1.) * texel).rgb; gl_FragColor = vec4(c * .25, 1.); }`,
  });
  const compMat = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tScene: { value: null },
      tBloom: { value: null },
      tHalf: { value: null },
      tDepth: { value: null },
      uBloom: { value: 0.7 },
      uDof: { value: 0 },
      uFocus: { value: 20 },
      uNear: { value: 0.3 },
      uFar: { value: 400 },
      uAspect: { value: 1 },
      uGrain: { value: 0 },
      uCA: { value: 0 },
      uTime: sharedU.uTime,
      uAsk: sharedU.uAsk,
      uFlash: sharedU.uFlash,
      uPx: { value: new THREE.Vector2(1, 1) },
    },
    vertexShader: PV,
    fragmentShader: `precision highp float; varying vec2 vUv;
uniform sampler2D tScene, tBloom, tHalf, tDepth; uniform float uBloom, uDof, uFocus, uNear, uFar, uAspect, uGrain, uCA, uTime, uAsk, uFlash; uniform vec2 uPx;
float linZ(float d){ float z = d * 2. - 1.; return 2. * uNear * uFar / (uFar + uNear - z * (uFar - uNear)); }
vec3 aces(vec3 x){ return clamp((x * (2.51 * x + .03)) / (x * (2.43 * x + .59) + .14), 0., 1.); }
void main(){
  vec3 c = texture2D(tScene, vUv).rgb;
  if (uCA > 0.) { vec2 o = (vUv - .5) * uCA; c.r = texture2D(tScene, vUv + o).r; c.b = texture2D(tScene, vUv - o).b; }
  if (uDof > .5) {
    float z = linZ(texture2D(tDepth, vUv).x);
    float coc = clamp((uFocus - z) / z * .8, 0., .2) + clamp((z - uFocus) / (uFocus * 5.), 0., .3);
    if (coc > .03) { vec3 b = texture2D(tHalf, vUv).rgb; float rad = coc * .024;
      for (int i = 0; i < 8; i++) { float a = float(i) * .7854 + .4; b += texture2D(tHalf, vUv + vec2(cos(a), sin(a) * uAspect) * rad).rgb; b += texture2D(tHalf, vUv + vec2(cos(a + .39), sin(a + .39) * uAspect) * rad * .5).rgb; }
      c = mix(c, b / 17., smoothstep(.03, .35, coc)); }
  }
  c += texture2D(tBloom, vUv).rgb * uBloom;
  c *= 1.15;
  c = c * (c / (c + .02));                                   // toe: the darks sink to black
  c = aces(c);
  float l = dot(c, vec3(.3, .59, .11));
  c += vec3(-.01, .006, .012) * (1. - smoothstep(0., .25, l));  // teal in the shadows
  c *= mix(vec3(1.), vec3(1.05, 1., .93), smoothstep(.3, .9, l)); // warm in the lights
  vec2 v = vUv - .5; c *= 1. - dot(v, v) * .9;
  c = pow(c, vec3(1. / 2.2));
  if (uGrain > 0.) c += (fract(sin(dot(floor(vUv * uPx) + fract(uTime * 7.) * 91., vec2(12.9898, 78.233))) * 43758.5453) - .5) * uGrain;
  gl_FragColor = vec4(c, 1.);
}`,
  });
  function pass(mat, target) {
    postQuad.material = mat;
    renderer.setRenderTarget(target);
    renderer.render(postScene, postCam);
  }
  const mkRT = (w, h, depthTex) => {
    const rt = new THREE.WebGLRenderTarget(Math.max(1, w | 0), Math.max(1, h | 0), {
      type: RT_TYPE,
      depthBuffer: !!depthTex,
      stencilBuffer: false,
      magFilter: THREE.LinearFilter,
      minFilter: THREE.LinearFilter,
      generateMipmaps: false,
    });
    if (depthTex === "tex") {
      rt.depthTexture = new THREE.DepthTexture(rt.width, rt.height);
      rt.depthTexture.type = THREE.UnsignedIntType;
    }
    return rt;
  };
  let RT = null;
  function freeRT() {
    if (!RT) return;
    for (const k of ["scene", "mir", "fog"]) if (RT[k]) RT[k].dispose();
    if (RT.scene && RT.scene.depthTexture) RT.scene.depthTexture.dispose();
    RT.chain.forEach((r) => r.dispose());
    RT = null;
  }
  function ensureRT(w, h) {
    const Q = QUALITY[qName];
    const key = w + "x" + h + qName;
    if (RT && RT.key === key) return;
    freeRT();
    RT = {
      key,
      scene: mkRT(w, h, "tex"),
      mir: Q.mirror ? mkRT(w / Q.mirror, h / Q.mirror, true) : null,
      fog: Q.fog ? mkRT(w / Q.fogRes, h / Q.fogRes) : null,
      chain: [],
    };
    let cw = w,
      ch = h;
    for (let i = 0; i <= Q.bloom; i++) {
      cw = Math.max(1, cw >> 1);
      ch = Math.max(1, ch >> 1);
      RT.chain.push(mkRT(cw, ch));
    }
  }

  /* ---------- size ---------- */
  let cssW = 1,
    cssH = 1,
    DW = 1,
    DH = 1;
  function layout() {
    const Q = QUALITY[qName];
    cssW = Math.max(1, innerWidth);
    cssH = Math.max(1, innerHeight);
    let s = Math.min(Q.dpr, devicePixelRatio || 1, Q.maxW / cssW);
    if (cssW * s * cssH * s > Q.maxPx) s = Math.sqrt(Q.maxPx / (cssW * cssH));
    DW = Math.max(1, Math.round(cssW * s));
    DH = Math.max(1, Math.round(cssH * s));
    renderer.setPixelRatio(1);
    renderer.setSize(DW, DH, false);
    camera.aspect = mirCam.aspect = DW / DH;
    const fov = DW / DH < 1 ? 58 : 38;
    camera.fov = mirCam.fov = fov;
    camera.updateProjectionMatrix();
    mirCam.updateProjectionMatrix();
    ensureRT(DW, DH);
    wide = wideView();
    if (!userMoved) Object.assign(view, wide);
  }
  window.addEventListener("resize", layout);

  /* ---------- camera: target, distance, pitch ---------- */
  const view = { x: 0, y: 7.2, d: 30, p: 0.04 };
  let wide = null,
    userMoved = false,
    fgOn = true;
  function wideView() {
    const a = DW / DH,
      tv = Math.tan((camera.fov * Math.PI) / 360);
    const d = Math.max(9.6 / tv, 10.5 / (tv * a));
    return { x: 0, y: 6.6, d: Math.min(d, 70), p: -0.05 };
  }
  function windowView() {
    const a = DW / DH,
      tv = Math.tan((camera.fov * Math.PI) / 360);
    const d = Math.max(3.9 / (tv * a), 1.9 / tv);
    return { x: -0.4, y: 1.8, d, p: 0.0 };
  }
  function roofView() {
    return { x: -0.5, y: 13.4, d: 13, p: 0.3 };
  }
  function applyView(v) {
    camera.position.set(v.x, v.y + Math.sin(v.p) * v.d, Math.cos(v.p) * v.d);
    camera.lookAt(v.x, v.y, 0);
    camera.updateMatrixWorld();
    mirCam.position.set(camera.position.x, -camera.position.y, camera.position.z);
    mirCam.lookAt(v.x, -v.y, 0);
    mirCam.updateMatrixWorld();
    // The close foreground (ledge, rail, plants) rides with the camera: the camera stands on a balcony across
    // the street. It sits on the bottom edge, in the left part of the frame, smaller in a tall frame so the
    // shop stays clear. It shows only at the wide stand-off; zoomed in or moved up, the camera has left the
    // balcony, so the ledge slides down out of the frame.
    const fwd = new THREE.Vector3();
    camera.getWorldDirection(fwd);
    const dd = 3.2,
      tv = Math.tan((camera.fov * Math.PI) / 360) * dd,
      a = DW / DH;
    const k = tv * 0.2 * Math.min(1, a / 0.6);
    const w0 = wide || v,
      ss = THREE.MathUtils.smoothstep;
    const show = ss(v.d / w0.d, 0.62, 0.85) * (1 - ss(Math.abs(v.y - w0.y), 1.0, 2.6));
    fgOn = show > 0.01;
    fgMesh.visible = fgOn;
    fgMesh.quaternion.copy(camera.quaternion);
    fgMesh.scale.setScalar(k);
    fgMesh.position.copy(camera.position).addScaledVector(fwd, dd);
    const rgt = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion),
      upv = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    // the rail's foot (local y -1.1) sits on the ledge top, a little above the bottom edge so the ledge shows
    const foot = -tv * (a < 1 ? 0.86 : 0.82) - (1 - show) * 0.6 * tv;
    fgMesh.position.addScaledVector(upv, foot + 1.1 * k).addScaledVector(rgt, -tv * a + 2.6 * k);
  }
  const clampView = () => {
    view.x = Math.max(-14, Math.min(14, view.x));
    view.y = Math.max(1, Math.min(16, view.y));
    view.d = Math.max(4, Math.min(wide.d * 1.4, view.d));
  };

  /* ---------- input: drag pans, pinch or wheel zooms ---------- */
  const ptrs = new Map();
  let pinch0 = 0,
    d0 = 0;
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      pinch0 = Math.hypot(a[0] - b[0], a[1] - b[1]);
      d0 = view.d;
    }
  });
  // Finger to motion inside the page: a move's event time to the end of the frame that first draws it.
  const pendingMoves = [],
    panDelays = [];
  canvas.addEventListener("pointermove", (e) => {
    const p = ptrs.get(e.pointerId);
    if (!p || test.on) return;
    const dx = e.clientX - p[0],
      dy = e.clientY - p[1];
    p[0] = e.clientX;
    p[1] = e.clientY;
    if (e.timeStamp > 0 && e.timeStamp <= performance.now()) pendingMoves.push(e.timeStamp);
    if (ptrs.size === 1) {
      const k = (2 * Math.tan((camera.fov * Math.PI) / 360) * view.d) / cssH;
      view.x -= dx * k;
      view.y += dy * k;
      userMoved = true;
      clampView();
    } else if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch0 > 0) {
        view.d = (d0 * pinch0) / Math.max(d, 1);
        userMoved = true;
        clampView();
      }
    }
  });
  const up = (e) => {
    ptrs.delete(e.pointerId);
    pinch0 = 0;
    if (ptrs.size === 0) {
      pendingMoves.length = 0;
      if (panDelays.length) post({ type: "touch", delays: panDelays.splice(0) });
    }
  };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (test.on) return;
      view.d *= Math.exp(e.deltaY * 0.0012);
      userMoved = true;
      clampView();
    },
    { passive: false },
  );
  canvas.addEventListener("dblclick", () => {
    userMoved = false;
    Object.assign(view, wide);
  });

  /* ---------- weather and events ---------- */
  const wx = {
    storm: false,
    rain: 0.45,
    rainT: 0.45,
    nextBolt: 0,
    flashT: -9,
    ask: 0,
    askT: 0,
    done: 0,
    doneT: 0,
    doneUntil: 0,
  };
  function event(name) {
    if (name === "ask") {
      wx.askT = wx.askT > 0.5 ? 0 : 1;
    } else if (name === "done") {
      wx.doneT = 1;
      wx.doneUntil = performance.now() / 1000 + 6;
    } else if (name === "storm") {
      wx.storm = true;
      wx.rainT = 1;
      wx.nextBolt = performance.now() / 1000 + 0.8;
    } else if (name === "calm") {
      wx.storm = false;
      wx.rainT = 0.45;
    }
  }
  function flashAt(t) {
    const k = t - wx.flashT;
    if (k < 0 || k > 0.9) return 0;
    return (
      Math.max(0, 1 - k / 0.12) +
      0.7 * Math.max(0, 1 - Math.abs(k - 0.25) / 0.08) +
      0.5 * Math.max(0, 1 - Math.abs(k - 0.5) / 0.15)
    );
  }
  const hash = (x) => {
    const s = Math.sin(x * 127.1) * 43758.5453;
    return s - Math.floor(s);
  };
  function channels(t) {
    for (const c of "PASEO") chv[CH[c]] = 1;
    // E stutters: off in short bursts
    const b = Math.floor(t * 9);
    const eOn = hash(b) > 0.45 ? 1 : 0.08;
    chv[CH.E] = hash(Math.floor(t * 0.7)) > 0.55 ? eOn : 1;
    chv[CH.tv] = 0.55 + 0.45 * hash(Math.floor(t * 7)) * (0.7 + 0.3 * Math.sin(t * 13));
    chv[CH.beacon] = t % 1.4 < 0.25 ? 1 : 0.04;
    chv[CH.screen] = 0.9 + 0.1 * Math.sin(t * 20);
    const bladeOn = hash(Math.floor(t * 12)) > 0.5 ? 1 : 0.3;
    chv[CH.blade] = hash(Math.floor(t * 0.3) + 7) > 0.85 ? bladeOn : 1;
    chv[CH.bill] = 0.1;
    chv[CH.billLamp] = 1;
    chv[CH.post] = 1;
    chv[CH.vend] = 0.9;
    chv[CH.inLamp] = 1;
    chv[CH.warm] = 0.9;
    chv[CH.teal] = 0.9;
    chv[CH.nbSign] = 0.45;
    chv[CH.tower] = 0.55;
    chv[CH.nbWin] = 0.32;
    chv[CH.bokeh] = 0.7;
    chv[CH.ask] = wx.ask;
    chv[CH.parcel] = wx.done * (0.75 + 0.25 * Math.sin(t * 5));
  }

  /* ---------- frame ---------- */
  let last = 0,
    rafId = 0,
    lastRaf = 0,
    liveDrawn = false;
  let secFrames = 0,
    secStart = 0;
  // Every animation-frame callback's gap, drawn or skipped by the cap: the screen's rate as the page sees it.
  let rafGaps = [];
  const test = { on: false, t0: 0, dts: [], prevStorm: false };
  function testPath(t) {
    const W0 = wide,
      W1 = Object.assign({}, wide, { x: 3 }),
      Wi = windowView(),
      Ro = roofView();
    const seg = [
      [0, W0],
      [4, W1],
      [9, Wi],
      [14, Ro],
      [20, W0],
    ];
    let i = 0;
    while (i < seg.length - 2 && t > seg[i + 1][0]) i++;
    const [ta, A] = seg[i],
      [tb, B] = seg[i + 1];
    let e = Math.min(1, Math.max(0, (t - ta) / (tb - ta)));
    e = e < 0.5 ? 2 * e * e : 1 - Math.pow(-2 * e + 2, 2) / 2;
    // zoom moves in log space so a push-in feels even
    return {
      x: A.x + (B.x - A.x) * e,
      y: A.y + (B.y - A.y) * e,
      d: Math.exp(Math.log(A.d) + (Math.log(B.d) - Math.log(A.d)) * e),
      p: A.p + (B.p - A.p) * e,
    };
  }
  function startTest() {
    test.on = true;
    test.t0 = performance.now();
    test.dts = [];
    test.prevStorm = wx.storm;
    test.stormOn = false;
    test.stormOff = false;
  }
  function endTest() {
    test.on = false;
    if (!test.prevStorm) event("calm");
    userMoved = false;
    Object.assign(view, wide);
    // The first gap spans the press, not a frame.
    post({ type: "test-done", dts: test.dts.slice(1), q: qName, capMax });
  }
  function loop(now) {
    rafId = requestAnimationFrame(loop);
    if (lastRaf) rafGaps.push(now - lastRaf);
    lastRaf = now;
    const Q = QUALITY[qName],
      minDt = capMax ? 0 : 1000 / Q.fps - 3;
    if (last && now - last < minDt) return;
    const dt = last ? now - last : 16.7;
    last = now;
    const t = now / 1000;
    if (test.on) {
      const tt = (now - test.t0) / 1000;
      test.dts.push(dt);
      if (tt >= 8 && !test.stormOn) {
        test.stormOn = true;
        event("storm");
      }
      if (tt >= 14 && !test.stormOff) {
        test.stormOff = true;
        event("calm");
      }
      Object.assign(view, testPath(Math.min(tt, 20)));
      if (tt >= 20) endTest();
    }
    frame(t, Math.min(dt, 100) / 1000);
    const drawn = performance.now();
    for (const at of pendingMoves) panDelays.push(drawn - at);
    pendingMoves.length = 0;
    if (!liveDrawn) {
      liveDrawn = true;
      hooks.onFrame(true);
    }
    secFrames++;
    if (!secStart) secStart = now;
    if (now - secStart >= 1000) {
      post({
        type: "stats",
        fps: (secFrames * 1000) / (now - secStart),
        rafGaps,
        w: DW,
        h: DH,
        q: qName,
        capMax,
      });
      rafGaps = [];
      secFrames = 0;
      secStart = now;
    }
  }
  // One frame now, outside the animation frames: it builds the shaders and buffers, so the first live frame after
  // resume() costs no more than any other. It needs no visible view, which Android does not draw when hidden.
  function drawOnce() {
    layout();
    const now = performance.now();
    frame(now / 1000, 1 / 60);
    gl.finish();
    hooks.onFrame(false);
  }
  function resume() {
    if (rafId) return;
    liveDrawn = false;
    last = 0;
    lastRaf = 0;
    secFrames = 0;
    secStart = 0;
    rafGaps = [];
    rafId = requestAnimationFrame(loop);
  }
  function pause() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    pendingMoves.length = 0;
    if (test.on) {
      test.on = false;
      if (!test.prevStorm) event("calm");
      userMoved = false;
      Object.assign(view, wide);
    }
  }
  const _m = new THREE.Matrix4();
  function frame(t, dt) {
    const Q = QUALITY[qName];
    // weather
    wx.rain += (wx.rainT - wx.rain) * Math.min(1, dt * 1.5);
    wx.ask += (wx.askT - wx.ask) * Math.min(1, dt * 3);
    if (wx.doneT && t > wx.doneUntil) wx.doneT = 0;
    wx.done += (wx.doneT - wx.done) * Math.min(1, dt * 4);
    if (wx.storm && t > wx.nextBolt) {
      wx.flashT = t;
      wx.nextBolt = t + 5 + Math.random() * 2;
    }
    const flash = flashAt(t);
    channels(t);
    uploadLights();
    const U = sharedU;
    U.uTime.value = t;
    U.uFlash.value = flash;
    U.uWind.value = wx.storm ? 0.45 : 0.18;
    U.uAsk.value = wx.ask;
    skyMat.uniforms.uStorm.value = wx.storm ? 1 : 0;
    groundMat.uniforms.uRain.value = wx.rain;
    rainU.uAmt.value = (wx.rain * Q.rain) / RAIN_CAP;
    rainMesh.geometry.instanceCount = Q.rain;
    splashMesh.geometry.instanceCount = Math.round(Q.splash * (0.3 + wx.rain * 0.7));
    U.uBump.value = Q.bump ? 1 : 0;
    applyView(view);
    U.uCamPos.value.copy(camera.position);
    rainU.uFocus.value.set(view.x, view.y, camera.position.z);
    skyMat.uniforms.uInvVP.value
      .copy(camera.projectionMatrix)
      .multiply(camera.matrixWorldInverse)
      .invert();
    glowMat.uniforms.uCone.value = Q.fog ? 0.3 : 1;
    renderer.info.reset();
    // 1. mirror for the wet road
    if (Q.mirror && RT.mir) {
      U.uMatFog.value = 1;
      ground.visible = false;
      rainMesh.visible = splashMesh.visible = fgMesh.visible = false;
      const sv = skyMat.uniforms.uInvVP.value.clone();
      skyMat.uniforms.uInvVP.value
        .copy(mirCam.projectionMatrix)
        .multiply(mirCam.matrixWorldInverse)
        .invert();
      U.uCamPos.value.copy(mirCam.position);
      renderer.setRenderTarget(RT.mir);
      renderer.render(scene, mirCam);
      skyMat.uniforms.uInvVP.value.copy(sv);
      U.uCamPos.value.copy(camera.position);
      ground.visible = true;
      rainMesh.visible = splashMesh.visible = true;
      fgMesh.visible = fgOn;
      groundMat.uniforms.tMir.value = RT.mir.texture;
      groundMat.uniforms.uMirVP.value
        .copy(mirCam.projectionMatrix)
        .multiply(mirCam.matrixWorldInverse);
      groundMat.uniforms.uUseMir.value = 1;
    } else groundMat.uniforms.uUseMir.value = 0;
    U.uMatFog.value = Q.fog ? 0 : 1;
    // 2. the scene: opaque first, then haze is applied, then the additive light and rain on top
    glowMesh.visible = rainMesh.visible = splashMesh.visible = glassMesh.visible = false;
    renderer.setRenderTarget(RT.scene);
    renderer.render(scene, camera);
    if (Q.fog) {
      const fu = fogMat.uniforms;
      fu.tDepth.value = RT.scene.depthTexture;
      fu.uInvProj.value.copy(camera.projectionMatrixInverse);
      fu.uCamW.value.copy(camera.matrixWorld);
      // up close the haze and the window shafts thin out, so the room reads through the glass as on Low
      const far = THREE.MathUtils.smoothstep(camera.position.z, 4, 11);
      fu.uSteps.value = Q.fog;
      fu.uDen.value = (wx.storm ? 0.03 : 0.021) * (0.45 + 0.55 * far);
      fu.uWin.value = 0.15 + 0.85 * far;
      pass(fogMat, RT.fog);
      fogApplyMat.uniforms.tFog.value = RT.fog.texture;
      fogApplyMat.uniforms.uTx.value.set(1 / RT.fog.width, 1 / RT.fog.height);
      renderer.autoClear = false;
      pass(fogApplyMat, RT.scene);
      renderer.autoClear = true;
    }
    const vis = scene.children.map((o) => o.visible);
    scene.children.forEach((o) => (o.visible = false));
    glowMesh.visible = rainMesh.visible = splashMesh.visible = glassMesh.visible = true;
    renderer.autoClear = false;
    renderer.setRenderTarget(RT.scene);
    renderer.render(scene, camera);
    renderer.autoClear = true;
    scene.children.forEach((o, i) => (o.visible = vis[i]));
    glowMesh.visible = rainMesh.visible = splashMesh.visible = glassMesh.visible = true;
    // 3. bloom chain (level 0 is a plain half-size copy, also the depth blur source)
    let src = RT.scene;
    for (let i = 0; i < RT.chain.length; i++) {
      const dst = RT.chain[i];
      downMat.uniforms.src.value = src.texture;
      downMat.uniforms.texel.value.set(1 / src.width, 1 / src.height);
      downMat.uniforms.uThr.value = i === 1 ? 1.0 : 0;
      pass(downMat, dst);
      src = dst;
    }
    for (let i = RT.chain.length - 1; i > 1; i--) {
      const s = RT.chain[i],
        d = RT.chain[i - 1];
      upMat.uniforms.src.value = s.texture;
      upMat.uniforms.texel.value.set(0.5 / s.width, 0.5 / s.height);
      renderer.autoClear = false;
      pass(upMat, d);
      renderer.autoClear = true;
    }
    const cu = compMat.uniforms;
    cu.tScene.value = RT.scene.texture;
    cu.tBloom.value = RT.chain[1].texture;
    cu.tHalf.value = RT.chain[0].texture;
    cu.tDepth.value = RT.scene.depthTexture;
    cu.uDof.value = Q.dof ? 1 : 0;
    cu.uFocus.value = view.d;
    cu.uAspect.value = DW / DH;
    cu.uGrain.value = Q.grain;
    cu.uCA.value = Q.ca;
    cu.uPx.value.set(DW / 2, DH / 2);
    cu.uBloom.value = 0.75;
    pass(compMat, null);
  }

  /* ---------- the page's handle ---------- */
  function setQ(q) {
    if (!QUALITY[q] || q === qName) return;
    qName = q;
    layout();
  }
  function setCapMax(on) {
    capMax = !!on;
    last = 0;
  }
  function dispose() {
    pause();
    window.removeEventListener("resize", layout);
    freeRT();
    scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
    });
    for (const m of [
      mainMat,
      groundMat,
      skyMat,
      glowMat,
      glassMat,
      rainMat,
      splashMat,
      fogMat,
      fogApplyMat,
      downMat,
      upMat,
      compMat,
    ])
      m.dispose();
    texA.dispose();
    texE.dispose();
    postQuad.geometry.dispose();
    renderer.dispose();
  }
  layout();
  return {
    drawOnce,
    resume,
    pause,
    dispose,
    setQ,
    setCapMax,
    startTest,
    event,
    get q() {
      return qName;
    },
    get capMax() {
      return capMax;
    },
    get testing() {
      return test.on;
    },
    gpu: gpuName,
  };
}
