// The control board's street (docs/control-board.md, "The street"): every shop is a project, built from one shop
// function, with neighbours, skyline, passers-by and plants around them. entry.ts hands it the shops and their chats.
// Pipeline (the HD-2D / The Last Night recipe on WebGL2): pixel-art textures on simple 3D geometry; light from
// two painted light maps (the soft spill a bake would give: windows, doorways, lamps) plus live lights for
// what moves (neon flicker, events, lightning); a ray-marched haze pass with light shafts out of every shop;
// a planar mirror for the wet road; bloom, depth blur and a film grade. One merged mesh carries the art.
// What a chat does moves numbers (channels) only; a new or renamed shop makes a new street on a new canvas.
import * as THREE from "three";
import { buildArt, TPM, AW, AH, rng } from "./art.js";
import { planStreet } from "./plan.js";
import { AutoLevel } from "./auto.js";

const ASK = [0.42, 0.24, 1.0]; // #a78bfa, the asking colour, pushed in saturation so it stays purple after tone mapping
const DONE = [0.2, 0.83, 0.6]; // #34d399
const FAIL = [1.0, 0.1, 0.06];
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
const FPS = { low: QUALITY.low.fps, medium: QUALITY.medium.fps, high: QUALITY.high.fps };
const SEATS = 8,
  SHOP_CH = 17,
  FIRST_CH = 28,
  FLAG = 512; // FLAG: the vertex carries channel + 512 x flags in one number
// what a chat in a seat does; +8 for a manager
const STATE = { work: 1, ask: 2, done: 3, fail: 4 };
const IDLE_MS = 120000,
  IDLE_FPS = 30, // nobody touched it and nothing happened for this long: fewer frames
  SOFTWARE_FPS = 2, // a GPU made of software takes the processor from the board's own keys,
  SOFTWARE_HELD_MS = 100, // and where one frame holds the screen up for longer than this,
  SOFTWARE_REST = 3, // the street then rests that many times as long,
  SOFTWARE_HAND_MS = 1000; // but not this soon after a hand on it
const SHUT = 0.28; // the light a closed shop leaves on its wall and pavement

// oxlint-disable-next-line complexity -- the street-2 demo's scene, kept whole in one function so the page can make it again.
export function createStreet(canvas, hooks) {
  let auto = hooks.quality === "auto" ? new AutoLevel(FPS) : null;
  let qName = auto ? auto.level : hooks.quality,
    moving = hooks.moving;

  /* ---------- the shops: one function, parameters from plan.js ---------- */
  const STREET = planStreet(hooks.signs),
    SHOPS = STREET.shops,
    NEIGH = STREET.closed,
    X_END = STREET.end;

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
  const ART = buildArt(SHOPS.map((s) => [s.word, s.neon[0], s.neon[1]])),
    R = ART.R;
  const mkTex = (c, lin) => {
    const t = new THREE.CanvasTexture(c);
    t.flipY = false;
    t.magFilter = t.minFilter = lin ? THREE.LinearFilter : THREE.NearestFilter;
    t.generateMipmaps = false;
    t.colorSpace = THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    return t;
  };
  const texA = mkTex(ART.cA),
    texE = mkTex(ART.cE);

  /* ---------- channels: one number per light group, set each frame (flicker, blink, events) ---------- */
  const CH = {
    one: 0,
    post: 1,
    inLamp: 2,
    screen: 3,
    tv: 4,
    beacon: 5,
    bill: 6,
    billLamp: 7,
    vend: 8,
    warm: 9,
    teal: 10,
    nbSign: 11,
    tower: 12,
    nbWin: 13,
    bokeh: 14,
    blade: 15,
    lantern: 16,
    tubeL: 17,
    fridge: 18,
    hill: 20,
    cold: 21,
    drone: 22,
  };
  const NDRONE = 4; // channels 22 to 25
  SHOPS.forEach((S, i) => {
    const b = FIRST_CH + i * SHOP_CH;
    S.i = i;
    S.ch = {
      N: b,
      F: b + 1,
      ask: b + 2,
      parcel: b + 3,
      room: b + 4,
      beam: b + 5,
      fail: b + 6,
      subs: b + 7,
      seat: b + 8,
    };
  });
  const NCH4 = Math.ceil((FIRST_CH + SHOPS.length * SHOP_CH) / 4); // four to a uniform, so 24 shops fit a phone
  const chv = new Float32Array(NCH4 * 4).fill(1);
  const CH_GLSL = `uniform vec4 uCh[${NCH4}]; float chAt(float i){ int k = int(i + .5); return uCh[k / 4][k % 4]; }`;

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
  // people and leaves: light wraps around them and their outline catches it, so they do not sit as flat black shapes
  const SOFT = /^(walk|chat|boss|smoker|phoneGuy|sitter|pot|crown|vine|ivy|fgPlant)/;
  // s: { t: rect name, world: tile by metres, uv:[u0,v0,u1,v1], ch, an, a1, a2, a3, piv, cut, inside }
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
    if (s.world) {
      const fu = Math.floor(Math.min(uv[0], uv[2])),
        fv = Math.floor(Math.min(uv[1], uv[3]));
      uv = [uv[0] - fu + 1, uv[1] - fv + 1, uv[2] - fu + 1, uv[3] - fv + 1];
    }
    const flags =
      (s.cut ? 1 : 0) + (s.inside ? 2 : 0) + (SOFT.test(s.t) ? 4 : 0) + (s.world || s.tile ? 8 : 0);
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
      B.fx.push((s.ch || 0) + FLAG * flags, s.an || 0, s.a1 || 0, s.a2 || 0);
      B.piv.push(piv[0], piv[1], piv[2], s.a3 || 0);
    }
    B.idx.push(B.n, B.n + 1, B.n + 2, B.n, B.n + 2, B.n + 3);
    B.n += 4;
  }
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
  // a sprite standing on the ground facing the street; px: its art size in texels sets its size in metres
  const sprite = (B, t, x, y, z, s = {}) => {
    const r = R[t],
      fw = s.frames ? r.w / s.frames : r.w,
      w = (fw / TPM) * (s.k || 1),
      h = (r.h / TPM) * (s.k || 1);
    quad(
      B,
      [x - w / 2, y, z],
      [w, 0, 0],
      [0, h, 0],
      Object.assign({ t, cut: true }, s.frames ? { uv: [0, 0, 1 / s.frames, 1] } : {}, s),
    );
  };

  /* ---------- light sources for the painted light maps (static) ---------- */
  const LX0 = -34,
    LX1 = Math.ceil(X_END) + 6,
    LH = 24,
    LZ0 = -3,
    LZ1 = 18,
    LPM = 8,
    LMK = 3,
    BIG = 1.15; // what the maps cover, in metres; BIG: people on the pavement are drawn a little over life size
  // fac: [x, y, rx, ry, col, k]; gnd: [x, z, rx, rz, col, k] or a fan of light; aoF, aoG: corner shadow [x0, x1, y0 or z0, y1 or z1, k]
  const LM = { fac: [], gnd: [], aoF: [], aoG: [] };
  let W = Builder(); // what the building functions write into: the shops first, then the rest of the street
  const metal = { t: "metal", world: true },
    dark = { t: "darkMetal", world: true },
    blk = { t: "black" },
    side = { t: "concSide", world: true };
  const IN = (s) => Object.assign({}, s, { inside: true });
  const PAVE_Y = 0.15;
  const WINC = {
    winBlind: [1, 0.6, 0.28],
    winPlant: [0.3, 0.9, 0.85],
    winShadow: [1, 0.6, 0.28],
    winTV: [0.35, 0.55, 1],
    winCurtain: [1, 0.45, 0.2],
    winShelf: [1, 0.62, 0.3],
  };
  const WINCH = {
    winBlind: "warm",
    winPlant: "teal",
    winShadow: "warm",
    winTV: "tv",
    winCurtain: "warm",
    winShelf: "warm",
  };
  const WINDOWS = []; // lit upper windows, for halos
  const BOUNCE = 0.34;

  /* ---------- one building: a shop (S.ch) or a closed neighbour ---------- */
  // oxlint-disable-next-line complexity -- one building, foot to roof, in the order it is built.
  function building(S) {
    const B = W,
      ox = S.cx,
      hw = S.w / 2,
      H = S.floors * 4,
      D = S.depth,
      wall = { t: S.wall, world: true },
      q = rng(S.seed * 97);
    const X = (x) => x + ox,
      shop = !!S.ch;
    const WW = 1.25,
      WH = 1.625,
      nW = Math.max(2, Math.floor(S.w / 2)),
      winCx = [...Array(nW)].map((_, i) => -hw + 1.1 + (i * (S.w - 2.2)) / (nW - 1));
    const holes = [];
    let g0, g1, d0, d1;
    const GY0 = 0.3,
      GY1 = 3.3,
      DH = 2.4;
    if (!S.doorLeft) {
      g0 = -hw + 0.6;
      g1 = hw - 1.5;
      d0 = hw - 1.35;
      d1 = hw - 0.15;
    } else {
      d0 = -hw + 0.15;
      d1 = -hw + 1.35;
      g0 = -hw + 1.5;
      g1 = hw - 0.6;
    }
    if (shop) {
      holes.push([X(g0), GY0, X(g1), GY1]);
      holes.push([X(d0), 0, X(d1), DH]);
      S.g = [X(g0), X(g1), GY0, GY1];
      S.d = [X(d0), X(d1), 0.12, DH - 0.12];
    }
    const rows = [];
    for (let f = 1; f < S.floors; f++) rows.push(f * 4 + 1.6);
    for (const y of rows)
      for (const cx of winCx) holes.push([X(cx - WW / 2), y, X(cx + WW / 2), y + WH]);
    wallHoles(B, X(-hw), X(hw), 0, H, 0, holes, wall);
    quad(B, [X(-hw), 0, -D], [0, 0, D], [0, H, 0], side);
    quad(B, [X(hw), 0, 0], [0, 0, -D], [0, H, 0], side);
    quad(B, [X(-hw), H, 0], [S.w, 0, 0], [0, 0, -D], { t: "roof", world: true });
    box(B, X(-hw), H, -D, X(hw), H + 0.45, -D + 0.2, wall);
    box(B, X(-hw), H, -0.2, X(hw), H + 0.45, 0.05, wall);
    box(B, X(-hw), H, -D, X(-hw + 0.2), H + 0.45, 0, wall);
    box(B, X(hw - 0.2), H, -D, X(hw), H + 0.45, 0, wall);
    box(B, X(-hw - 0.05), H + 0.4, -D - 0.05, X(hw + 0.05), H + 0.5, 0.1, metal);
    for (let f = 1; f < S.floors; f++) {
      box(B, X(-hw - 0.05), f * 4 - 0.12, 0, X(hw + 0.05), f * 4, 0.14, wall);
      LM.aoF.push([X(-hw), X(hw), f * 4 - 1.1, f * 4 - 0.1, 0.65]);
    }
    // corner shadow: under the roof edge, along both side edges, where the wall meets the ground
    LM.aoF.push(
      [X(-hw), X(hw), H - 1.2, H + 0.1, 0.6],
      [X(-hw), X(-hw) + 0.7, 0, H, 0.45],
      [X(hw) - 0.7, X(hw), 0, H, 0.45],
      [X(-hw), X(hw), 0, 0.7, 0.5],
    );
    LM.aoG.push([X(-hw), X(hw), 0, 0.7, 0.6]);
    // upper windows: recess, back plate with the room, sill. Neighbours light theirs by chance.
    rows.forEach((y, ri) =>
      winCx.forEach((cx, ci) => {
        const x0 = X(cx - WW / 2),
          x1 = X(cx + WW / 2),
          d = -0.28;
        const lived = !shop && q() < S.litP;
        let name = "winDark";
        if (shop) name = S.lit[ri + "," + ci] || name;
        else if (lived)
          name = ["winBlind", "winPlant", "winCurtain", "winTV", "winShelf"][(q() * 5) | 0];
        quad(B, [x0, y, d], [WW, 0, 0], [0, WH, 0], {
          t: name,
          ch: name === "winDark" ? 0 : CH[WINCH[name]],
        });
        quad(B, [x0, y, 0], [0, 0, d], [0, WH, 0], side);
        quad(B, [x1, y, d], [0, 0, -d], [0, WH, 0], side);
        quad(B, [x0, y + WH, d], [WW, 0, 0], [0, 0, -d], side);
        quad(B, [x0, y, 0], [WW, 0, 0], [0, 0, d], side);
        box(B, x0 - 0.08, y - 0.1, 0, x1 + 0.08, y, 0.16, metal);
        if (name === "winShadow")
          quad(B, [X(cx) - 0.25, y + 0.05, d + 0.04], [0.5, 0, 0], [0, 1.12, 0], {
            t: "shadowMan",
            cut: true,
            an: 6,
            a1: 0.35,
            a2: 0.32,
          });
        if (name !== "winDark") {
          const c = WINC[name],
            k = shop ? 1 : 0.6;
          WINDOWS.push({ x: X(cx), y: y + WH / 2, c, ch: CH[WINCH[name]], k });
          LM.fac.push([X(cx), y + WH * 0.45, 1.6, 1.45, c, 0.8 * k]);
          LM.fac.push([X(cx), y - 0.25, 1.2, 0.5, c, 0.6 * k]);
        }
      }),
    );
    // balconies: slab, rail, a plant, laundry or vines
    (S.balc || []).forEach(([ri, ci], k) => {
      const cx = X(winCx[ci]),
        y = rows[ri] - 0.25,
        x0 = cx - 0.95,
        x1 = cx + 0.95,
        d = 0.95;
      box(B, x0, y - 0.15, 0, x1, y, d, wall);
      LM.aoF.push([x0 - 0.2, x1 + 0.2, y - 1.3, y - 0.1, 0.75]);
      quad(B, [x0, y, d], [x1 - x0, 0, 0], [0, 0.95, 0], { t: "rail", world: true, cut: true });
      quad(B, [x0, y, 0], [0, 0, d], [0, 0.95, 0], { t: "rail", world: true, cut: true });
      quad(B, [x1, y, d], [0, 0, -d], [0, 0.95, 0], { t: "rail", world: true, cut: true });
      sprite(B, k % 2 ? "potFern" : "potPalm", x0 + 0.5, y, 0.5, {
        an: 11,
        a1: 1.3,
        a2: k,
        piv: [0, y + 0.3, 0],
      });
      if (S.vines)
        for (let v = 0; v < (shop ? 1 : 3); v++)
          quad(
            B,
            [x0 + 0.2 + v * 0.62, y - 3.8 + v * 0.5, d + 0.02],
            [0.75, 0, 0],
            [0, 4.0 - v * 0.5, 0],
            { t: "vine", cut: true, an: 3, a1: 0.9 + v * 0.2, a2: v * 1.7, piv: [0, y, 0] },
          );
      else {
        cable(B, [x0, y + 1.2, 0.75], [x1, y + 1.2, 0.75], 0.06, 0.02, blk, 6);
        [
          ["shirt", 0.25, 0.62, 0.75],
          ["towel", 0.85, 0.5, 0.88],
          ["pants", 1.3, 0.56, 1.0],
        ].forEach(([t, x, w, h], j) =>
          quad(B, [x0 + x, y + 1.18 - h, 0.75], [w, 0, 0], [0, h, 0], {
            t,
            cut: true,
            an: 3,
            a1: 1.6 + j * 0.3,
            a2: j * 2.1 + k,
            piv: [0, y + 1.18, 0],
          }),
        );
      }
    });
    // air conditioners with turning fans and drips
    (S.ac || []).forEach(([ax, y]) => {
      const cx = X(ax);
      box(B, cx - 0.45, y, 0, cx + 0.45, y + 0.56, 0.5, {
        pz: { t: "acFront" },
        py: metal,
        px: metal,
        nx: metal,
        ny: metal,
      });
      LM.aoF.push([cx - 0.7, cx + 0.7, y - 0.8, y + 0.1, 0.7]);
      const fc = [cx - 0.45 + 0.48, y + 0.28, 0.51];
      quad(B, [fc[0] - 0.22, fc[1] - 0.22, fc[2]], [0.44, 0, 0], [0, 0.44, 0], {
        t: "acFan",
        cut: true,
        an: 1,
        a1: 7,
        piv: fc,
      });
      box(B, cx - 0.3, y - 0.12, 0.05, cx - 0.26, y, 0.45, blk);
      box(B, cx + 0.26, y - 0.12, 0.05, cx + 0.3, y, 0.45, blk);
      DRIPS.push([cx, y, 0.42]);
    });
    // pipes and cables on the facade
    box(B, X(hw - 0.3), 0, 0.02, X(hw - 0.18), H + 0.3, 0.14, metal);
    for (let k = 0; k < 2; k++)
      cable(
        B,
        [X(-hw), 3.92 - k * 0.05, 0.12 + k * 0.03],
        [X(hw), 3.9 - k * 0.04, 0.12 + k * 0.03],
        0.16 + k * 0.07,
        0.035,
        blk,
        10,
      );
    if (S.vines) {
      quad(B, [X(-hw) - 0.1, 0.4, 0.03], [2.4, 0, 0], [0, 2.4, 0], { t: "ivy", cut: true });
      quad(B, [X(hw) - 2.0, H - 3.2, 0.03], [2.2, 0, 0], [0, 2.2, 0], {
        t: "ivy",
        cut: true,
        uv: [1, 0, 0, 1],
      });
    }
    // weeds where the wall meets the pavement
    for (let x = -hw + 0.2; x < hw - 0.6; x += 1.2 + q() * 2)
      if (q() < 0.6)
        quad(B, [X(x), PAVE_Y, 0.04], [0.9, 0, 0], [0, 0.19, 0], {
          t: "weeds",
          cut: true,
          uv: [q() * 0.5, 0, q() * 0.5 + 0.4, 1],
        });
    // roof kit
    roofKit(S, X, hw, H, D, q);
    if (!shop) {
      closedGround(S, X, hw);
      return;
    }

    /* ----- the shop floor ----- */
    const ry1 = 3.9,
      rz = -(D - 0.8),
      rx0 = X(-hw + 0.2),
      rx1 = X(hw - 0.2),
      ch = S.ch;
    const wallT = { bar: "inWall", gym: "inWallGym", books: "inWallBook" }[S.room],
      floorT = S.room === "books" ? "inFloorW" : "inFloor";
    quad(B, [rx0, 0, rz], [rx1 - rx0, 0, 0], [0, ry1, 0], IN({ t: wallT, world: true }));
    quad(B, [rx0, 0, 0], [0, 0, rz], [0, ry1, 0], IN({ t: wallT, world: true }));
    quad(B, [rx1, 0, rz], [0, 0, -rz], [0, ry1, 0], IN({ t: wallT, world: true }));
    quad(B, [rx0, 0.01, 0], [rx1 - rx0, 0, 0], [0, 0, rz], IN({ t: floorT, world: true }));
    quad(B, [rx0, ry1, rz], [rx1 - rx0, 0, 0], [0, 0, -rz], IN({ t: "inCeil", world: true }));
    const C = X(0); // room centre
    if (S.room === "bar") {
      quad(B, [C - 3, 1.15, rz + 0.06], [6, 0, 0], [0, 1.75, 0], IN({ t: "shelf" }));
      box(B, C - 3.05, 1.1, rz, C + 3.05, 1.15, rz + 0.35, IN({ t: "wood", world: true }));
      box(B, C - 3.0, 0, -4.6, C + 2.2, 1.1, -4.0, {
        pz: IN({ t: "counter" }),
        py: IN({ t: "wood", world: true }),
        px: IN({ t: "wood", world: true }),
        nx: IN({ t: "wood", world: true }),
      });
      box(B, C - 3.05, 1.1, -4.65, C + 2.25, 1.16, -3.9, IN({ t: "wood", world: true }));
      for (const x of [-2.4, -1.3, -0.2, 0.9]) {
        box(B, C + x - 0.03, 0, -3.63, C + x + 0.03, 0.72, -3.57, IN(metal));
        box(B, C + x - 0.2, 0.72, -3.8, C + x + 0.2, 0.8, -3.4, IN({ t: "seat", world: true }));
      }
      for (const x of [-1.5, 1.4]) {
        box(B, C + x - 0.01, 3.2, -3.61, C + x + 0.01, 3.9, -3.59, IN(blk));
        box(B, C + x - 0.25, 2.9, -3.85, C + x + 0.25, 3.2, -3.35, IN({ t: "lampShade" }));
      }
      box(B, C - 2.9, 2.2, -4.56, C - 1.2, 3.15, -4.5, {
        pz: IN({ t: "screen", tile: true, ch: CH.screen, an: 7, a1: 0.3 }),
        nz: IN(blk),
        px: IN(blk),
        nx: IN(blk),
        py: IN(blk),
        ny: IN(blk),
      });
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2,
          c = Math.cos(a),
          s = Math.sin(a),
          sp = { t: "darkMetal", inside: true, an: 2, a1: 2.6, piv: [C, 3.6, -2.2] };
        const p0 = [C + c * 0.08, 3.58, -2.2 + s * 0.08],
          u = [c * 0.85, 0, s * 0.85],
          w = [-s * 0.16, 0, c * 0.16];
        quad(B, V.sub(p0, V.mul(w, 0.5)), u, w, sp);
      }
      S.roomLight = [
        [C - 1.5, 2.75, -3.6],
        [C + 1.4, 2.75, -3.6],
      ];
    } else if (S.room === "gym") {
      quad(B, [C - 3.3, 0.3, rz + 0.05], [4, 0, 0], [0, 1.75, 0], IN({ t: "gymRack", cut: true }));
      quad(B, [rx0 + 0.02, 0.5, -1.2], [0, 0, -3.6], [0, 2.4, 0], IN({ t: "mirror" }));
      box(B, C + 1.4, 0, rz, C + 2.4, 1.9, rz + 0.6, {
        pz: IN({ t: "fridge", ch: CH.fridge }),
        py: IN(metal),
        px: IN(metal),
        nx: IN(metal),
      });
      box(B, C - 2.0, 0, -3.2, C - 0.2, 0.45, -2.6, IN({ t: "seat", world: true }));
      box(B, C - 0.6, 0, -4.4, C + 1.4, 1.05, -3.9, {
        pz: IN({ t: "counter" }),
        py: IN({ t: "metal", world: true }),
        px: IN(dark),
        nx: IN(dark),
      });
      for (const x of [-2.2, 0, 2.2])
        box(B, C + x - 0.7, 3.82, -3.4, C + x + 0.7, 3.88, -3.3, IN({ t: "tube", ch: CH.cold }));
      S.roomLight = [
        [C - 0.5, 3.2, -3.4],
        [C + 1.6, 3.2, -4.2],
      ];
    } else {
      quad(B, [C - 3.6, 0, rz + 0.06], [7.2, 0, 0], [0, 3.5, 0], IN({ t: "books" }));
      quad(
        B,
        [rx1 - 0.02, 0, -1.4],
        [0, 0, -3.8],
        [0, 3.4, 0],
        IN({ t: "books", uv: [0, 0, 0.6, 1] }),
      );
      box(B, C - 0.4, 0, -3.9, C + 2.6, 1.0, -3.4, {
        pz: IN({ t: "counter" }),
        py: IN({ t: "wood", world: true }),
        px: IN({ t: "wood", world: true }),
        nx: IN({ t: "wood", world: true }),
      });
      box(B, C - 2.8, 0.7, -2.6, C - 1.0, 0.78, -1.6, IN({ t: "wood", world: true }));
      for (const [x, z] of [
        [-2.7, -2.5],
        [-1.1, -2.5],
        [-2.7, -1.7],
        [-1.1, -1.7],
      ])
        box(
          B,
          C + x - 0.03,
          0,
          z - 0.03,
          C + x + 0.03,
          0.7,
          z + 0.03,
          IN({ t: "wood", world: true }),
        );
      box(B, C - 2.1, 0.78, -2.2, C - 1.7, 1.12, -1.9, {
        pz: IN({ t: "banker", ch: CH.inLamp }),
        px: IN(blk),
        nx: IN(blk),
        py: IN(blk),
      });
      box(B, C - 0.01, 3.3, -3.0, C + 0.01, 3.9, -2.98, IN(blk));
      prism(B, C, -3.0, 0.32, 2.75, 3.3, 8, IN({ t: "lantern", ch: CH.lantern }));
      S.roomLight = [
        [C, 2.8, -3.0],
        [C + 1.6, 2.6, -4.6],
      ];
    }
    // the chats: eight places behind the glass, empty until a chat takes one; each holds a person and a manager, and
    // the seat's channel says which shows and what they do. Subagents carry boxes along the back wall.
    S.seats = SEAT_AT.map(([f, z]) => [S.g[0] + (S.g[1] - S.g[0]) * f, 0, z]);
    S.seats.forEach(([x, y, z], k) => {
      const seat = {
        cut: true,
        an: 12,
        a2: ch.seat + k,
        a3: 6,
        uv: [0, 0, 1 / 6, 1],
        piv: [k * 0.37 + S.i * 0.21, 0, 0],
      };
      quad(
        B,
        [x - 0.55, y, z],
        [1.1, 0, 0],
        [0, 2.2, 0],
        IN({ ...seat, t: "chat" + "ABCD"[(k + S.i) % 4], a1: 0 }),
      );
      quad(B, [x - 0.55, y, z], [1.1, 0, 0], [0, 2.2, 0], IN({ ...seat, t: "boss", a1: 1 }));
      for (const [half, state] of [
        [0, STATE.ask],
        [0.5, STATE.fail],
      ])
        quad(
          B,
          [x - 0.45, y + 2.1, z + 0.02],
          [0.9, 0, 0],
          [0, 0.9, 0],
          IN({
            t: "says",
            cut: true,
            an: 13,
            a1: state,
            a2: ch.seat + k,
            uv: [half, 0, half + 0.5, 1],
          }),
        );
    });
    for (let k = 0; k < 3; k++)
      walker(B, "walkE", C - 3.1, -(D - 1.6) + k * 0.35, 5.4, 0.6 + k * 0.08, 0.3 + k * 0.31, [
        ch.subs,
        k + 1,
      ]);
    // glass mullions, transom, riser, reveals
    box(B, S.g[0], 0, -0.05, S.g[1], GY0, 0.04, wall);
    const gw = S.g[1] - S.g[0];
    for (const f of [1 / 3, 2 / 3])
      box(B, S.g[0] + gw * f - 0.04, GY0, -0.05, S.g[0] + gw * f + 0.04, GY1, 0.03, dark);
    box(B, S.g[0], 2.52, -0.05, S.g[1], 2.58, 0.03, dark);
    box(B, S.g[0], GY0 - 0.04, -0.05, S.g[1], GY0, 0.05, dark);
    box(B, S.g[0], GY1, -0.05, S.g[1], GY1 + 0.05, 0.05, dark);
    quad(B, [S.g[0], GY0, 0], [0, 0, -0.06], [0, GY1 - GY0, 0], side);
    quad(B, [S.g[1], GY0, -0.06], [0, 0, 0.06], [0, GY1 - GY0, 0], side);
    quad(B, [X(d0), 0, 0], [0, 0, -0.3], [0, DH, 0], side);
    quad(B, [X(d1), 0, -0.3], [0, 0, 0.3], [0, DH, 0], side);
    quad(B, [X(d0), DH, 0], [d1 - d0, 0, 0], [0, 0, -0.3], side);
    if (S.open) {
      // the door stands open: its leaf swung in, the room's light falls out onto the street
      quad(B, [X(d1), 0, -0.3], [0, 0, -1.05], [0, DH - 0.05, 0], IN({ t: "doorLeaf" }));
      LM.gnd.push({ fan: [X(d0) + 0.05, X(d1) - 0.05, 0, 7.5, 2.6], c: S.glassCol, k: 2.4 });
      LM.fac.push([X((d0 + d1) / 2), 1.2, 1.6, 1.5, S.glassCol, 0.45]);
    } else quad(B, [X(d0), 0, -0.02], [d1 - d0, 0, 0], [0, DH, 0], { t: "door", cut: true });
    // one bounce, as a bake would give: the shop's own light and its neon come back off the wet ground onto the wall, dying toward the roof
    LM.fac.push(
      [ox, 2.6, hw + 2.2, 4.6, S.glassCol.map((v, k) => v * 0.6 + S.nc[k] * 0.4), BOUNCE],
      [ox, 6.2, hw + 1, 5.5, S.nc.map((v) => v * 0.8 + 0.1), BOUNCE * 0.55],
    );
    // the shop's light through the glass: a soft pool on the pavement and the wall
    LM.gnd.push({
      fan: [S.g[0] + 0.2, S.g[1] - 0.2, 0, 3.8, 1.2],
      c: S.glassCol,
      k: S.room === "gym" ? 0.55 : 0.7,
    });
    LM.fac.push([(S.g[0] + S.g[1]) / 2, 1.6, gw * 0.8, 2.4, S.glassCol, 0.4]);
    // awning (cloth) or a tiled canopy with tube lights under it
    const AX0 = X(-hw + 0.1),
      AX1 = X(hw - (S.doorLeft ? 0.1 : 1.3)),
      AZ = 1.35;
    if (S.awning !== "tiles") {
      const NS = 10,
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
          quad(B, p00, V.sub(p10, p00), V.sub(p01, p00), {
            t: S.awning,
            world: true,
            uv: [x0 - AX0, r0 * 1.5, x1 - AX0, r1 * 1.5],
          });
        }
      for (let i = 0; i < NS; i++) {
        const s0 = i / NS,
          s1 = (i + 1) / NS,
          x0 = AX0 + (AX1 - AX0) * s0,
          x1 = AX0 + (AX1 - AX0) * s1;
        quad(B, [x0, ay(s0, 1) - 0.25, AZ], [x1 - x0, ay(s1, 1) - ay(s0, 1), 0], [0, 0.25, 0], {
          t: S.awning + "Edge",
          world: true,
          cut: true,
          uv: [x0 - AX0, 0, x1 - AX0, 0.999],
        });
      }
      for (const x of [AX0 + 0.1, AX1 - 0.1])
        cable(B, [x, 3.7, 0.02], [x, 3.0, AZ], -0.05, 0.04, blk, 3);
      for (let i = 0; i < 10; i++)
        DRIPS.push([AX0 + ((AX1 - AX0) * (i + 0.5)) / 10, 3.0, AZ + 0.01, 2.9]);
    } else {
      const ax0 = X(-hw - 0.3),
        ax1 = X(hw + 0.3),
        y0 = 3.95,
        y1 = 3.25,
        zz = 1.6;
      quad(B, [ax0, y0, 0], [ax1 - ax0, 0, 0], [0, y1 - y0, zz], {
        t: "tiles",
        world: true,
        uv: [0, 0, (ax1 - ax0) * 0.5, zz * 1.1],
      });
      quad(B, [ax0, y1 - 0.18, zz], [ax1 - ax0, 0, 0], [0, 0.22, 0.02], {
        t: "tilesEdge",
        world: true,
        uv: [0, 0, ax1 - ax0, 0.999],
      });
      for (const x of [ax0 + 0.15, ax1 - 0.15])
        box(B, x - 0.05, 0, zz - 0.15, x + 0.05, y1, zz - 0.05, { t: "wood", world: true });
      for (let i = 0; i < 4; i++) {
        const x = ax0 + 0.6 + (i * (ax1 - ax0 - 1.2)) / 3;
        box(B, x - 0.45, 3.42, 0.6, x + 0.45, 3.46, 0.68, { t: "tube", ch: CH.tubeL });
        LM.fac.push([x, 3.1, 1.2, 1.1, [1, 0.82, 0.55], 0.35]);
        LM.gnd.push([x, 1.0, 1.4, 1.1, [1, 0.8, 0.5], 0.3]);
      }
      for (let i = 0; i < 12; i++)
        DRIPS.push([ax0 + ((ax1 - ax0) * (i + 0.5)) / 12, y1 - 0.15, zz + 0.02, y1 - 0.1]);
    }
    // neon word on a dark board, one letter flickers
    const nl = S.word.length,
      bw = Math.max(nl, 3) * 0.92 + 0.35,
      bx = X(0) - bw / 2 + (S.doorLeft ? 0.4 : -0.4),
      by = S.awning === "tiles" ? 4.24 : 4.14;
    box(B, bx, by, 0.05, bx + bw, by + 1.24, 0.16, {
      pz: { t: "neonBoard" },
      py: dark,
      ny: dark,
      px: dark,
      nx: dark,
    });
    for (let i = 0; i < nl; i++)
      quad(
        B,
        [bx + 0.26 + (Math.max(nl, 3) - nl) * 0.46 + i * 0.92, by + 0.08, 0.2],
        [0.75, 0, 0],
        [0, 1.08, 0],
        { t: "neon" + S.i + "_" + i, cut: true, ch: i === Math.min(S.flick, nl - 1) ? ch.F : ch.N },
      );
    for (const x of [bx + 0.3, bx + bw - 0.3])
      box(B, x - 0.03, by + 0.12, 0, x + 0.03, by + 0.18, 0.2, blk);
    S.neonAt = [bx + bw / 2, by + 0.6, 0.9];
    if (S.blade) {
      const c = [X(-hw) + 0.15, by + 0.42, 0.75],
        hb = 0.4,
        a = 0.9,
        u = [Math.sin(a) * 2 * hb, 0, Math.cos(a) * 2 * hb];
      const o = [c[0] - u[0] / 2, c[1], c[2] - u[2] / 2];
      const n = [-Math.cos(a) * 0.03, 0, Math.sin(a) * 0.03];
      quad(B, V.add(o, n), u, [0, 4, 0], { t: "blade", ch: CH.blade });
      quad(B, V.add(V.sub(o, n), u), V.mul(u, -1), [0, 4, 0], { t: "blade", ch: CH.blade });
      box(B, X(-hw), by + 0.8, 0, X(-hw) + 0.3, by + 0.86, 0.6, blk);
      box(B, X(-hw), by + 4.0, 0, X(-hw) + 0.3, by + 4.06, 0.6, blk);
      S.bladeAt = [c[0] + 0.25, c[1] + 2, c[2] + 0.4];
    }
    if (S.awning === "tiles") {
      // a red vertical sign and a lantern by the open door, as in the stills
      box(B, X(hw) - 0.05, 5.0, 0.05, X(hw) + 0.6, 7.6, 0.25, {
        pz: { t: "vsign", ch: CH.lantern },
        nz: dark,
        px: dark,
        nx: dark,
        py: dark,
        ny: dark,
      });
      box(B, X(d1) + 0.35 - 0.01, 3.25, 1.0, X(d1) + 0.35 + 0.01, 3.4, 1.02, blk);
      prism(B, X(d1) + 0.35, 1.0, 0.3, 2.65, 3.25, 8, { t: "lantern", ch: CH.lantern });
      S.lanternAt = [X(d1) + 0.35, 2.95, 1.0];
    }
    // plants by the door, the parcel when work is done
    if (S.room === "gym") {
      sprite(B, "potTall", X(d0) - 0.4, PAVE_Y, 0.35, {
        an: 11,
        a1: 1.1,
        piv: [0, PAVE_Y + 0.4, 0],
      });
      sprite(B, "potTall", X(d1) + 0.2, PAVE_Y, 0.4, {
        an: 11,
        a1: 1.3,
        a2: 1,
        piv: [0, PAVE_Y + 0.4, 0],
      });
    } else if (S.room === "bar")
      sprite(B, "potFern", S.g[0] + 0.5, PAVE_Y, 0.3, {
        k: 1.4,
        an: 11,
        a1: 1.2,
        piv: [0, PAVE_Y + 0.4, 0],
      });
    else {
      sprite(B, "potPalm", X(d1) + 0.9, PAVE_Y, 0.45, {
        k: 1.2,
        an: 11,
        a1: 0.9,
        piv: [0, PAVE_Y + 0.6, 0],
      });
      sprite(B, "potFern", X(d1) + 1.6, PAVE_Y, 0.3, {
        an: 11,
        a1: 1.3,
        piv: [0, PAVE_Y + 0.3, 0],
      });
      sprite(B, "potFern", S.g[1] - 0.3, PAVE_Y, 0.3, {
        k: 1.2,
        an: 11,
        a1: 1.1,
        a2: 2,
        piv: [0, PAVE_Y + 0.3, 0],
      });
    }
    const px0 = S.doorLeft ? X(d1) + 0.05 : X(d0) - 0.55;
    box(B, px0, PAVE_Y, 0.15, px0 + 0.45, PAVE_Y + 0.32, 0.5, { t: "parcel", ch: ch.parcel });
    box(B, px0 + 0.05, PAVE_Y + 0.32, 0.2, px0 + 0.35, PAVE_Y + 0.5, 0.45, {
      t: "parcel",
      ch: ch.parcel,
    });
    S.parcelAt = [px0 + 0.22, PAVE_Y + 0.45, 0.6];
    // posters on the piers
    quad(B, [S.doorLeft ? X(hw) - 0.55 : X(-hw) + 0.08, 0.9, 0.01], [0.48, 0, 0], [0, 0.72, 0], {
      t: "poster" + (S.seed % 4),
      cut: true,
    });
  }

  /* ---------- ground floors of closed neighbours ---------- */
  function closedGround(S, X, hw) {
    const B = W;
    if (S.ground === "stair") {
      quad(B, [X(-hw) + 0.4, 0.0, 0.02], [1.25, 0, 0], [0, 2.4, 0], { t: "stairDoor" });
      box(B, X(-hw) + 0.3, 0, 0, X(-hw) + 1.75, PAVE_Y + 0.18, 0.55, {
        t: "concSide",
        world: true,
      });
      box(B, X(-hw) + 0.3, 0, 0.55, X(-hw) + 1.75, PAVE_Y + 0.08, 0.85, {
        t: "concSide",
        world: true,
      });
      quad(B, [X(-hw) + 2.0, 0.3, 0.02], [1.8, 0, 0], [0, 2.2, 0], {
        t: "shutterTag",
        uv: [0, 0, 0.45, 1],
      });
      box(B, X(-hw) + 0.95, 2.6, 0.02, X(-hw) + 1.1, 2.7, 0.15, { t: "white", ch: CH.inLamp });
      LM.fac.push([X(-hw) + 1.0, 2.3, 1.2, 1.4, [1, 0.7, 0.4], 0.4]);
      LM.gnd.push([X(-hw) + 1.0, 0.8, 1.3, 1.0, [1, 0.7, 0.4], 0.35]);
      PEOPLE.push(["sitter", X(-hw) + 1.0, PAVE_Y + 0.05, 0.62, 4, 0.5]);
    } else {
      const w = S.w - 1.6;
      quad(B, [X(-hw) + 0.4, 0.0, 0.02], [w * 0.6, 0, 0], [0, 2.8, 0], {
        t: S.ground,
        world: true,
        tpm: S.ground === "shutterTag" ? 16 : 13,
        ch: S.ground === "shutterHalf" ? CH.nbSign : 0,
      });
      quad(B, [X(-hw) + 0.5 + w * 0.6, 0.0, 0.02], [1.2, 0, 0], [0, 2.4, 0], { t: "stairDoor" });
      if (S.ground === "shutterHalf") {
        LM.gnd.push({
          fan: [X(-hw) + 0.6, X(-hw) + 0.2 + w * 0.6, 0, 3.0, 1.0],
          c: [1, 0.62, 0.3],
          k: 0.6,
        });
        quad(B, [X(-hw) + 0.6, 3.0, 0.05], [2.2, 0, 0], [0, 0.7, 0], {
          t: "boxSign",
          ch: CH.nbSign,
        });
        LM.fac.push([X(-hw) + 1.7, 3.3, 2.2, 1.0, [0.9, 0.85, 0.7], 0.25]);
        SIGNS.push(
          [X(-hw) + 1.7, 3.35, 3.4, 1.6, [0.8, 0.75, 0.55]],
          [X(-hw) + 0.4 + w * 0.3, 1.2, w * 0.6, 2, [1, 0.6, 0.25]],
        );
      } else {
        quad(B, [X(-hw) + 1.0, 3.0, 0.05], [0.5, 0, 0], [0, 2.0, 0], { t: "vsign", ch: CH.nbSign });
        LM.fac.push([X(-hw) + 1.25, 4.0, 1.0, 1.6, [1, 0.25, 0.15], 0.25]);
        SIGNS.push([X(-hw) + 1.25, 4.0, 1.4, 2.8, [1, 0.2, 0.1]]);
      }
    }
  }

  /* ---------- roofs: tanks, antennas, a garden, a billboard ---------- */
  function roofKit(S, X, hw, H, D, q) {
    const B = W;
    const ant = (x, z, k = 1) => {
      quad(B, [x - 1 * k, H, z], [2 * k, 0, 0], [0, 2.5 * k, 0], {
        t: q() < 0.5 ? "antenna" : "antenna2",
        cut: true,
      });
    };
    if (S.roof === "tank") {
      for (const [x, z] of [
        [2.2, -3.4],
        [3.4, -3.4],
        [2.2, -4.6],
        [3.4, -4.6],
      ])
        box(B, X(x) - 0.05, H, z - 0.05, X(x) + 0.05, H + 1.3, z + 0.05, {
          t: "rust",
          world: true,
        });
      prism(
        B,
        X(2.8),
        -4,
        0.85,
        H + 1.3,
        H + 2.8,
        10,
        { t: "tank", world: true },
        { t: "roof", world: true },
      );
      box(B, X(-3.66), H + 3.6, -1.66, X(-3.54), H + 3.72, -1.54, { t: "white", ch: CH.beacon });
      box(B, X(-3.63), H, -1.63, X(-3.57), H + 3.6, -1.57, metal);
      box(B, X(1.6), H, -6.9, X(3.9), H + 2.3, -5.4, side);
      box(B, X(1.5), H + 2.3, -7.0, X(4.0), H + 2.42, -5.3, metal);
      quad(B, [X(2.3), H, -5.38], [0.9, 0, 0], [0, 2.0, 0], { t: "shutter" });
      box(B, X(2.65), H + 2.05, -5.4, X(2.85), H + 2.15, -5.25, { t: "white", ch: CH.inLamp });
      quad(B, [X(-3.4), H + 1.1, -3.0], [4.8, 0, 0], [0, 1.8, 0], { t: "bill", ch: CH.bill });
      box(B, X(-3.5), H + 1.0, -3.12, X(1.5), H + 1.1, -3.02, metal);
      box(B, X(-3.5), H + 2.9, -3.12, X(1.5), H + 3.0, -3.02, metal);
      for (const x of [-3.0, 1.0]) {
        box(B, X(x) - 0.05, H, -3.2, X(x) + 0.05, H + 1.0, -3.1, metal);
        box(B, X(x) - 0.04, H, -3.9, X(x) + 0.04, H + 1.0, -3.8, metal);
      }
      for (let k = 0; k < 6; k++) {
        const x = X(-3.0 + k * 0.8);
        box(B, x - 0.1, H + 3.0, -2.66, x + 0.1, H + 3.08, -2.5, metal);
      }
      ant(X(-1.5), -5.5);
      ant(X(0.5), -6.4, 0.8);
      S.beaconAt = [X(-3.6), H + 3.9, -1.6];
      S.billAt = [X(-1.0), H + 3.4, -2.4];
      S.hutAt = [X(2.75), H + 1.9, -4.9];
    } else if (S.roof === "garden") {
      for (const [t, x, z, k] of [
        ["potPalm", -3.0, -1.0, 1.3],
        ["potFern", -2.0, -0.8, 1.2],
        ["potTall", 2.8, -1.0, 1.2],
        ["potFern", 3.3, -2.5, 1],
        ["potPalm", 0.8, -5.5, 1.2],
      ])
        sprite(B, t, X(x), H, z, { k, an: 11, a1: 1.2, a2: x, piv: [0, H + 0.4, 0] });
      for (const x of [-1.5, 1.5])
        for (const z of [-2, -4.5])
          box(B, X(x) - 0.05, H, z - 0.05, X(x) + 0.05, H + 2.4, z + 0.05, {
            t: "wood",
            world: true,
          });
      box(B, X(-1.6), H + 2.4, -4.6, X(1.6), H + 2.48, -1.9, { t: "wood", world: true });
      const a = [X(-1.5), H + 2.35, -2],
        b = [X(1.5), H + 2.35, -4.5];
      cable(B, a, b, 0.25, 0.02, blk, 8);
      for (let i = 1; i < 7; i++) {
        const t = i / 7,
          c = [
            a[0] + (b[0] - a[0]) * t,
            a[1] - Math.sin(Math.PI * t) * 0.25,
            a[2] + (b[2] - a[2]) * t,
          ];
        box(B, c[0] - 0.05, c[1] - 0.12, c[2] - 0.05, c[0] + 0.05, c[1] - 0.02, c[2] + 0.05, {
          t: "white",
          ch: CH.inLamp,
        });
        BULBS.push([c[0], c[1] + 0.06, c[2], 0.6]);
      }
      box(B, X(-1.0), H, -3.6, X(0.8), H + 0.45, -3.1, { t: "wood", world: true });
      cable(B, [X(-3.8), H + 1.6, -5.5], [X(3.8), H + 1.6, -5.5], 0.1, 0.02, blk, 6);
      [
        ["shirt", -2.5],
        ["towel", -1.2],
        ["shirt", 0.3],
        ["pants", 1.8],
      ].forEach(([t, x], j) =>
        quad(B, [X(x), H + 1.6 - 0.8, -5.5], [0.6, 0, 0], [0, 0.8, 0], {
          t,
          cut: true,
          an: 3,
          a1: 1.4 + j * 0.2,
          a2: j,
          piv: [0, H + 1.6, 0],
        }),
      );
      S.hutAt = [X(0), H + 2.2, -3.2];
    } else if (S.roof === "antennas") {
      for (let i = 0; i < 7; i++) ant(X(-3.4 + i * 1.1 + q() * 0.4), -1 - q() * 5, 0.8 + q() * 0.7);
      for (let i = 0; i < 3; i++) {
        const x = X(-3 + i * 2.6),
          z = -2 - i * 1.4;
        quad(B, [x, H + 0.2, z], [0.75, 0, 0], [0, 0.75, 0], { t: "dish", cut: true });
      }
      box(B, X(1.0), H, -6.6, X(3.2), H + 1.1, -5.2, metal);
      box(B, X(-3.4), H, -5.5, X(-2.6), H + 0.6, -4.8, {
        pz: { t: "acFront" },
        py: metal,
        px: metal,
        nx: metal,
      });
      box(B, X(0.06), H + 4.5, -3.06, X(0.18), H + 4.62, -2.94, { t: "white", ch: CH.beacon });
      box(B, X(0.09), H, -3.03, X(0.15), H + 4.5, -2.97, metal);
      S.beaconAt = [X(0.12), H + 4.8, -3];
      {
        const a = [X(-3.7), H + 2.0, -0.5],
          b = [X(3.7), H + 1.7, -1.2];
        cable(B, a, b, 0.35, 0.02, blk, 10);
        for (let i = 1; i < 9; i++) {
          const t = i / 9,
            c = [
              a[0] + (b[0] - a[0]) * t,
              a[1] + (b[1] - a[1]) * t - Math.sin(Math.PI * t) * 0.35,
              a[2] + (b[2] - a[2]) * t,
            ];
          box(B, c[0] - 0.05, c[1] - 0.14, c[2] - 0.05, c[0] + 0.05, c[1] - 0.04, c[2] + 0.05, {
            t: "white",
            ch: CH.inLamp,
          });
          BULBS.push([c[0], c[1] + 0.04, c[2], 0.7]);
        }
      }
      box(B, X(1.0) + 0.9, H + 1.1, -5.19, X(1.0) + 1.5, H + 1.2, -5.1, {
        t: "white",
        ch: CH.inLamp,
      });
      BULBS.push([X(1.0) + 1.2, H + 1.3, -5.0, 0.8]);
      for (let k = 0; k < 3; k++)
        cable(
          B,
          [X(0.12), H + 4.2 - k * 0.3, -3],
          [X(-14 + k * 30), H - 2 - k, 3 + k * 2],
          1.0 + k * 0.4,
          0.04,
          blk,
          14,
        );
    } else {
      for (let i = 0; i < Math.round(S.w / 3); i++)
        ant(X(-hw + 1 + i * 3 + q()), -1.5 - q() * (D - 3), 0.7 + q() * 0.6);
      if (q() < 0.7)
        prism(
          B,
          X(hw - 2),
          -D / 2,
          0.7,
          H + 0.2,
          H + 1.6,
          8,
          { t: "tank", world: true },
          { t: "roof", world: true },
        );
    }
  }

  /* ---------- people on the street and in the back rooms ---------- */
  const PEOPLE = []; // [sheet, x, y, z, frames, speed]
  // where a shop's chats stand behind the glass: how far along it, and how deep; the first ones are the best seen
  const SEAT_AT = [
    [0.5, -0.7],
    [0.22, -0.7],
    [0.78, -0.7],
    [0.36, -1.45],
    [0.64, -1.45],
    [0.08, -1.45],
    [0.92, -1.45],
    [0.5, -2.1],
  ];
  // a walker: side-view sheet, walks x0..x0+range and back, flips at the ends. back: [channel, number]: a subagent in
  // a shop's back room, there while the channel counts that many
  function walker(B, t, x0, z, range, speed, phase, back) {
    const r = R[t],
      fw = r.w / 6 / TPM,
      h = r.h / TPM;
    const k = back ? 1 : BIG;
    quad(B, [x0 - (fw * k) / 2, back ? 0 : PAVE_Y, z], [fw * k, 0, 0], [0, h * k, 0], {
      t,
      cut: true,
      inside: !!back,
      uv: [0, 0, 1 / 6, 1],
      an: 8,
      a1: speed,
      a2: range,
      piv: [phase, back ? back[1] : 0, back ? back[0] : 0],
      a3: 6,
    });
  }
  const DRIPS = [],
    BULBS = [],
    DRONES = [],
    SIGNS = [];

  /* ---------- build ---------- */
  // the shops go into their own mesh, in order from left to right, so one draw covers only the ones in the frame
  const LAMPS = [
    [-5.0, -1],
    [17.4, 1],
  ]; // further on, a lamp stands in a gap between two shops, never in front of a sign
  {
    const gaps = [
      ...STREET.closed.filter((c) => c.ground === "stair" && c.cx > 18).map((c) => c.cx),
      ...STREET.alleys.map((x) => x + 1.25),
    ];
    let last = 17.4;
    for (const x of gaps.sort((a, b) => a - b))
      if (x - last > 13 && x < X_END - 4) {
        LAMPS.push([x - 0.5, 1]);
        last = x;
      }
  }
  const CHUNKS = SHOPS.map((S, i) => {
    const from = W.idx.length,
      hw = S.w / 2;
    let a = S.cx - hw - 1.5,
      b = S.cx + hw + 1.5;
    building(S);
    if (i > 2) {
      const x = S.cx - hw - 2;
      walker(
        W,
        ["walkB", "walkD", "walkA", "walkC"][i % 4],
        x,
        [1.55, 2.2, 1.15][i % 3],
        S.w + 4,
        0.8 + (i % 3) * 0.17,
        (i * 0.37) % 1,
      );
      a = x - 1;
      b = x + S.w + 5;
      if (S.open) PEOPLE.push(["smoker", S.d[1] + 0.45, PAVE_Y, 0.55, 4, 0.45]);
      else if (i % 2) PEOPLE.push(["phoneGuy", S.cx + 1.6, PAVE_Y, 1.0, 4, 0.35]);
    }
    return [a, b, from, W.idx.length - from];
  });
  const WS = W;
  W = Builder();
  NEIGH.forEach(building);
  {
    const B = W;
    for (const x of STREET.alleys)
      quad(B, [x, 0, -6], [2.5, 0, 0], [0, 8, 0], { t: "nbWall", world: true });
    // the alley between FITUP and PASEO: back wall, a door with a dim bulb, steam
    quad(B, [-7, 0, -6], [2.5, 0, 0], [0, 10, 0], { t: "nbWall", world: true });
    quad(B, [-6.2, 0, -5.98], [1.0, 0, 0], [0, 2.2, 0], { t: "stairDoor" });
    box(B, -5.78, 2.4, -5.98, -5.62, 2.5, -5.8, { t: "white", ch: CH.inLamp });
    cable(B, [-7, 6.5, -3], [-4.5, 6.2, -3.5], 0.3, 0.03, blk, 6);
    cable(B, [-7, 5.2, -1], [-4.5, 5.6, -2], 0.4, 0.03, blk, 6);
    // kerbs (the street itself is drawn by its own shader)
    const curb = { t: "curb", world: true };
    box(B, -80, 0, 2.92, X_END + 60, PAVE_Y, 3.08, { pz: side, py: metal });
    box(B, -80, 0, 6.82, X_END + 60, PAVE_Y + 0.02, 7.2, { nz: side, py: curb }); // a pale stone edge: where the road ends and the near pavement starts
    for (let x = -30; x < X_END + 2; x += 1.7 + Math.abs(Math.sin(x * 3)) * 2)
      quad(B, [x, PAVE_Y, 2.9], [0.8, 0, 0], [0, 0.17, 0], {
        t: "weeds",
        cut: true,
        uv: [0.5, 0, 0.9, 1],
      });
    // lamp posts with cold cones
    for (const [px, arm] of LAMPS) {
      box(B, px - 0.06, 0, 2.54, px + 0.06, 6.3, 2.66, dark);
      box(
        B,
        Math.min(px, px + arm * 1.1),
        6.2,
        2.56,
        Math.max(px, px + arm * 1.1),
        6.28,
        2.64,
        dark,
      );
      const hx = px + arm * 0.9;
      box(B, hx - 0.25, 6.02, 2.42, hx + 0.25, 6.2, 2.78, {
        py: dark,
        pz: dark,
        nz: dark,
        px: dark,
        nx: dark,
        ny: { t: "white", ch: CH.post },
      });
      LM.gnd.push([hx, 2.6, 2.6, 2.0, [0.55, 0.72, 1.0], 0.75]);
      LM.fac.push([hx, 1.5, 2.6, 3.2, [0.5, 0.7, 1.0], 0.35]);
    }
    // a tree in a grate at the alley mouth, lit by the lamp
    quad(B, [-6.4, PAVE_Y + 0.005, 2.3], [1.0, 0, 0], [0, 0, -1.0], { t: "grate" });
    box(B, -5.97, PAVE_Y, 1.73, -5.83, 3.6, 1.87, { t: "bark", world: true });
    for (const [x, y, z, w, h, ph] of [
      [-7.6, 2.9, 1.9, 3.4, 2.8, 0],
      [-7.2, 4.1, 1.6, 2.8, 2.4, 1.3],
      [-6.9, 3.3, 2.15, 2.4, 2.0, 2.1],
      [-7.4, 2.4, 1.5, 3.0, 2.2, 3.0],
    ])
      quad(B, [x, y, z], [w, 0, 0.1], [0, h, 0], {
        t: "crown",
        cut: true,
        an: 11,
        a1: 0.8,
        a2: ph,
        piv: [0, y - 0.2, 0],
        uv: ph > 1.5 ? [1, 0, 0, 1] : [0, 0, 1, 1],
      });
    // street things: vending machine, bins, bicycle, scooter
    box(B, -16.7, 0, 0.05, -15.8, 1.85, 0.8, {
      pz: { t: "vend", ch: CH.vend },
      py: metal,
      px: metal,
      nx: metal,
    });
    LM.gnd.push([-16.25, 1.3, 1.5, 1.2, [0.4, 0.8, 1.0], 0.5]);
    LM.fac.push([-16.25, 1.0, 1.5, 1.4, [0.4, 0.8, 1.0], 0.3]);
    for (const x of [-8.0, 9.2])
      box(B, x - 0.28, PAVE_Y, 0.25, x + 0.28, 1.0, 0.8, {
        pz: { t: "bin" },
        py: dark,
        px: { t: "bin" },
        nx: { t: "bin" },
      });
    quad(B, [-3.3, PAVE_Y, 2.55], [1.75, 0, 0], [0, 1.12, 0], { t: "bike", cut: true });
    quad(B, [19.0, PAVE_Y, 2.45], [1.75, 0, 0], [0, 1.12, 0], { t: "scooter", cut: true });
    // people outside: walkers, the smoker in the open door, a man on his phone under the awning
    walker(B, "walkA", -14, 1.55, 13, 1.05, 0.1);
    walker(B, "walkB", -1, 2.2, 15, 0.85, 0.55);
    walker(B, "walkC", -24, 2.55, 40, 1.25, 0.3);
    walker(B, "walkD", 3, 1.15, 13, 0.95, 0.8);
    PEOPLE.push(["smoker", SHOPS[2].d[1] + 0.45, PAVE_Y, 0.55, 4, 0.45]);
    PEOPLE.push(["phoneGuy", 2.1, PAVE_Y, 1.0, 4, 0.35]);
    for (const [t, x, y, z, n, sp] of PEOPLE) {
      quad(B, [x - 0.5 * BIG, y, z], [BIG, 0, 0], [0, 2 * BIG, 0], {
        t,
        cut: true,
        uv: [0, 0, 1 / n, 1],
        an: 4,
        a1: sp,
        a2: x,
        a3: n,
      });
      LM.aoG.push([x - 0.45, x + 0.45, z - 0.25, z + 0.3, 0.7]);
    }
    // drones: the scheduled runs, hovering over two shops
    // drones: scheduled runs, one each up to NDRONE
    [
      [-10.5, 10.2, 1.2, 0],
      [4.6, 15.0, 0.6, 2],
      [-3.5, 17.2, 0.8, 4],
      [18.2, 12.4, 1.0, 1],
    ].forEach(([x, y, z, ph], k) => {
      quad(B, [x - 0.6, y, z], [1.2, 0, 0], [0, 0.48, 0], {
        t: "drone",
        cut: true,
        an: 9,
        a1: 0.5,
        a2: ph,
        piv: [1.4, 0, 0.5],
        ch: CH.drone + k,
      });
      DRONES.push([x, y + 0.2, z, ph, CH.drone + k]);
    });
    // a string of warm bulbs over the street between FITUP and the stair house, another over BIBLE's door
    const string = (a, b, sag, n) => {
      cable(B, a, b, sag, 0.03, blk, 18);
      const p = (t) => [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t - Math.sin(Math.PI * t) * sag,
        a[2] + (b[2] - a[2]) * t,
      ];
      for (let i = 1; i < n; i++) {
        const c = p(i / n);
        BULBS.push([c[0], c[1], c[2], 1]);
        box(B, c[0] - 0.06, c[1] - 0.2, c[2] - 0.06, c[0] + 0.06, c[1] - 0.08, c[2] + 0.06, {
          t: "white",
          ch: CH.inLamp,
        });
        LM.gnd.push([c[0], Math.min(c[2], 6.5), 0.9, 0.9, [1, 0.7, 0.35], 0.12]);
        if (c[2] < 2.5) LM.fac.push([c[0], c[1] - 0.5, 0.8, 0.9, [1, 0.7, 0.35], 0.18]);
      }
    };
    string([-14.8, 7.2, 0.3], [4.5, 8.2, 6.8], 1.3, 14);
    string([8.6, 4.6, 1.6], [16.4, 4.8, 1.6], 0.35, 8);
    // a second row of blocks behind the street, then far towers and hills in the haze
    const q = rng(77);
    const far = [
        [-42, -27, 13, -11],
        [-19, -6, 10, -15],
        [-5, 6, 9, -18],
        [8, 21, 12, -16],
        [27, 44, 12, -11],
        [-32, -14, 19, -34],
        [2, 20, 21, -40],
        [24, 40, 17, -30],
      ],
      rows = [];
    for (let o = 0; 44 + o - 88 < X_END + 16; o += 88)
      far.forEach(([a, b, h, z]) => rows.push([a + o, b + o, h, z]));
    for (const [x0, x1, h, z] of rows) {
      quad(B, [x0, 0, z], [x1 - x0, 0, 0], [0, h, 0], { t: "nbWin", world: true, ch: CH.nbWin });
      quad(B, [x0, h, z], [x1 - x0, 0, 0], [0, 0, -8], { t: "roof", world: true });
      for (let i = 0; i < (x1 - x0) / 3; i++)
        quad(B, [x0 + 1 + i * 3 + q(), h, z - 1 - q() * 4], [2, 0, 0], [0, 2.5 + q() * 1.5, 0], {
          t: q() < 0.5 ? "antenna" : "antenna2",
          cut: true,
        });
      if (q() < 0.6)
        quad(B, [x0 + 1, h - 5, z + 0.05], [0.6, 0, 0], [0, 2.4, 0], { t: "vsign", ch: CH.nbSign });
    }
    for (let i = 0; i < 26 + (X_END - 28) / 16; i++) {
      const x = -200 + i * 16 + q() * 6,
        zz = -110 - q() * 90,
        w = 10 + q() * 14,
        h = 24 + q() * 42;
      const tw = { t: "tower", world: true, tpm: 3, ch: CH.tower };
      box(B, x, 0, zz - w * 0.6, x + w, h, zz, { pz: tw, px: tw, nx: tw });
    }
    quad(B, [-300, -0.02, -12], [600, 0, 0], [0, 0, -240], { t: "roof", world: true, tpm: 2 });
    quad(B, [-420, -2, -230], [840, 0, 0], [0, 75, 0], {
      t: "hills",
      world: true,
      tpm: 0.6,
      ch: CH.hill,
      cut: true,
    });
  }
  /* ---------- near pavement: the dark front edge, standing on the pavement on the camera's side of the road ---------- */
  // Out of reach of the shop lights, so they read as dark shapes; depth blur softens them. Each one has a base on the
  // ground: the left planter stands near the curb; the right pots stand in the pool of one short lamp post. Both groups
  // sit at the frame's sides so no shop front is covered. In the middle only low things, under the shop fronts in the
  // frame: that is what a tall phone sees. The same set repeats down a longer street.
  const NEAR_LAMPS = [];
  for (let o = 0; o < X_END - 20; o += 32) {
    box(W, o - 9.9, PAVE_Y, 8.5, o - 7.9, PAVE_Y + 0.55, 9.2, {
      pz: side,
      px: side,
      nx: side,
      py: blk,
    });
    if (!o)
      quad(W, [o - 10.1, PAVE_Y + 0.4, 8.85], [2.4, 0, 0], [0, 2.4, 0], {
        t: "fgPlant",
        cut: true,
        an: 11,
        a1: 0.9,
        a2: 0.4,
        piv: [0, PAVE_Y + 0.6, 0],
      });
    sprite(W, "potFern", o - 7.3, PAVE_Y, 9.0, {
      k: 1.4,
      an: 11,
      a1: 1.2,
      a2: 2,
      piv: [0, PAVE_Y + 0.4, 0],
    });
    sprite(W, "potFern", o - 2.5, PAVE_Y, 9.1, {
      k: 1.05,
      an: 11,
      a1: 1.1,
      a2: 4,
      piv: [0, PAVE_Y + 0.4, 0],
    });
    box(W, o + 1.7, PAVE_Y, 8.7, o + 2.6, PAVE_Y + 0.5, 9.3, { t: "wood", world: true });
    sprite(W, "potFern", o + 2.15, PAVE_Y + 0.5, 9.0, {
      k: 0.75,
      an: 11,
      a1: 1.3,
      a2: 5,
      piv: [0, PAVE_Y + 0.7, 0],
    });
    LM.aoG.push(
      [o - 10.1, o - 7.7, 8.3, 9.6, 0.7],
      [o - 7.9, o - 6.7, 8.7, 9.4, 0.7],
      [o - 3.0, o - 2.0, 8.8, 9.5, 0.7],
      [o + 1.5, o + 2.8, 8.5, 9.7, 0.7],
      [o + 8.3, o + 9.5, 12.0, 12.7, 0.6],
      [o + 10.8, o + 12.2, 11.8, 12.5, 0.6],
    );
    const lx = o + 10.2,
      ly = 2.75,
      lz = 11.75;
    NEAR_LAMPS.push([lx, ly, lz]);
    box(W, lx - 0.07, PAVE_Y, 12.0 - 0.07, lx + 0.07, ly + 0.2, 12.0 + 0.07, dark);
    box(W, lx - 0.04, ly + 0.12, lz, lx + 0.04, ly + 0.2, 12.0, dark);
    box(W, lx - 0.16, ly - 0.05, lz - 0.16, lx + 0.16, ly + 0.12, lz + 0.16, {
      py: dark,
      pz: dark,
      nz: dark,
      px: dark,
      nx: dark,
      ny: { t: "white", ch: CH.post },
    });
    LM.gnd.push([lx, lz + 0.2, 3.0, 2.0, [1.0, 0.7, 0.4], 2.8]);
    sprite(W, "potTall", o + 8.9, PAVE_Y, 12.3, {
      k: 1.5,
      an: 11,
      a1: 1.1,
      a2: 1,
      piv: [0, PAVE_Y + 0.6, 0],
    });
    sprite(W, "potPalm", o + 11.5, PAVE_Y, 12.1, {
      k: 1.7,
      an: 11,
      a1: 0.9,
      a2: 3,
      piv: [0, PAVE_Y + 0.9, 0],
    });
  }
  // light from the windows behind the camera falls on the near pavement, so it reads as ground
  for (let x = -17; x < X_END; x += 14)
    LM.gnd.push({ fan: [x, x + 6, LZ1, 7.6, 1.2], c: [1.0, 0.72, 0.45], k: 2.6 });
  // and a thin line of light lies along the stone edge, where the road ends
  for (let x = -30; x < X_END + 6; x += 6) LM.gnd.push([x, 7.5, 5.5, 1.3, [0.75, 0.82, 1.0], 0.9]);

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

  /* ---------- the painted light maps: soft spill on the fronts (x, y) and on the ground (x, z) ---------- */
  function paintMaps() {
    const mk = (w, h) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const g = c.getContext("2d", { willReadFrequently: true });
      g.fillStyle = "#000";
      g.fillRect(0, 0, w, h);
      g.globalCompositeOperation = "lighter";
      return [c, g];
    };
    const [cf, gf] = mk((LX1 - LX0) * LPM, LH * LPM),
      [cg, gg] = mk((LX1 - LX0) * LPM, (LZ1 - LZ0) * LPM);
    // the fans go through a small canvas and back up, which softens their edges (Safari has no canvas blur filter)
    const [cs, gs] = mk((LX1 - LX0) * 2, (LZ1 - LZ0) * 2);
    gs.globalCompositeOperation = "source-over";
    gs.scale(2 / LPM, 2 / LPM);
    const enc = (c, k) => c.map((v) => (Math.sqrt(Math.min(1, (v * k) / LMK)) * 255) | 0);
    const pool = (g, x, y, rx, ry, c, k) => {
      const e = enc(c, k);
      g.save();
      g.translate(x, y);
      g.scale(rx, ry);
      const gr = g.createRadialGradient(0, 0, 0, 0, 0, 1);
      gr.addColorStop(0, `rgb(${e})`);
      gr.addColorStop(0.45, `rgba(${e},.45)`);
      gr.addColorStop(1, `rgba(${e},0)`);
      g.fillStyle = gr;
      g.beginPath();
      g.arc(0, 0, 1, 0, Math.PI * 2);
      g.fill();
      g.restore();
    };
    for (const [x, y, rx, ry, c, k] of LM.fac)
      pool(gf, (x - LX0) * LPM, (LH - y) * LPM, rx * LPM, ry * LPM, c, k);
    for (const s of LM.gnd) {
      if (!s.fan) {
        const [x, z, rx, rz, c, k] = s;
        pool(gg, (x - LX0) * LPM, (z - LZ0) * LPM, rx * LPM, rz * LPM, c, k);
        continue;
      }
      // a fan of light out of a doorway or window: narrow at the wall, wider and fading toward the road
      const [x0, x1, z0, z1, spread] = s.fan,
        e = enc(s.c, s.k),
        Z = (z) => (z - LZ0) * LPM,
        Xp = (x) => (x - LX0) * LPM;
      const gr = gs.createLinearGradient(0, Z(z0), 0, Z(z1));
      gr.addColorStop(0, `rgba(${e},1)`);
      gr.addColorStop(0.35, `rgba(${e},.55)`);
      gr.addColorStop(1, `rgba(${e},0)`);
      gs.globalCompositeOperation = "lighter";
      gs.fillStyle = gr;
      gs.beginPath();
      gs.moveTo(Xp(x0), Z(z0));
      gs.lineTo(Xp(x1), Z(z0));
      gs.lineTo(Xp(x1 + spread), Z(z1));
      gs.lineTo(Xp(x0 - spread), Z(z1));
      gs.closePath();
      gs.fill();
    }
    gg.imageSmoothingEnabled = true;
    gg.imageSmoothingQuality = "high";
    gg.drawImage(cs, 0, 0, cg.width, cg.height);
    // corner shadow, 3 texels to the metre so it stays soft: red for the fronts (x, y), green for the ground (x, z)
    const ca = document.createElement("canvas");
    ca.width = (LX1 - LX0) * 3;
    ca.height = LH * 3;
    const ga = ca.getContext("2d");
    ga.fillStyle = "#fff";
    ga.fillRect(0, 0, ca.width, ca.height);
    ga.globalCompositeOperation = "multiply";
    const dim = (x0, x1, y0, y1, k, red) => {
      for (const g of [0, 0.33]) {
        const v = Math.round(255 * (1 - k * 0.55));
        ga.fillStyle = red ? `rgb(${v},255,255)` : `rgb(255,${v},255)`;
        ga.fillRect(
          (x0 + g * 0.6 - LX0) * 3,
          (y0 + g * (y1 - y0)) * 3,
          (x1 - x0 - g * 1.2) * 3,
          (y1 - y0) * (1 - g) * 3,
        );
      }
    };
    for (const [x0, x1, y0, y1, k] of LM.aoF) dim(x0, x1, LH - y1, LH - y0, k, true);
    for (const [x0, x1, z0, z1, k] of LM.aoG) dim(x0, x1, z0 - LZ0, z1 - LZ0, k, false);
    return [cf, cg, ca];
  }
  const [cLF, cLG, cAO] = paintMaps();
  const texLF = mkTex(cLF, true),
    texLG = mkTex(cLG, true),
    texAO = mkTex(cAO, true);
  // the maps are painted with every shop open; this strip, two texels to the metre, dims them in front of a closed one
  const openPx = new Uint8Array((LX1 - LX0) * 2).fill(255);
  const texOpen = new THREE.DataTexture(openPx, openPx.length, 1, THREE.RedFormat);
  texOpen.magFilter = texOpen.minFilter = THREE.LinearFilter;
  texOpen.unpackAlignment = 1;
  texOpen.needsUpdate = true;
  function paintOpen() {
    openPx.fill(255);
    SHOPS.forEach((S, i) => {
      if (!live[i].open)
        openPx.fill(
          255 * SHUT,
          Math.max(0, ((S.cx - S.w / 2 - LX0) * 2) | 0),
          Math.ceil((S.cx + S.w / 2 - LX0) * 2),
        );
    });
    texOpen.needsUpdate = true;
  }

  /* ---------- live lights: what moves or reacts ---------- */
  // Every shop brings its own lights, so 15 shops bring over 100. The shaders take NL of them. Each frame the lights near
  // the frame are scored and the best NL go in, so each shop on screen gets its share and the ones far away cost nothing.
  const NL = 24,
    NVOL = 16,
    NWIN = 4;
  // pri: how much it matters when there are too many; live: a number 0 to 1 that says whether it is on at all (asks, parcels)
  // zone: 1 street, 2 inside; spot: [dir, cos]; vol: shows in the haze
  const LIGHTS = [];
  SHOPS.forEach((S, i) => {
    LIGHTS.push({ p: S.neonAt, r: 8, c: S.nc, k: 2.4, zone: 1, ch: S.ch.N, vol: 1, pri: 1 });
    LIGHTS.push({
      p: [S.cx, S.floors * 4 - 0.5, 1.6],
      r: 12,
      c: ASK,
      k: 3.4,
      zone: 1,
      ch: S.ch.ask,
      vol: 1,
      pri: 1.5,
      live: () => wx.ask[i],
    });
    LIGHTS.push({
      p: [S.cx, 5.6, 1.6],
      r: 6.5,
      c: FAIL,
      k: 3.0,
      zone: 1,
      ch: S.ch.fail,
      vol: 1,
      pri: 1.3,
      live: () => wx.fail[i],
    });
    LIGHTS.push({
      p: S.parcelAt,
      r: 4.5,
      c: DONE,
      k: 3.2,
      zone: 1,
      ch: S.ch.parcel,
      vol: 1,
      pri: 1.4,
      live: () => wx.done[i],
    });
    S.roomLight.forEach((p, j) =>
      LIGHTS.push({
        p,
        r: 5.5,
        c: j ? S.glassCol : S.glassCol.map((v) => v * 0.95 + 0.05),
        k: S.room === "gym" ? 2.6 : 3.4,
        zone: 2,
        ch: S.ch.room,
        pri: 1.1,
      }),
    );
    if (S.bladeAt)
      LIGHTS.push({
        p: S.bladeAt,
        r: 4.5,
        c: [1.0, 0.42, 0.12],
        k: 1.8,
        zone: 1,
        ch: CH.blade,
        vol: 1,
        pri: 0.7,
      });
    if (S.lanternAt)
      LIGHTS.push({
        p: S.lanternAt,
        r: 4.0,
        c: [1.0, 0.18, 0.06],
        k: 1.8,
        zone: 1,
        ch: CH.lantern,
        vol: 1,
        pri: 0.7,
      });
    if (S.open)
      LIGHTS.push({
        p: [(S.d[0] + S.d[1]) / 2, 1.4, 0.4],
        r: 7,
        c: S.glassCol,
        k: 1.6,
        zone: 1,
        ch: S.ch.room,
        vol: 1,
        pri: 0.8,
      });
    if (S.beaconAt)
      LIGHTS.push({
        p: S.beaconAt,
        r: 6,
        c: [1.0, 0.08, 0.05],
        k: 2.5,
        zone: 1,
        ch: CH.beacon,
        vol: 1,
        pri: 0.5,
      });
    if (S.hutAt)
      LIGHTS.push({
        p: S.hutAt,
        r: 6.5,
        c: [1.0, 0.68, 0.36],
        k: S.roof === "garden" ? 1.2 : 1.6,
        zone: 1,
        ch: CH.inLamp,
        pri: 0.4,
      });
  });
  for (const [px, arm] of LAMPS)
    LIGHTS.push({
      p: [px + arm * 0.9, 6.0, 2.6],
      r: 9.5,
      c: [0.55, 0.75, 1.0],
      k: 2.6,
      zone: 1,
      ch: CH.post,
      spot: [V.norm([0.04, -1, 0.0]), 0.82],
      vol: 1,
      pri: 0.9,
    });
  const uLP = new Float32Array(NL * 4),
    uLC = new Float32Array(NL * 4),
    uLD = new Float32Array(NL * 4);
  const picked = [],
    byScore = (a, b) => b.score - a.score;
  let litNow = 0;
  function uploadLights(halfW) {
    picked.length = 0;
    for (const L of LIGHTS) {
      const on = L.live ? L.live() : 1;
      if (on < 0.01) continue;
      const dx = Math.abs(L.p[0] - view.x),
        near = 1 - ss(dx, halfW, halfW + L.r);
      if (near <= 0) continue;
      L.score = L.pri * near * (1 - 0.25 * Math.min(1, dx / halfW));
      picked.push(L);
    }
    picked.sort(byScore);
    // the last ones before the cut fade, so a light that loses its place goes out softly
    const cut = picked.length > NL ? picked[NL].score : -1;
    litNow = Math.min(NL, picked.length);
    uLP.fill(0);
    uLC.fill(0);
    uLD.fill(0);
    let v = 0,
      o = 0;
    for (let i = 0; i < litNow; i++) if (picked[i].vol && o < NVOL) o++; // haze lights take the first slots
    for (let i = 0; i < litNow; i++) {
      const L = picked[i],
        j = (L.vol && v < NVOL ? v++ : o++) * 4,
        k = L.k * chv[L.ch] * (cut < 0 ? 1 : Math.min(1, (L.score - cut) / 0.12));
      uLP[j] = L.p[0];
      uLP[j + 1] = L.p[1];
      uLP[j + 2] = L.p[2];
      uLP[j + 3] = L.r;
      uLC[j] = L.c[0] * k;
      uLC[j + 1] = L.c[1] * k;
      uLC[j + 2] = L.c[2] * k;
      uLC[j + 3] = L.zone + (L.vol ? 4 : 0);
      if (L.spot) {
        uLD[j] = L.spot[0][0];
        uLD[j + 1] = L.spot[0][1];
        uLD[j + 2] = L.spot[0][2];
        uLD[j + 3] = L.spot[1];
      } else {
        uLD[j + 1] = -1;
        uLD[j + 3] = -2;
      }
    }
  }

  /* ---------- shared GLSL ---------- */
  const LIGHT_GLSL = `
uniform vec4 uLP[${NL}], uLC[${NL}], uLD[${NL}];
uniform vec3 uAmbTop, uAmbBot, uKey; uniform float uFlash;
uniform sampler2D tLF, tLG, tAO, tOpen;
float gWrap = 0.;   // 1 for people and leaves: light comes round them and through them
vec3 lightAt(vec3 p, vec3 n, float zone){
  vec3 c = mix(uAmbBot, uAmbTop, n.y * .5 + .5);
  for (int i = 0; i < ${NL}; i++) {
    float z = mod(uLC[i].w, 4.);
    if (z < .5 || mod(floor(z / zone), 2.) < .5) continue;
    vec3 d = uLP[i].xyz - p; float r = length(d); float R = uLP[i].w;
    if (r > R) continue;
    vec3 l = d / r; float att = 1. - r / R; att *= att;
    float nd = mix(max(dot(n, l), 0.) * .85 + .15 * max(dot(n, l) + .5, 0.), .7, gWrap);
    if (uLD[i].w > -1.5) att *= smoothstep(uLD[i].w, uLD[i].w + .1, dot(-l, uLD[i].xyz)) * 1.6 + .04;
    c += uLC[i].rgb * att * nd;
  }
  if (zone < 1.5) {
    c += uKey * max(dot(n, vec3(-.45, .55, .7)), 0.);
    // painted spill: on the fronts (and what stands in front of them) and on the ground
    vec3 f = texture2D(tLF, vec2((p.x - ${LX0}.) / ${LX1 - LX0}., 1. - p.y / ${LH}.)).rgb;
    float inX = smoothstep(${LX0}. + .2, ${LX0}. + 2., p.x) * (1. - smoothstep(${LX1}. - 2., ${LX1}. - .2, p.x));   // no clamped edge smeared past the maps' ends
    float open = texture2D(tOpen, vec2((p.x - ${LX0}.) / ${LX1 - LX0}., .5)).r;
    c += f * f * ${LMK}. * open * inX * (1. - smoothstep(${LH}. - 2., ${LH}. - .2, p.y)) * (1. - smoothstep(2.2, 4.5, p.z)) * smoothstep(-3., -.6, p.z) * (.35 + .65 * max(n.z, 0.)) * (1. - .9 * abs(n.y));
    vec3 g = texture2D(tLG, vec2((p.x - ${LX0}.) / ${LX1 - LX0}., (p.z - ${LZ0}.) / ${LZ1 - LZ0}.)).rgb;
    c += g * g * ${LMK}. * open * inX * (1. - smoothstep(${LZ1}. - 2., ${LZ1}. - .2, p.z)) * (1. - smoothstep(0., 1.6, p.y)) * (.4 + .6 * max(n.y, 0.));
    // corner shadow: fronts under ledges, awnings, balconies; ground at the wall foot and under what stands on it
    float ax = (p.x - ${LX0}.) / ${LX1 - LX0}.;
    c *= mix(1., texture2D(tAO, vec2(ax, 1. - p.y / ${LH}.)).r, inX * (1. - smoothstep(.12, .5, p.z)) * smoothstep(-.6, -.2, p.z) * (1. - abs(n.y)) * (1. - gWrap));
    c *= mix(1., texture2D(tAO, vec2(ax, (p.z - ${LZ0}.) / ${LH}.)).g, inX * (1. - smoothstep(.25, .6, p.y)) * smoothstep(-.1, .05, p.z) * (1. - gWrap));
  }
  c += vec3(.55, .65, 1.) * uFlash * 1.6 * max(dot(n, normalize(vec3(-.55, .75, .35))), 0.) * (zone > 1.5 ? .15 : 1.);
  return c;
}`;

  /* ---------- main material: atlas pixels, per-pixel lights, channels, animation ---------- */
  const sharedU = {
    uTime: { value: 0 },
    uFlash: { value: 0 },
    uWind: { value: 0.2 },
    uAmbTop: { value: new THREE.Vector3(0.022, 0.036, 0.056) },
    uKey: { value: new THREE.Vector3(0.065, 0.095, 0.13) },
    uAmbBot: { value: new THREE.Vector3(0.004, 0.005, 0.008) },
    uLP: { value: uLP },
    uLC: { value: uLC },
    uLD: { value: uLD },
    uCh: { value: chv },
    uMatFog: { value: 0 },
    uFogCol: { value: new THREE.Vector3(0.012, 0.03, 0.042) },
    uFogK: { value: 0.025 },
    uBump: { value: 0 },
    uCamPos: { value: new THREE.Vector3() },
    tLF: { value: texLF },
    tLG: { value: texLG },
    tAO: { value: texAO },
    tOpen: { value: texOpen },
  };
  const mainMat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: Object.assign({ tA: { value: texA }, tE: { value: texE } }, sharedU),
    vertexShader: `
attribute vec2 aUv; attribute vec4 aRect, aFx, aPiv;
uniform float uTime, uWind; ${CH_GLSL}
varying vec2 vUv; varying vec4 vRect; varying vec3 vW, vN; varying float vCh, vFlag;
vec3 rotY(vec3 v, float a){ float c = cos(a), s = sin(a); return vec3(c*v.x + s*v.z, v.y, -s*v.x + c*v.z); }
vec3 rotZ(vec3 v, float a){ float c = cos(a), s = sin(a); return vec3(c*v.x - s*v.y, s*v.x + c*v.y, v.z); }
void main(){
  vec3 p = position, n = normal; vec4 rect = aRect; vec2 uv = aUv;
  float an = aFx.y; bool gone = false;
  float fl = floor(aFx.x / ${FLAG}. + .0001); float ch = aFx.x - fl * ${FLAG}.;
  if (an == 1.) { float a = uTime * aFx.z; p = aPiv.xyz + rotZ(p - aPiv.xyz, a); }
  else if (an == 2.) { float a = uTime * aFx.z; p = aPiv.xyz + rotY(p - aPiv.xyz, a); n = rotY(n, a); }
  else if (an == 3.) { float k = max(0., aPiv.y - p.y); float w = sin(uTime * aFx.z + aFx.w) * .5 + .5; p.z += k * (.12 + uWind * .5) * w; p.x += k * .06 * sin(uTime * aFx.z * 1.3 + aFx.w); }
  else if (an == 4.) { float f = mod(floor(uTime * aFx.z + aFx.w * 7.31), aPiv.w); uv.x += f / aPiv.w; }
  else if (an == 6.) { p.x += sin(uTime * aFx.z) * aFx.w; }
  else if (an == 7.) { uv.y += uTime * aFx.z; }
  else if (an == 8.) {   // walk back and forth, flip at the ends, 6-frame stride
    if (aPiv.z > .5) gone = chAt(aPiv.z) < aPiv.y - .5;
    float L = aFx.w, ph = fract(uTime * aFx.z / (2. * L) + aPiv.x); float s = ph < .5 ? ph * 2. : 2. - ph * 2.; p.x += s * L;
    float f = mod(floor(uTime * aFx.z * 4.2), 6.); float loc = uv.x * 6.; if (ph >= .5) loc = 1. - loc; uv.x = (f + loc) / 6.;
  }
  else if (an == 9.) { gone = chAt(ch) < .5; p += vec3(sin(uTime * aFx.z + aFx.w) * aPiv.x, sin(uTime * aFx.z * 2.3 + aFx.w) * .15, cos(uTime * aFx.z * .7 + aFx.w) * aPiv.z); }
  else if (an == 12.) {   // a chat in its seat: work, ask, or rest
    float v = chAt(aFx.w), boss = step(7.5, v), st = floor(v - boss * 8. + .5);
    gone = st < .5 || boss != aFx.z;
    float f = st < 1.5 ? mod(floor(uTime * 1.7 + aPiv.x * 7.), 2.) : st < 2.5 ? 2. + mod(floor(uTime * 1.1 + aPiv.x * 7.), 2.) : 4. + mod(floor(uTime * .4 + aPiv.x * 7.), 2.);
    uv.x += f / 6.;
  }
  else if (an == 13.) { float v = chAt(aFx.w), st = floor(mod(v, 8.) + .5); gone = st != aFx.z; p.y += sin(uTime * 2.2 + aFx.w) * .06; }
  else if (an == 11.) { float k = max(0., p.y - aPiv.y); p.x += k * .06 * (1. + uWind * 3.) * sin(uTime * aFx.z + aFx.w); p.z += k * .03 * sin(uTime * aFx.z * .8 + aFx.w); }
  vCh = chAt(ch); vFlag = fl;
  vUv = uv; vRect = rect; vN = n;
  vec4 w = modelMatrix * vec4(p, 1.); vW = w.xyz;
  gl_Position = gone ? vec4(2., 2., 2., 1.) : projectionMatrix * viewMatrix * w;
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
  vec3 n = normalize(vN); if (!gl_FrontFacing) n = -n;
  if (uBump > .5) {
    vec2 e = vec2(1. / ${AW}., 0.);
    float hx = lum(a - e.xy) - lum(a + e.xy), hy = lum(a + e.yx) - lum(a - e.yx);
    vec3 tu = abs(n.y) > .9 ? vec3(1., 0., 0.) : normalize(cross(vec3(0., 1., 0.), n)); vec3 tv = cross(n, tu);
    n = normalize(n + (tu * hx + tv * hy) * 1.6);
  }
  float zone = mod(floor(F / 2.), 2.) > .5 ? 2. : 1.;
  vec3 alb = pow(al.rgb, vec3(2.2));
  if (mod(floor(F / 4.), 2.) > .5) {   // people and leaves: the outline catches the light, so the shape shows against a dark wall
    gWrap = zone > 1.5 ? .4 : 1.; vec2 e = vec2(1. / ${AW}., 1. / ${AH}.);
    float edge = 1. - step(.5, min(min(texture2D(tA, a - vec2(e.x, 0.)).a, texture2D(tA, a + vec2(e.x, 0.)).a), texture2D(tA, a - vec2(0., e.y)).a));
    if (zone < 1.5) alb = alb * 1.25 + vec3(.13, .125, .115) * edge;
  }
  vec3 col = alb * lightAt(vW, n, zone);
  col += pow(texture2D(tE, a).rgb, vec3(2.2)) * vCh * 3.2;
  float dc = length(vW - uCamPos);
  col = mix(col, vec3(.05, .1, .15) * (1. + uFlash * 3.), smoothstep(50., 230., dc) * .7);   // far layers fade into the city glow
  if (uMatFog > .5) col = mix(col, uFogCol, min(1. - exp(-dc * uFogK), .7));
  gl_FragColor = vec4(col, 1.);
}`,
  });
  const mainMesh = new THREE.Mesh(toGeo(W), mainMat),
    shopMesh = new THREE.Mesh(toGeo(WS), mainMat);
  mainMesh.frustumCulled = shopMesh.frustumCulled = false;
  // draw only the run of shops the camera can see; 2 m of slack for rooms and what stands in front
  function cullShops(halfW) {
    let a = -1,
      b = -1;
    CHUNKS.forEach(([x0, x1], i) => {
      if (x1 > view.x - halfW - 2 && x0 < view.x + halfW + 2) {
        if (a < 0) a = i;
        b = i;
      }
    });
    shopMesh.visible = a >= 0;
    if (a >= 0)
      shopMesh.geometry.setDrawRange(CHUNKS[a][2], CHUNKS[b][2] + CHUNKS[b][3] - CHUNKS[a][2]);
  }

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
  vec2 px = floor(vW.xz * ${TPM}.) / ${TPM}.;
  bool pave = (vW.z < 3. || vW.z > 7.), front = vW.z > 7.;
  vec3 base; float grout = 0.;
  if (pave) { vec2 g = fract(px / .5); grout = step(g.x, .07) + step(g.y, .07); base = vec3(.15, .155, .165) * (.7 + .55 * h21(floor(px / .5))); if (h21(floor(px / .5) + 9.) > .93) base *= .55; }
  else { base = vec3(.075, .078, .085) * (.8 + .4 * h21(px * 3.1)); if (abs(vW.z - 5.) < .06 && fract(vW.x / 3.) < .55) base = vec3(.5, .45, .3); }
  if (front) {   // the pavement on the camera's side: big pale slabs with dark joints, mostly dry, so it reads as ground and not as road
    vec2 q = px / vec2(1.5, 1.); q.x += .5 * mod(floor(q.y), 2.); vec2 g = fract(q); grout = step(g.x, .042) + step(g.y, .063);
    base = vec3(.27, .265, .25) * (.62 + .6 * h21(floor(q))) * (.88 + .24 * h21(px * 2.7)); if (h21(floor(q) + 5.) > .9) base *= .6;
  }
  base *= 1. - min(grout, 1.) * .5;
  float puddle = smoothstep(.5, .62, vn(px * vec2(.55, 1.2)) * .7 + vn(px * 1.9) * .3);
  if (pave && vW.z < 3.) puddle *= .7;
  if (front) { puddle = smoothstep(.55, .63, vn(px * vec2(.4, .9)) * .7 + vn(px * 1.9) * .3); grout *= 1.6; }
  float wet = front ? .14 + .72 * puddle : .4 + .6 * puddle;
  vec2 rp = vec2(0.);
  { vec2 cell = floor(px / .7); float ph = h21(cell); float tt = fract(uTime * (.7 + uRain) + ph); vec2 c = (cell + .25 + .5 * vec2(h21(cell + 3.), h21(cell + 7.))) * .7; float d = length(px - c); float ring = smoothstep(.06, 0., abs(d - tt * .35)) * (1. - tt) * uRain; rp = (px - c) * ring * .5; }
  vec3 n = normalize(vec3(rp.x, 1., rp.y));
  vec3 lit = lightAt(vW + vec3(0., .05, 0.), n, 1.);
  if (front) lit += vec3(.17, .135, .095) * (.35 + .9 * vn(vec2(vW.x * .16, 3.))) * smoothstep(6., 12., vW.z);   // lit rooms on the camera's side, past what the light map covers
  vec3 col = base * lit * (1. - wet * .5);
  vec3 v = normalize(uCamPos - vW);
  float fres = .25 + .75 * pow(1. - max(v.y, 0.), 4.);
  vec3 refl = vec3(0.);
  if (uUseMir > .5) {
    vec4 cp = uMirVP * vec4(vW, 1.); vec2 uv = cp.xy / cp.w * .5 + .5 + rp * .15;
    refl = texture2D(tMir, uv).rgb * .5 + texture2D(tMir, uv + vec2(0., .006)).rgb * .3 + texture2D(tMir, uv + vec2(0., .016)).rgb * .2;
  }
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
      I = [],
      X1 = X_END + 62;
    const strip = (z0, z1, y) => {
      const n = P.length / 3;
      P.push(-90, y, z0, X1, y, z0, X1, y, z1, -90, y, z1);
      I.push(n, n + 2, n + 1, n, n + 3, n + 2);
    };
    strip(-0.5, 3, PAVE_Y);
    strip(3, 7, 0);
    strip(7, 70, PAVE_Y);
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
      uDim: { value: 1 },
      uInvVP: { value: new THREE.Matrix4() },
      uCamPos: sharedU.uCamPos,
      uAsk: { value: 0 },
    },
    vertexShader: `varying vec2 vS; void main(){ vS = position.xy; gl_Position = vec4(position.xy, .9999, 1.); }`,
    fragmentShader: `precision highp float; varying vec2 vS; uniform float uTime, uFlash, uStorm, uAsk, uDim; uniform mat4 uInvVP; uniform vec3 uCamPos;
float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
void main(){
  vec4 w = uInvVP * vec4(vS, 1., 1.); vec3 d = normalize(w.xyz / w.w - uCamPos);
  float y = d.y;
  vec3 c = mix(vec3(.11, .2, .3), vec3(.025, .06, .11), smoothstep(0., .3, y)); c = mix(c, vec3(.003, .008, .018), smoothstep(.3, .8, y));
  c += vec3(.04, .1, .15) * exp(-abs(y - .03) * 12.);   // the city's glow on the low cloud, behind the skyline
  vec2 q = d.xz / max(d.y + .25, .05);
  float cl = vn(q * 1.4 + vec2(uTime * .02, 0.)) * .6 + vn(q * 3.7 - vec2(uTime * .03, 0.)) * .4;
  c += vec3(.012, .022, .03) * cl * (.6 + uStorm * .8) * smoothstep(-.05, .4, y);
  c *= 1. - uStorm * .35;
  c += vec3(.45, .55, .85) * uFlash * (.25 + cl) * smoothstep(-.1, .5, y + .2);
  c += vec3(.655, .545, .98) * uAsk * .04 * smoothstep(.0, .4, y);
  gl_FragColor = vec4(c * uDim, 1.);
}`,
  });
  const sky = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), skyMat);
  sky.frustumCulled = false;
  sky.renderOrder = -10;

  /* ---------- additive glows: halos, bokeh, steam, drips, ask beams, lamp cones, drone lights ---------- */
  const GLOWS = [];
  const glow = (type, c, size, col, ch, a = {}) =>
    GLOWS.push({ type, c, size, col, ch, ph: a.ph || 0, a1: a.a1 || 0, a2: a.a2 || 0 });
  SHOPS.forEach((S) => {
    const [nx, ny] = S.neonAt,
      w = S.word.length * 0.9 + 1;
    glow(
      0,
      [nx, ny, 0.45],
      [w + 3, 3.4],
      S.nc.map((v) => v * 0.75),
      S.ch.N,
    ); // a halo round the letters, not over them: they carry their own light
    glow(4, [S.cx, S.floors * 4 + 0.6, 0.6], [1.1, 34], ASK, S.ch.beam);
    glow(4, [S.cx, S.floors * 4 + 0.6, 0.6], [4.0, 30], ASK, S.ch.beam);
    glow(
      0,
      [S.cx, 5.5, 0.7],
      [S.w, 4.5],
      FAIL.map((v) => v * 0.8),
      S.ch.fail,
    );
    glow(0, [S.cx, S.floors * 4 + 0.6, 0.6], [5, 3], ASK, S.ch.ask);
    glow(0, [S.parcelAt[0], S.parcelAt[1], S.parcelAt[2] - 0.2], [3.2, 2.4], DONE, S.ch.parcel);
    glow(
      0,
      [S.parcelAt[0], S.parcelAt[1], S.parcelAt[2]],
      [0.9, 0.7],
      DONE.map((v) => v * 1.5),
      S.ch.parcel,
    );
    glow(4, [S.parcelAt[0], S.parcelAt[1] + 0.2, S.parcelAt[2]], [0.5, 7], DONE, S.ch.parcel);
    glow(
      4,
      [S.parcelAt[0], S.parcelAt[1] + 0.2, S.parcelAt[2]],
      [1.8, 6],
      DONE.map((v) => v * 0.6),
      S.ch.parcel,
    );
    S.roomLight.forEach((p) => glow(0, p, [1.6, 1.2], S.glassCol, S.ch.room));
    if (S.bladeAt) glow(0, S.bladeAt, [2.0, 5.2], [0.8, 0.34, 0.1], CH.blade);
    if (S.lanternAt) {
      glow(0, S.lanternAt, [1.6, 1.6], [1.0, 0.25, 0.08], CH.lantern);
      glow(0, [S.cx + S.w / 2 + 0.27, 6.3, 0.4], [1.8, 3.6], [1, 0.2, 0.1], CH.lantern);
    }
    if (S.open) glow(0, [(S.d[0] + S.d[1]) / 2, 1.3, 0.2], [2.4, 3.2], S.glassCol, S.ch.room);
    if (S.beaconAt) glow(0, S.beaconAt, [1.4, 1.4], [1.0, 0.1, 0.05], CH.beacon);
    if (S.hutAt && S.roof === "tank") glow(0, S.hutAt, [1.3, 1.0], [1.0, 0.7, 0.35], CH.inLamp);
    if (S.roof === "antennas")
      for (let i = 0; i < 6; i++)
        glow(2, [S.cx + 3.0, S.floors * 4 + 0.5, -2], [1.4, 0], [0.1, 0.1, 0.12], CH.one, {
          ph: i / 6,
          a1: 0.15,
        });
  });
  for (const [lx, ly, lz] of NEAR_LAMPS) {
    glow(0, [lx, ly - 0.08, lz], [0.9, 0.6], [1.6, 1.25, 0.85], CH.post);
    glow(0, [lx, ly - 0.1, lz], [2.8, 2.0], [0.7, 0.45, 0.24], CH.post);
    glow(5, [lx, ly / 2, lz], [2.2, ly], [0.6, 0.4, 0.2], CH.post);
  }
  for (const [px, arm] of LAMPS) {
    const hx = px + arm * 0.9;
    glow(0, [hx, 6.05, 2.6], [1.1, 0.8], [0.7, 0.85, 1.0], CH.post);
    glow(0, [hx, 6.0, 2.6], [4, 3], [0.3, 0.45, 0.7], CH.post);
    glow(5, [hx, 3.0, 2.6], [4.2, 6.1], [0.35, 0.5, 0.75], CH.post);
  }
  glow(0, [-16.25, 1.1, 0.9], [2.2, 2.8], [0.35, 0.75, 1.0], CH.vend);
  for (const c of BULBS) {
    glow(0, [c[0], c[1] - 0.14, c[2]], [0.9 * c[3], 0.9 * c[3]], [1.0, 0.72, 0.36], CH.inLamp);
    glow(0, [c[0], c[1] - 0.14, c[2]], [0.25, 0.25], [1.0, 0.85, 0.6], CH.inLamp);
  }
  for (const w of WINDOWS)
    glow(
      0,
      [w.x, w.y, 0.15],
      [2.4, 2.6],
      w.c.map((v) => v * w.k),
      w.ch,
    );
  for (const [x, y, z, ph, dc] of DRONES) {
    glow(6, [x - 0.4, y, z + 0.05], [0.35, 0.35], [1, 0.1, 0.1], dc, { ph, a1: 0.5, a2: 1.4 });
    glow(6, [x + 0.4, y, z + 0.05], [0.35, 0.35], [0.1, 1, 0.3], dc, { ph, a1: 0.5, a2: 1.4 });
    glow(6, [x, y - 0.3, z], [1.6, 1.6], [0.3, 0.4, 0.6], dc, { ph, a1: 0.5, a2: 1.4 });
  }
  glow(0, [-5.7, 2.45, -5.7], [1.4, 1.2], [1, 0.7, 0.4], CH.inLamp);
  glow(0, [7.55, 2.65, 0.2], [1.2, 1.0], [1, 0.7, 0.4], CH.inLamp);
  for (const [x, y, w, h, c] of SIGNS) glow(0, [x, y, 0.2], [w, h], c, CH.nbSign);
  {
    const q = rng(9);
    for (let i = 0; i < (40 * (X_END + 62)) / 90; i++) {
      const z = -35 - q() * 80,
        x = -90 + q() * (X_END + 152),
        y = 1 + q() * 13;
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
    glow(2, [-5.8, 2.2, -4.5], [1.1, 0], [0.12, 0.14, 0.16], CH.one, { ph: i / 10, a1: 0.18 });
  for (let i = 0; i < 8; i++)
    glow(2, [1.2, 0.05, 5.2], [1.6, 0], [0.1, 0.11, 0.13], CH.one, { ph: i / 8, a1: 0.12 });
  for (const [x, y, z, top] of DRIPS)
    for (let i = 0; i < (top ? 1 : 3); i++)
      glow(3, [x - (top ? 0 : 0.2 - i * 0.2), y, z], [0.025, 0.09], [0.55, 0.58, 0.65], CH.one, {
        ph: i / 3 + x * 0.37,
        a1: top ? 0.9 : 0.7,
        a2: (top || y) - 0.1,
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
      uFlash: sharedU.uFlash,
    },
    vertexShader: `
attribute vec2 aQ, aS; attribute vec4 aCol, aG; uniform float uTime, uWind, uCone; ${CH_GLSL}
varying vec2 vQ; varying vec3 vC; varying float vT, vA;
void main(){
  vec3 c = position; vec2 s = aS; float type = aG.x; float a = chAt(aCol.w);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  if (type == 1.) { s.y = s.x; a *= .55 + .45 * sin(uTime * .4 + aG.y * 30.); }
  if (type == 2.) { float l = fract(uTime * aG.z + aG.y); c += vec3(uWind * l * 1.5, l * 2.2, l * .4); s = vec2(s.x * (.4 + l * 1.4)); a *= sin(3.1416 * l) * .8; }
  if (type == 3.) { float l = fract(uTime * aG.z + aG.y); c.y -= l * l * aG.w; a *= step(l, .97); }
  if (type == 4. || type == 5.) { up = vec3(0., 1., 0.); right = normalize(cross(up, normalize(cameraPosition - c))) * -1.; if (type == 5.) a *= uCone; }
  if (type == 4.) { c.y += s.y * .5; }
  if (type == 6.) { c += vec3(sin(uTime * aG.z + aG.y) * aG.w, sin(uTime * aG.z * 2.3 + aG.y) * .15, cos(uTime * aG.z * .7 + aG.y) * .5); a *= s.x < 1. ? step(.5, fract(uTime * 1.3 + aG.y)) * .8 + .2 : 1.; }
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
  else if (vT == 5.) { float y = vQ.y * .5 + .5; float w = mix(1., .12, y); a = smoothstep(w, w * .2, abs(vQ.x)) * pow(y, .7) * .12 * (1. - smoothstep(.92, 1., y)); }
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
    const P = [],
      I = [];
    const add = (x0, x1, y0, y1, z) => {
      const n = P.length / 3;
      P.push(x0, y0, z, x1, y0, z, x1, y1, z, x0, y1, z);
      I.push(n, n + 1, n + 2, n, n + 2, n + 3);
    };
    SHOPS.forEach((S) => {
      add(S.g[0], S.g[1], S.g[2], S.g[3], 0.02);
      if (!S.open) add(S.d[0] + 0.12, S.d[1] - 0.12, 0.12, 2.28, 0.0);
    });
    glassGeo.setAttribute("position", new THREE.Float32BufferAttribute(P, 3));
    glassGeo.setIndex(I);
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
    uLens: { value: new THREE.Vector2(0.35, 1) }, // half the frame's height at 1 m, and its shape
    uAmt: { value: 0.5 },
    uFlash: sharedU.uFlash,
  };
  const rainMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: rainU,
    vertexShader: `
attribute vec4 iSeed; uniform float uTime, uWind, uAmt, uFlash; uniform vec2 uLens; uniform vec3 uFocus; uniform vec4 uLP[${NL}], uLC[${NL}];
varying float vA; varying vec3 vC;
void main(){
  if (iSeed.w > uAmt) { gl_Position = vec4(2., 2., 2., 1.); return; }
  float z = -1. + iSeed.z * max(uFocus.z - 5., 3.);
  // the rain fills the frame at each drop's own depth. Further off it falls further, faster and in longer
  // streaks, so a pinch never makes the drops jump
  float dist = uFocus.z - z; float hh = dist * uLens.x;
  float H = max(22., hh * 2.2 + 5.); float grow = H / 22.;
  float fall = H * (.54 - fract(uTime * (9. + iSeed.w * 3.) / 22. + iSeed.y * 5.));
  float y = uFocus.y + fall;
  float span = max(dist * 1.3 + 4., hh * uLens.y * 2.2 + H * uWind * .3 + 1.);
  float x = uFocus.x + (iSeed.x - .5) * span + fall * uWind * .3;
  float len = (.45 + iSeed.w * .3) * grow;
  vec3 p = vec3(x + position.x * .022 * grow - position.y * len * uWind * .5, y + position.y * len, z);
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
attribute vec4 iSeed; uniform float uTime, uAmt; uniform vec2 uLens; uniform vec3 uFocus; uniform vec4 uLP[${NL}], uLC[${NL}];
varying vec2 vQ; varying float vL; varying vec3 vC;
float h(float x){ return fract(sin(x * 127.1) * 43758.5); }
void main(){
  if (iSeed.w > uAmt) { gl_Position = vec4(2., 2., 2., 1.); return; }
  float rate = 1.6 + iSeed.y; float k = uTime * rate + iSeed.x * 10.; float cyc = floor(k); float l = fract(k);
  float x = uFocus.x + (h(cyc + iSeed.z * 50.) - .5) * max(40., uFocus.z * uLens.x * uLens.y * 2.2); float z = -0.3 + h(cyc * 1.7 + iSeed.x * 9.) * 14.;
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
  scene.add(sky, ground, mainMesh, shopMesh, glassMesh, glowMesh, rainMesh, splashMesh);
  const camera = new THREE.PerspectiveCamera(38, 1, 0.3, 500);
  const mirCam = new THREE.PerspectiveCamera(38, 1, 0.3, 500);

  /* ---------- post ---------- */
  const postScene = new THREE.Scene(),
    postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const postQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  postQuad.frustumCulled = false;
  postScene.add(postQuad);
  const PV = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }`;
  // light shafts through the glass: four slots, filled each frame with the shops nearest the middle of the frame
  const slots = (T) => Array.from({ length: NWIN }, () => new T()),
    uSG = slots(THREE.Vector4),
    uSD = slots(THREE.Vector4),
    uSW = slots(THREE.Vector4),
    uSC = slots(THREE.Vector3);
  const nearShops = SHOPS.map((S, i) => i);
  function pickShafts(halfW) {
    nearShops.sort((a, b) => Math.abs(SHOPS[a].cx - view.x) - Math.abs(SHOPS[b].cx - view.x));
    for (let k = 0; k < NWIN; k++) {
      const S = SHOPS[nearShops[k]],
        on = S ? 1 - ss(Math.abs(S.cx - view.x), halfW + 1, halfW + 6) : 0;
      if (on <= 0) {
        uSC[k].set(0, 0, 0);
        continue;
      }
      uSG[k].set(...S.g);
      uSD[k].set(S.d[0], S.d[1], S.d[3], S.open ? 3.5 : 0.8);
      uSW[k].set(S.cx - 0.4, 1.9, -3.4, 1);
      uSC[k].set(...S.glassCol).multiplyScalar(on);
    }
  }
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
      uAmb: { value: new THREE.Vector3(0.011, 0.028, 0.04) },
      uFlash: sharedU.uFlash,
      uWin: { value: 1 },
      uWind: sharedU.uWind,
      uSG: { value: uSG },
      uSD: { value: uSD },
      uSW: { value: uSW },
      uSC: { value: uSC },
    },
    vertexShader: PV,
    fragmentShader: `
precision highp float; varying vec2 vUv;
uniform sampler2D tDepth; uniform mat4 uInvProj, uCamW; uniform vec3 uCamPos, uAmb; uniform vec4 uLP[${NL}], uLC[${NL}], uLD[${NL}];
uniform float uTime, uDen, uSteps, uFlash, uWin, uWind;
uniform vec4 uSG[${NWIN}], uSD[${NWIN}], uSW[${NWIN}]; uniform vec3 uSC[${NWIN}];
float h31(vec3 p){ return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float vn(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(mix(h31(i), h31(i + vec3(1,0,0)), f.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), f.x), f.y), mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), f.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), f.x), f.y), f.z); }
void main(){
  float d = texture2D(tDepth, vUv).x;
  vec4 vp = uInvProj * vec4(vUv * 2. - 1., d * 2. - 1., 1.); vp /= vp.w;
  vec3 wp = (uCamW * vec4(vp.xyz, 1.)).xyz; vec3 rd = normalize(wp - uCamPos);
  float dist = d >= .99999 ? 80. : min(length(wp - uCamPos), 80.);
  float dt = dist / uSteps;
  float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))));
  vec3 S = vec3(0.); float T = 1.;
  for (int s = 0; s < 24; s++) {
    if (float(s) >= uSteps) break;
    vec3 p = uCamPos + rd * ((float(s) + j) * dt);
    float den = uDen * (exp(-max(p.y, 0.) * .08) + exp(-max(p.y, 0.) * .55)) * (.45 + 1.1 * vn(p * .45 + vec3(uTime * .3 + uWind * uTime, -uTime * .05, uTime * .1)));
    den *= 1. - .9 * step(p.z, -.05) * step(p.y, 3.4);   // no rain haze inside the rooms
    vec3 L = uAmb * (1. + uFlash * 6.);
    for (int i = 0; i < ${NVOL}; i++) {
      if (uLC[i].w < 4.) continue;
      vec3 dv = uLP[i].xyz - p; float r2 = dot(dv, dv); float R = uLP[i].w * 1.4; if (r2 > R * R) continue;
      float att = (1. - sqrt(r2) / R) / (1. + r2 * .5);
      if (uLD[i].w > -1.5) att = (1. - sqrt(r2) / R) * smoothstep(uLD[i].w, uLD[i].w + .05, dot(-normalize(dv), uLD[i].xyz)) * .55;
      L += uLC[i].rgb * att * 1.1;
    }
    // shafts: each shop's light seen from one point inside, cut by its glass, mullions, door and awning
    if (p.z > .03 && uWin > 0.) for (int k = 0; k < ${NWIN}; k++) {
      if (uSC[k].r <= 0.) continue;
      vec3 WS = uSW[k].xyz; float kk = -WS.z / (p.z - WS.z); vec3 q = WS + (p - WS) * kk;
      vec4 G = uSG[k]; float gw = G.y - G.x; float fx = (q.x - G.x) / gw;
      float g = step(G.x, q.x) * step(q.x, G.y) * step(G.z, q.y) * step(q.y, G.w) * step(.012, abs(fx - .3333)) * step(.012, abs(fx - .6667)) * step(.04, abs(q.y - 2.55));
      vec4 D = uSD[k]; g += step(D.x + .1, q.x) * step(q.x, D.y - .1) * step(.12, q.y) * step(q.y, D.z) * D.w;
      g *= 1. - step(G.x - .6, p.x) * step(p.x, G.y + .6) * step(3.0, p.y) * step(p.z, 1.5) * step(p.y, 4.);
      if (g > 0.) { float dd = length(p - q); L += uSC[k] * g * uWin * 2.0 / (1. + dd * dd * .5); }
    }
    float sd = den * dt * mix(.15, 1., smoothstep(.5, 6., (float(s) + j) * dt)); S += T * L * sd; T *= exp(-sd * 1.2);
  }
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
      uFar: { value: 500 },
      uAspect: { value: 1 },
      uGrain: { value: 0 },
      uCA: { value: 0 },
      uTime: sharedU.uTime,
      uPx: { value: new THREE.Vector2(1, 1) },
    },
    vertexShader: PV,
    fragmentShader: `precision highp float; varying vec2 vUv;
uniform sampler2D tScene, tBloom, tHalf, tDepth; uniform float uBloom, uDof, uFocus, uNear, uFar, uAspect, uGrain, uCA, uTime; uniform vec2 uPx;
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
  c += vec3(-.01, .006, .012) * (1. - smoothstep(0., .25, l));
  c *= mix(vec3(1.), vec3(1.05, 1., .93), smoothstep(.3, .9, l));
  c *= mix(vec3(1.), vec3(1.1, 1.01, .86), smoothstep(.04, .22, l) * (1. - smoothstep(.55, .95, l)));   // lit mid-tones lean warm, the darks stay blue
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
    RT.scene.depthTexture.dispose();
    for (const k of ["scene", "mir", "fog"]) if (RT[k]) RT[k].dispose();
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
    DH = 1,
    resizeTimer = 0;
  function layout() {
    const Q = QUALITY[qName];
    cssW = Math.max(1, innerWidth);
    cssH = Math.max(1, innerHeight);
    canvas.removeAttribute("style");
    canvas.style.opacity = shown ? "1" : "0";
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
    if (strip !== cssH < STRIP) {
      // a strip and a street need their own distance; keep only the place along the street
      if (strip !== null) {
        if (tween && tween.home) userMoved = tween.moved;
        else if (visit) userMoved = visit.moved;
        tween = visit = null;
        Object.assign(view, wide, { x: view.x });
      }
      strip = cssH < STRIP;
    }
    if (!userMoved && !test.on) Object.assign(view, wide);
    undrawn = true;
    if (auto) auto.settle(performance.now());
  }
  // while his handle moves, the last size is stretched over the window; new buffers are made once it stands still
  function onResize() {
    const s = Math.max(innerWidth / cssW, innerHeight / cssH),
      w = cssW * s,
      h = cssH * s;
    Object.assign(canvas.style, {
      width: w + "px",
      height: h + "px",
      left: (innerWidth - w) / 2 + "px",
      top: (innerHeight - h) / 2 + "px",
      right: "auto",
      bottom: "auto",
    });
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      layout();
      if (running && !lost) frame(performance.now() / 1000, 0.016);
    }, 140);
  }

  /* ---------- camera: target, distance, pitch. Three places: rooftops, the street, a shop window ---------- */
  const STRIP = 190; // css px: at or under this height the window is a strip
  const view = { x: 0, y: 7.2, d: 30, p: 0.04 };
  let wide = null,
    strip = null,
    userMoved = false,
    shown = false;
  const ss = THREE.MathUtils.smoothstep;
  const fit = (hw, hh) => {
    const a = DW / DH,
      tv = Math.tan((camera.fov * Math.PI) / 360);
    return Math.max(hh / tv, hw / (tv * a));
  };
  // wide: all three shops when the frame is wide enough, the middle shop and its neighbours' edges when it is tall
  // a low strip shows the shop fronts and the people in them, not the whole city as small as ants:
  // from the pavement to just over the neon words, whose tops are at 5.5
  // a frame much wider than it is high comes closer, down to where the first floors fill it, as long as every shop
  // that has a project stays in: from further off, few projects left its sides to shut houses and an empty lot
  const mine = SHOPS.filter((S) => S.word),
    mineL = mine.length ? mine[0].cx - mine[0].w / 2 : -15,
    mineR = mine.length ? mine[mine.length - 1].cx + mine[mine.length - 1].w / 2 : 16.5,
    ROW_L = STREET.closed[0].cx - STREET.closed[0].w / 2; // left of this there are no houses
  function wideView() {
    const a = DW / DH,
      k = ss(a, 0.6, 1.05),
      tv = Math.tan((camera.fov * Math.PI) / 360),
      half = (mineR - mineL) / 2,
      row = ((X_END - ROW_L) / 2 - 1.3) / a, // at this height the houses just fill the frame's width
      low = cssH < STRIP;
    let d = low
      ? fit(3, Math.min(3.2, Math.max(2.8, row)))
      : Math.min(fit(5.8 + 11.7 * k, 9.4), 80);
    if (!low) d = Math.min(d, fit(Math.max(17.5, half + 1.5), Math.min(6, Math.max(4.5, row))));
    const hw = d * tv * a,
      // in the middle of his shops when they fit, else where the street starts
      start = low ? 0 : 0.75 * k,
      x = half <= hw * 1.15 ? (mineL + mineR) / 2 : start,
      y = low ? 2.95 : 7.4 - Math.max(0, 9.4 - d * tv);
    return {
      x: Math.max(x, Math.min(ROW_L + hw, (ROW_L + X_END) / 2)),
      y,
      d,
      p: low ? 0.02 : -0.04,
    };
  }
  const wideAt = (i) => ({ ...wide, x: i < 3 && cssH >= STRIP ? wide.x : SHOPS[i].cx });
  function shopView(i) {
    const S = SHOPS[i],
      h = S.floors * 4 + 2;
    if (cssH < STRIP) return { ...wide, x: S.cx };
    const d = fit(S.w / 2 + 1.6, h / 2 + 0.6);
    // a wide frame keeps to the shops: a corner shop stands off the middle, not beside a dark wall
    const last = SHOPS[SHOPS.length - 1],
      room = 0.55 * d * Math.tan((camera.fov * Math.PI) / 360) * (DW / DH),
      from = Math.min(S.cx + S.w, SHOPS[0].cx - SHOPS[0].w / 2 + room),
      to = Math.max(S.cx - S.w, last.cx + last.w / 2 - room);
    const x = from > to ? (from + to) / 2 : Math.min(Math.max(S.cx, from), to);
    return { x, y: h / 2 - 0.4, d, p: 0.0 };
  }
  function windowView(i = 1) {
    const S = SHOPS[i],
      a = DW / DH,
      tv = Math.tan((camera.fov * Math.PI) / 360),
      k = ss(a, 0.6, 1.2);
    return {
      x: (S.g[0] + S.g[1]) / 2 + 0.4 - 0.6 * (1 - k),
      y: 1.8 + 0.5 * (1 - k),
      d: Math.max((2.3 + 1.6 * k) / (tv * a), 1.9 / tv),
      p: 0.06 * (1 - k),
    };
  }
  // a wide frame looks over the roof; a tall one puts the roof line two thirds up, with the lit top floors under it, not a frame of sky
  function roofView(i = 2) {
    const S = SHOPS[i],
      H = S.floors * 4,
      k = ss(DW / DH, 0.75, 1.35),
      d = fit(4.5 + 5.5 * k, 4.2),
      hh = d * Math.tan((camera.fov * Math.PI) / 360);
    return { x: S.cx - 0.5 - 4 * k, y: (H - 0.36 * hh) * (1 - k) + (H + 2) * k, d, p: -0.1 };
  }
  function applyView(v) {
    camera.position.set(v.x, v.y + Math.sin(v.p) * v.d, Math.cos(v.p) * v.d);
    camera.lookAt(v.x, v.y, 0);
    camera.updateMatrixWorld();
    mirCam.position.set(camera.position.x, -camera.position.y, camera.position.z);
    mirCam.lookAt(v.x, -v.y, 0);
    mirCam.updateMatrixWorld();
  }
  const clampView = () => {
    view.x = Math.max(-24, Math.min(X_END - 2, view.x));
    view.y = Math.max(1, Math.min(24, view.y));
    view.d = Math.max(4, Math.min(wide.d * 1.4, view.d));
  };

  /* ---------- the camera moves by itself (Moving camera). Off: it stands still and cuts between places ---------- */
  const HANDS_OFF = 5000,
    SHOW = 6500; // ms without a touch before it moves by itself; how long it stays on a shop
  let tween = null,
    touched = -1e9,
    visit = null,
    news = performance.now(),
    calm = false; // calm: IDLE_MS without a touch or news
  const visits = [];
  const mixView = (A, B, e) => ({
    x: A.x + (B.x - A.x) * e,
    y: A.y + (B.y - A.y) * e,
    d: Math.exp(Math.log(A.d) + (Math.log(B.d) - Math.log(A.d)) * e),
    p: A.p + (B.p - A.p) * e,
  });
  const ease = (e) => (e < 0.5 ? 4 * e * e * e : 1 - Math.pow(-2 * e + 2, 3) / 2);
  function goTo(v, ms = 1000) {
    userMoved = true;
    if (moving) tween = { from: { ...view }, to: v, t0: performance.now(), ms };
    else {
      tween = null;
      Object.assign(view, v);
    }
  }
  const touch = () => {
    touched = news = performance.now();
    tween = null;
    visit = null;
  };
  // someone just asked or finished: go and look, one after the other, then back to where the camera was
  function direct(now) {
    if (tween) {
      const k = Math.min(1, (now - tween.t0) / tween.ms);
      Object.assign(view, mixView(tween.from, tween.to, ease(k)));
      if (k >= 1) {
        if (tween.home) userMoved = tween.moved;
        tween = null;
      }
      return;
    }
    if (!moving) {
      visits.length = 0;
      visit = null;
      return;
    }
    if (now - touched < HANDS_OFF) return;
    if (visit && now < visit.until) return;
    while (
      visits.length &&
      !(visits[0].name === "ask" ? live[visits[0].i].ask : live[visits[0].i].fin)
    )
      visits.shift(); // settled before the camera got there
    const next = visits.shift();
    if (next) {
      const home = visit ? visit.home : { ...view },
        moved = visit ? visit.moved : userMoved;
      goTo(shopView(next.i), 1600);
      visit = { until: now + 1600 + SHOW, home, moved };
    } else if (visit) {
      const { home, moved } = visit;
      visit = null;
      goTo(moved ? home : wide, 1600);
      if (tween) {
        tween.home = true;
        tween.moved = moved;
      }
    }
  }
  // a slow breath when nobody touches it: half a metre side to side, less when close
  const cam = { x: 0, y: 0, d: 1, p: 0 };
  let drift = 0;
  function drifted(now, dt) {
    drift +=
      ((moving && !test.on && now - touched > HANDS_OFF ? 1 : 0) - drift) * Math.min(1, dt * 0.6);
    const k = drift * Math.min(1, view.d / 30),
      t = now / 1000;
    cam.x = view.x + Math.sin(t * 0.17) * 0.8 * k;
    cam.y = view.y + Math.sin(t * 0.11) * 0.2 * k;
    cam.d = view.d;
    cam.p = view.p;
    return cam;
  }

  /* ---------- input: drag pans, pinch or wheel zooms ---------- */
  const ptrs = new Map(),
    delays = [];
  let pinch0 = 0,
    d0 = 0,
    press = null,
    movedAt = 0;
  canvas.addEventListener("pointerdown", (e) => {
    touch();
    press = ptrs.size ? null : { x: e.clientX, y: e.clientY, t: performance.now() };
    canvas.setPointerCapture(e.pointerId);
    ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      pinch0 = Math.hypot(a[0] - b[0], a[1] - b[1]);
      d0 = view.d;
    }
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = ptrs.get(e.pointerId);
    if (!p || test.on) return;
    touched = news = performance.now();
    movedAt = movedAt || e.timeStamp;
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8) press = null;
    const dx = e.clientX - p[0],
      dy = e.clientY - p[1];
    p[0] = e.clientX;
    p[1] = e.clientY;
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
    if (press && e.type === "pointerup" && !test.on && performance.now() - press.t < 600)
      tapAt(e.clientX, e.clientY);
    press = null;
  };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  // a tap: the nearest chat within a finger's width, else the shop whose front is under it
  const REACH = 26,
    spot3 = new THREE.Vector3();
  function onScreen(x, y, z) {
    spot3.set(x, y, z).project(camera);
    return [(spot3.x * 0.5 + 0.5) * cssW, (0.5 - spot3.y * 0.5) * cssH];
  }
  function personAt(px, py) {
    let best = null,
      near = REACH;
    SHOPS.forEach((S, i) => {
      for (const [k, id] of live[i].ids) {
        const [x, , z] = S.seats[k],
          [ax, ay] = onScreen(x, 2.4, z),
          [, by] = onScreen(x, 0.1, z);
        const d = Math.hypot(px - ax, py < ay ? ay - py : Math.max(0, py - by));
        if (d < near) {
          near = d;
          best = id;
        }
      }
    });
    return best;
  }
  function tapAt(px, py) {
    camera.updateMatrixWorld();
    const person = personAt(px, py);
    if (person) {
      hooks.onTap("chat", person);
      return;
    }
    const i = SHOPS.findIndex((S) => {
      const [x0, y0] = onScreen(S.cx - S.w / 2, S.floors * 4 + 1, 0),
        [x1, y1] = onScreen(S.cx + S.w / 2, 0, 0);
      return px >= x0 && px <= x1 && py >= y0 && py <= y1;
    });
    if (i >= 0 && live[i].id) hooks.onTap("shop", live[i].id);
  }
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (test.on) return;
      touch();
      view.d *= Math.exp(e.deltaY * 0.0012);
      userMoved = true;
      clampView();
    },
    { passive: false },
  );

  /* ---------- what the board says: the shops' chats and the weather ---------- */
  const zeros = () => SHOPS.map(() => 0);
  const wx = {
    storm: false,
    rain: 0.3,
    rainT: 0.3,
    nextBolt: 0,
    flashT: -9,
    ask: zeros(),
    done: zeros(),
    fail: zeros(),
    open: zeros(),
  };
  const live = SHOPS.map(() => ({
    id: null,
    open: false,
    ask: 0,
    fin: 0,
    fail: 0,
    since: 0,
    subs: 0,
    seats: new Float32Array(SEATS),
    ids: [],
  }));
  let sky0 = "rain";
  function setWeather(name) {
    if (name === "storm" && !wx.storm) wx.nextBolt = performance.now() / 1000 + 0.8;
    wx.storm = name === "storm";
    wx.rainT = { dry: 0, rain: 0.45, storm: 1 }[name];
  }
  // shops: one entry for a spot, or null for a spot no project has. first: nobody is new, so the camera stays
  function apply({ shops, weather, drones }, first) {
    sky0 = weather;
    if (!test.on) setWeather(weather);
    for (let k = 0; k < NDRONE; k++) chv[CH.drone + k] = drones > k ? 1 : 0;
    live.forEach((L, i) => {
      const N = shops[i],
        before = { ask: L.ask, fin: L.fin };
      Object.assign(L, {
        id: N ? N.id : null,
        open: !!N && N.open,
        ask: N ? N.asks : 0,
        fin: N ? N.finished : 0,
        fail: N ? N.failed : 0,
        since: (N && N.since) || 0,
        subs: N ? N.helpers : 0,
      });
      L.seats.fill(0);
      L.ids = [];
      for (const P of N ? N.people : []) {
        L.seats[P.seat] = STATE[P.state] + (P.manager ? 8 : 0);
        L.ids.push([P.seat, P.id]);
      }
      if (first) {
        wx.ask[i] = L.ask ? 1 : 0;
        wx.done[i] = L.fin ? 1 : 0;
        wx.fail[i] = L.fail ? 1 : 0;
        wx.open[i] = L.open ? 1 : 0;
        return;
      }
      if (L.ask > before.ask) visits.push({ i, name: "ask" });
      else if (L.fin > before.fin) visits.push({ i, name: "done" });
    });
    paintOpen();
    news = performance.now();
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
  // a tired tube: full light, and now and then a stutter down to `low`
  const stutter = (tired, blink, low) => (tired && !blink ? low : 1);
  function channels(t) {
    chv[CH.tv] = 0.55 + 0.45 * hash(Math.floor(t * 7)) * (0.7 + 0.3 * Math.sin(t * 13));
    chv[CH.beacon] = t % 1.4 < 0.25 ? 1 : 0.04;
    chv[CH.screen] = 0.9 + 0.1 * Math.sin(t * 20);
    chv[CH.blade] = stutter(
      hash(Math.floor(t * 0.3) + 7) > 0.85,
      hash(Math.floor(t * 12)) > 0.5,
      0.3,
    );
    chv[CH.bill] = 0.1;
    chv[CH.billLamp] = 1;
    chv[CH.lantern] = 0.9 + 0.1 * Math.sin(t * 3.1);
    chv[CH.one] = 1;
    chv[CH.post] = 1;
    chv[CH.vend] = 0.9;
    chv[CH.inLamp] = 1;
    chv[CH.warm] = 0.9;
    chv[CH.teal] = 0.9;
    chv[CH.fridge] = 0.9;
    chv[CH.cold] = 1;
    chv[CH.tubeL] = stutter(
      hash(Math.floor(t * 0.5) + 3) > 0.8,
      hash(Math.floor(t * 15)) > 0.4,
      0.2,
    );
    chv[CH.nbSign] = 0.45;
    chv[CH.tower] = 0.18;
    chv[CH.nbWin] = 0.3;
    chv[CH.bokeh] = 0.7;
    chv[CH.hill] = 0.6;
    SHOPS.forEach((S, i) => {
      const L = live[i],
        on = wx.open[i],
        sign = 0.12 + 0.88 * on,
        b = Math.floor(t * 9 + i * 3),
        waited = L.since ? (Date.now() - L.since) / 60000 : 0,
        tired = on > 0.5 && hash(Math.floor(t * 0.7) + i * 11) > 0.55;
      chv[S.ch.N] = sign;
      chv[S.ch.F] = sign * stutter(tired, hash(b) > 0.45, 0.35);
      chv[S.ch.ask] = wx.ask[i];
      chv[S.ch.parcel] = wx.done[i] * (0.75 + 0.25 * Math.sin(t * 5));
      chv[S.ch.room] = 0.12 + 0.88 * on;
      chv[S.ch.beam] = wx.ask[i] * (0.35 + 0.4 * (waited >= 10) + 0.5 * (waited >= 30)); // the longer the wait, the stronger the beam
      chv[S.ch.fail] = wx.fail[i] * (0.55 + 0.45 * Math.sin(t * 2.6));
      chv[S.ch.subs] = L.subs;
      chv.set(L.seats, S.ch.seat);
    });
  }

  /* ---------- frame ---------- */
  let last = 0,
    running = false,
    lost = false,
    wasLive = false,
    raf = 0;
  let secFrames = 0,
    secStart = 0,
    gaps = [];
  const test = { on: false, t0: 0, dts: [] };
  // the test path, 20 s: wide, across the shops from first to last, push into a window, up to the roofs, back out
  function testPath(t) {
    const n = SHOPS.length - 1,
      W0 = wide;
    const seg =
      n < 3
        ? [
            [0, W0],
            [3, shopView(0)],
            [7, shopView(2)],
            [11, windowView(1)],
            [15.5, roofView()],
            [20, W0],
          ]
        : [
            [0, W0],
            [2, shopView(0)],
            [10, shopView(n)],
            [13, windowView(n - 1)],
            [16.5, roofView(n)],
            [20, wideAt(n)],
          ];
    let i = 0;
    while (i < seg.length - 2 && t > seg[i + 1][0]) i++;
    const [ta, A] = seg[i],
      [tb, B] = seg[i + 1];
    let e = Math.min(1, Math.max(0, (t - ta) / (tb - ta)));
    e = e < 0.5 ? 2 * e * e : 1 - Math.pow(-2 * e + 2, 2) / 2;
    return mixView(A, B, e);
  }
  function startTest() {
    test.on = true;
    tween = visit = null;
    visits.length = 0;
    test.t0 = news = performance.now();
    test.dts = [];
    test.stormOn = false;
    test.stormOff = false;
  }
  function endTest() {
    test.on = false;
    setWeather(sky0);
    userMoved = false;
    Object.assign(view, wide);
    hooks.onStat({ type: "test-done", dts: test.dts.slice(1), q: qName });
  }
  // Auto: what the governor wants, applied and told to the page
  function autoSays(r) {
    if (!r) return;
    if (r.probe) {
      probe = { fps: r.fps, ticks: [] };
      return;
    }
    if (r.to) {
      qName = r.to;
      layout();
    }
    if (r.advise) hooks.onSlow();
  }
  // frame pacing: a screen that ticks faster than the level's rate (90, 120 a second, or Low on 60) is held to the rate,
  // by time due and not by "every second tick", so a 90 Hz phone gets 60 and not 45
  let probe = null,
    lastTick = 0,
    tickAvg = 16.7,
    due = 0;
  function paced(now, fps) {
    const step = 1000 / fps;
    if (tickAvg > step * 0.9) {
      due = now;
      return true;
    }
    if (now < due - tickAvg * 0.5) return false;
    due += step;
    if (now - due > step || due - now > step * 1.5) due = now + step;
    return true;
  }
  let edges = "";
  function tellEdges() {
    // who asks outside the frame, so the page can point at them
    const hw = halfWidth(),
      L = [],
      Rr = [];
    SHOPS.forEach((S, i) => {
      if (live[i].ask) {
        if (S.cx < view.x - hw) L.push(i);
        else if (S.cx > view.x + hw) Rr.push(i);
      }
    });
    const k = L + "|" + Rr;
    if (k !== edges) {
      edges = k;
      hooks.onEdges(L, Rr);
    }
  }
  const halfWidth = () => (view.d * Math.tan((camera.fov * Math.PI) / 360) * DW) / DH;
  // the 20 s test's own step: its path, and rain that turns to a storm half way
  function stepTest(now, dt) {
    const tt = (now - test.t0) / 1000;
    if (dt) test.dts.push(dt);
    if (tt >= 8 && !test.stormOn) {
      test.stormOn = true;
      setWeather("storm");
    }
    if (tt >= 14 && !test.stormOff) {
      test.stormOff = true;
      setWeather("rain");
    }
    Object.assign(view, testPath(Math.min(tt, 20)));
    if (tt >= 20) endTest();
  }
  function tellNumbers(now) {
    if (movedAt) {
      delays.push(performance.now() - movedAt);
      movedAt = 0;
      if (delays.length >= 60) hooks.onStat({ type: "touch", delays: delays.splice(0) });
    }
    secFrames++;
    if (!secStart) secStart = now;
    if (now - secStart < 1000) return;
    const fps = (secFrames * 1000) / (now - secStart);
    hooks.onStat({ type: "stats", fps, rafGaps: gaps, q: qName });
    secFrames = 0;
    secStart = now;
    gaps = [];
    tellEdges();
  }
  // nothing is drawn for a few ticks: how fast does the screen itself go?
  function stepProbe(now, tick) {
    probe.ticks.push(tick);
    if (probe.ticks.length < 11) return;
    const idle = probe.ticks.slice(3).sort((a, b) => a - b)[4],
      fps = probe.fps;
    probe = null;
    last = 0;
    if (auto) autoSays(auto.probed(now, idle, fps));
  }
  let restUntil = 0,
    undrawn = false; // the canvas has a new size and nothing on it
  /** A frame of a software GPU shows as a late tick, its own or the next one's. */
  function resting(now, tick) {
    if (tick > SOFTWARE_HELD_MS) restUntil = now + tick * SOFTWARE_REST;
    return now < restUntil && now - touched > SOFTWARE_HAND_MS;
  }
  function frameRate() {
    if (hooks.software) return SOFTWARE_FPS;
    return calm ? Math.min(IDLE_FPS, QUALITY[qName].fps) : QUALITY[qName].fps;
  }
  function drawsNow(now, tick) {
    const rests = hooks.software && resting(now, tick);
    if (undrawn) {
      undrawn = false;
      return true;
    }
    if (rests) return false;
    if (tick < 60) tickAvg += (tick - tickAvg) * 0.05;
    return paced(now, frameRate());
  }
  function loop(now) {
    raf = 0;
    if (!running || lost) return;
    raf = requestAnimationFrame(loop);
    const tick = lastTick ? now - lastTick : 16.7;
    if (lastTick) gaps.push(tick);
    lastTick = now;
    const quiet = now - news > IDLE_MS && !test.on;
    if (quiet !== calm) {
      calm = quiet;
      probe = null;
      if (auto) auto.settle(now);
    }
    if (probe) {
      stepProbe(now, tick);
      return;
    }
    if (!drawsNow(now, tick)) return;
    const fresh = !last,
      dt = fresh ? 16.7 : now - last;
    last = now;
    const t = now / 1000;
    if (auto && !fresh && !calm) autoSays(auto.frame(now, dt, tick)); // the calm rate says nothing about speed
    if (test.on) stepTest(now, fresh ? 0 : dt);
    else direct(now);
    frame(t, Math.min(dt, 100) / 1000);
    tellNumbers(now);
    if (!wasLive) {
      wasLive = true;
      hooks.onFrame(true);
    }
  }
  function frame(t, dt) {
    const Q = QUALITY[qName];
    wx.rain += (wx.rainT - wx.rain) * Math.min(1, dt * 1.5);
    live.forEach((L, i) => {
      for (const [k, to] of [
        ["ask", L.ask],
        ["done", L.fin],
        ["fail", L.fail],
        ["open", L.open],
      ])
        wx[k][i] += ((to ? 1 : 0) - wx[k][i]) * Math.min(1, dt * 3);
    });
    if (wx.storm && t > wx.nextBolt) {
      wx.flashT = t;
      wx.nextBolt = t + 5 + Math.random() * 2;
    }
    const flash = flashAt(t);
    const hw = halfWidth();
    channels(t);
    uploadLights(hw);
    cullShops(hw);
    if (Q.fog) pickShafts(hw);
    const U = sharedU;
    U.uTime.value = t;
    U.uFlash.value = flash;
    U.uWind.value = wx.storm ? 0.45 : 0.18;
    skyMat.uniforms.uStorm.value = wx.storm ? 1 : 0;
    skyMat.uniforms.uAsk.value = Math.max(...wx.ask);
    groundMat.uniforms.uRain.value = wx.rain;
    rainU.uAmt.value = (wx.rain * Q.rain) / RAIN_CAP;
    rainMesh.geometry.instanceCount = Q.rain;
    splashMesh.geometry.instanceCount = Math.round(Q.splash * (0.3 + wx.rain * 0.7));
    U.uBump.value = Q.bump ? 1 : 0;
    applyView(drifted(t * 1000, dt));
    U.uCamPos.value.copy(camera.position);
    rainU.uFocus.value.set(view.x, view.y, camera.position.z);
    rainU.uLens.value.set(Math.tan((camera.fov * Math.PI) / 360), camera.aspect);
    skyMat.uniforms.uInvVP.value
      .copy(camera.projectionMatrix)
      .multiply(camera.matrixWorldInverse)
      .invert();
    glowMat.uniforms.uCone.value = Q.fog ? 0.3 : 1;
    renderer.info.reset();
    if (Q.mirror && RT.mir) {
      U.uMatFog.value = 1;
      ground.visible = false;
      rainMesh.visible = splashMesh.visible = false;
      const sv = skyMat.uniforms.uInvVP.value.clone();
      skyMat.uniforms.uInvVP.value
        .copy(mirCam.projectionMatrix)
        .multiply(mirCam.matrixWorldInverse)
        .invert();
      U.uCamPos.value.copy(mirCam.position);
      skyMat.uniforms.uDim.value = 0.4;
      renderer.setRenderTarget(RT.mir);
      renderer.render(scene, mirCam);
      skyMat.uniforms.uDim.value = 1;
      skyMat.uniforms.uInvVP.value.copy(sv);
      U.uCamPos.value.copy(camera.position);
      ground.visible = true;
      rainMesh.visible = splashMesh.visible = true;
      groundMat.uniforms.tMir.value = RT.mir.texture;
      groundMat.uniforms.uMirVP.value
        .copy(mirCam.projectionMatrix)
        .multiply(mirCam.matrixWorldInverse);
      groundMat.uniforms.uUseMir.value = 1;
    } else groundMat.uniforms.uUseMir.value = 0;
    U.uMatFog.value = Q.fog ? 0 : 1;
    glowMesh.visible = rainMesh.visible = splashMesh.visible = glassMesh.visible = false;
    renderer.setRenderTarget(RT.scene);
    renderer.render(scene, camera);
    if (Q.fog) {
      const fu = fogMat.uniforms;
      fu.tDepth.value = RT.scene.depthTexture;
      fu.uInvProj.value.copy(camera.projectionMatrixInverse);
      fu.uCamW.value.copy(camera.matrixWorld);
      const far = ss(camera.position.z, 4, 11);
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

  /* ---------- what entry.ts drives ---------- */
  // a gap that says nothing about speed: do not measure across it
  function rest() {
    last = lastTick = 0;
    probe = null;
    if (auto) auto.settle(performance.now());
  }
  function setQ(q) {
    if (q === "auto") {
      if (!auto) {
        auto = new AutoLevel(FPS);
        qName = auto.level;
        layout();
      }
    } else {
      auto = null;
      probe = null;
      if (q !== qName) {
        qName = q;
        layout();
      }
    }
  }
  // draws once without running: the page is warm before the board shows it
  function drawOnce() {
    if (lost) return;
    frame(performance.now() / 1000, 0.016);
    shown = true;
    canvas.style.opacity = "1";
    hooks.onFrame(false);
  }
  function resume() {
    if (running || lost) return;
    running = true;
    wasLive = false;
    news = performance.now();
    rest();
    secStart = secFrames = 0;
    gaps = [];
    raf = requestAnimationFrame(loop);
  }
  function pause() {
    running = false;
    cancelAnimationFrame(raf);
    raf = 0;
    if (test.on) endTest();
  }
  function dispose() {
    pause();
    lost = true;
    clearTimeout(resizeTimer);
    window.removeEventListener("resize", onResize);
    freeRT();
    for (const o of scene.children) {
      o.geometry.dispose();
      o.material.dispose();
    }
    for (const t of [texA, texE, texLF, texLG, texAO, texOpen]) t.dispose();
    for (const m of [downMat, upMat, compMat, fogMat, fogApplyMat]) m.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
  function setMoving(on) {
    moving = !!on;
    if (!moving) {
      if (tween) Object.assign(view, tween.to);
      tween = visit = null;
      visits.length = 0;
      drift = 0;
    }
  }
  window.addEventListener("resize", onResize);
  layout();
  if (hooks.camera) {
    Object.assign(view, hooks.camera);
    userMoved = true;
    clampView();
  }
  return {
    apply,
    drawOnce,
    resume,
    pause,
    dispose,
    setQ,
    setMoving,
    startTest,
    glance: (i) => {
      touch();
      goTo(shopView(i));
    },
    get camera() {
      return userMoved ? { ...view } : null;
    },
    get testing() {
      return test.on;
    },
    gpu: gpuName,
  };
}
