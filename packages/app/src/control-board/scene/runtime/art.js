// Pixel art for the street, painted by code at start-up into one atlas: albedo (A) and light (E).
// Scale: 16 texels to the metre, so a 1.75 m person is 28 texels tall, as in The Last Night's sprites.
export const TPM = 16;
export const AW = 1024,
  AH = 576;

export function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}
const hex = (c) => {
  const n = parseInt(c.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const rgb = (r, g, b, a = 1) => `rgba(${r | 0},${g | 0},${b | 0},${a})`;
const shade = (c, k) => {
  const [r, g, b] = hex(c);
  return rgb(Math.min(255, r * k), Math.min(255, g * k), Math.min(255, b * k));
};

// tube letters, 4 x 7 cells
export const GL = {
  P: ["1110", "1001", "1001", "1110", "1000", "1000", "1000"],
  A: ["0110", "1001", "1001", "1111", "1001", "1001", "1001"],
  S: ["0111", "1000", "1000", "0110", "0001", "0001", "1110"],
  E: ["1111", "1000", "1000", "1110", "1000", "1000", "1111"],
  O: ["0110", "1001", "1001", "1001", "1001", "1001", "0110"],
  F: ["1111", "1000", "1000", "1110", "1000", "1000", "1000"],
  I: ["1110", "0100", "0100", "0100", "0100", "0100", "1110"],
  T: ["1110", "0100", "0100", "0100", "0100", "0100", "0100"],
  U: ["1001", "1001", "1001", "1001", "1001", "1001", "0110"],
  R: ["1110", "1001", "1001", "1110", "1010", "1001", "1001"],
  Z: ["1111", "0001", "0010", "0100", "1000", "1000", "1111"],
  M: ["1001", "1111", "1111", "1001", "1001", "1001", "1001"],
  D: ["1110", "1001", "1001", "1001", "1001", "1001", "1110"],
  C: ["0111", "1000", "1000", "1000", "1000", "1000", "0111"],
  V: ["1001", "1001", "1001", "1001", "1001", "0110", "0110"],
  B: ["1110", "1001", "1001", "1110", "1001", "1001", "1110"],
  L: ["1000", "1000", "1000", "1000", "1000", "1000", "1111"],
  N: ["1001", "1101", "1101", "1011", "1011", "1001", "1001"],
  2: ["0110", "1001", "0001", "0010", "0100", "1000", "1111"],
  4: ["1001", "1001", "1001", "1111", "0001", "0001", "0001"],
  H: ["1001", "1001", "1001", "1111", "1001", "1001", "1001"],
  G: ["0111", "1000", "1000", "1011", "1001", "1001", "0111"],
  J: ["0001", "0001", "0001", "0001", "0001", "1001", "0110"],
  K: ["1001", "1001", "1010", "1100", "1010", "1001", "1001"],
  Q: ["0110", "1001", "1001", "1001", "1011", "1001", "0111"],
  W: ["1001", "1001", "1001", "1001", "1111", "1111", "1001"],
  X: ["1001", "1001", "0110", "0110", "0110", "1001", "1001"],
  Y: ["1001", "1001", "1001", "0110", "0100", "0100", "0100"],
  0: ["0110", "1001", "1001", "1001", "1001", "1001", "0110"],
  1: ["0100", "1100", "0100", "0100", "0100", "0100", "1110"],
  3: ["1110", "0001", "0001", "0110", "0001", "0001", "1110"],
  5: ["1111", "1000", "1000", "1110", "0001", "0001", "1110"],
  6: ["0110", "1000", "1000", "1110", "1001", "1001", "0110"],
  7: ["1111", "0001", "0001", "0010", "0100", "0100", "0100"],
  8: ["0110", "1001", "1001", "0110", "1001", "1001", "0110"],
  9: ["0110", "1001", "1001", "0111", "0001", "0001", "0110"],
};

const pick = (n, a, b, c) => {
  if (n > 0) return a;
  return n < 0 ? b : c;
};

// oxlint-disable-next-line complexity -- the street-2 demo's textures, painted one after another onto one atlas.
export function buildArt(words) {
  const cA = document.createElement("canvas");
  cA.width = AW;
  cA.height = AH;
  const cE = document.createElement("canvas");
  cE.width = AW;
  cE.height = AH;
  const A = cA.getContext("2d", { willReadFrequently: true }),
    E = cE.getContext("2d");
  E.fillStyle = "#000";
  E.fillRect(0, 0, AW, AH);
  const R = {};
  let sx = 0,
    sy = 0,
    sh = 0;
  const alloc = (name, w, h) => {
    if (sx + w > AW) {
      sx = 0;
      sy += sh + 1;
      sh = 0;
    }
    if (sy + h > AH) throw new Error("atlas full at " + name);
    const r = { x: sx, y: sy, w, h };
    sx += w + 1;
    sh = Math.max(sh, h);
    R[name] = r;
    return r;
  };
  const P = (r) => ({
    f: (x, y, w, h, c) => {
      A.fillStyle = c;
      A.fillRect(r.x + x, r.y + y, w, h);
    },
    p: (x, y, c) => {
      A.fillStyle = c;
      A.fillRect(r.x + x, r.y + y, 1, 1);
    },
    e: (x, y, w, h, c) => {
      E.fillStyle = c;
      E.fillRect(r.x + x, r.y + y, w, h);
    },
    ln: (x0, y0, x1, y1, w, c) => {
      A.fillStyle = c;
      const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
      for (let i = 0; i <= n; i++)
        A.fillRect(
          r.x + Math.round(x0 + ((x1 - x0) * i) / n),
          r.y + Math.round(y0 + ((y1 - y0) * i) / n),
          w,
          1,
        );
    },
    clear: () => A.clearRect(r.x, r.y, r.w, r.h),
  });
  const noise = (r, seed, base, amp, k = 1) => {
    const q = rng(seed),
      [br, bg, bb] = hex(base);
    for (let y = 0; y < r.h; y++)
      for (let x = 0; x < r.w; x++) {
        const v = 1 + (q() - 0.5) * amp;
        A.fillStyle = rgb(br * v * k, bg * v * k, bb * v * k);
        A.fillRect(r.x + x, r.y + y, 1, 1);
      }
  };
  // a 1 px dark outline around every cut-out shape, and a light rim on its top edges: figures read at phone size
  // round: the right side falls into shade, so a figure has a lit side and a dark side instead of one flat tone
  const outline = (r, rim = 0.28, ink = [6, 7, 10], round = false) => {
    const img = A.getImageData(r.x, r.y, r.w, r.h),
      d = img.data,
      w = r.w,
      h = r.h,
      a = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : d[(y * w + x) * 4 + 3]);
    if (round)
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
          if (a(x, y)) {
            const near = [1, 2, 3].findIndex((step) => !a(x + step, y)),
              k = near < 0 ? 1 : [0.5, 0.68, 0.85][near],
              i = (y * w + x) * 4;
            d[i] *= k;
            d[i + 1] *= k;
            d[i + 2] *= k;
          }
    const add = [];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (d[i + 3] === 0) {
          if (a(x - 1, y) || a(x + 1, y) || a(x, y - 1) || a(x, y + 1)) add.push(i);
        } else if (rim && (!a(x, y - 1) || !a(x - 1, y))) {
          d[i] = Math.min(255, d[i] * (1 + rim) + 18);
          d[i + 1] = Math.min(255, d[i + 1] * (1 + rim) + 16);
          d[i + 2] = Math.min(255, d[i + 2] * (1 + rim) + 14);
        }
      }
    for (const i of add) {
      d[i] = ink[0];
      d[i + 1] = ink[1];
      d[i + 2] = ink[2];
      d[i + 3] = 255;
    }
    A.putImageData(img, r.x, r.y);
  };

  /* ---------- walls: dark, stained by rain from every ledge, slab line each floor (4 m tile) ---------- */
  const concrete = (name, seed, base, brick) => {
    const r = alloc(name, 64, 64),
      d = P(r),
      q = rng(seed);
    noise(r, seed, base, 0.16);
    if (brick)
      for (let y = 4; y < 64; y += 4) {
        d.f(0, y, 64, 1, "rgba(0,0,0,.35)");
        for (let x = (y >> 2) % 2 ? 0 : 4; x < 64; x += 8) d.f(x, y - 3, 1, 3, "rgba(0,0,0,.3)");
        for (let k = 0; k < 6; k++)
          d.f((q() * 60) | 0, y - 3, 7, 3, `rgba(${q() < 0.5 ? "0,0,0,.15" : "255,190,150,.06"})`);
      }
    for (let i = 0; i < 26; i++) {
      const x = (q() * 64) | 0,
        len = 6 + q() * 40,
        w = 1 + ((q() * 3) | 0);
      for (let y = 4; y < 4 + len && y < 64; y++)
        d.f(x, y, w, 1, `rgba(0,0,0,${0.22 * (1 - (y - 4) / len)})`);
    }
    for (let i = 0; i < 40; i++)
      d.f(
        (q() * 64) | 0,
        (q() * 64) | 0,
        1 + ((q() * 2) | 0),
        1,
        q() < 0.5 ? "rgba(0,0,0,.25)" : "rgba(255,255,255,.05)",
      );
    d.f(0, 0, 64, 3, shade(base, 1.25));
    d.f(0, 3, 64, 1, "rgba(0,0,0,.45)");
    if (!brick) for (let x = 0; x < 64; x += 32) d.f(x, 4, 1, 60, "rgba(0,0,0,.28)");
    for (let x = 0; x < 64; x++)
      if (q() < 0.35) d.f(x, 60 + ((q() * 4) | 0), 1, 4, "rgba(20,40,25,.35)");
  };
  concrete("conc", 11, "#3a3c40");
  concrete("concG", 14, "#30403c");
  concrete("brick", 15, "#4a2e26", true);
  concrete("concSide", 12, "#34363a");
  concrete("nbWall", 13, "#2c2e33");
  concrete("nbWarm", 16, "#3a322c", true);
  {
    const r = alloc("roof", 32, 32);
    noise(r, 14, "#2a2b2e", 0.3);
  }
  {
    const r = alloc("metal", 8, 8);
    noise(r, 15, "#4a4e55", 0.2);
  }
  {
    const r = alloc("darkMetal", 8, 8);
    noise(r, 16, "#1d1f24", 0.2);
  }
  {
    const r = alloc("rust", 8, 8);
    noise(r, 17, "#5a3a2a", 0.35);
  }
  {
    const r = alloc("black", 4, 4);
    P(r).f(0, 0, 4, 4, "#08090b");
  }
  {
    const r = alloc("wood", 16, 8);
    noise(r, 18, "#5a3a24", 0.25);
    const d = P(r);
    for (let y = 0; y < 8; y += 4) d.f(0, y, 16, 1, "rgba(0,0,0,.35)");
  }
  {
    const r = alloc("seat", 8, 8);
    noise(r, 19, "#8a2f2a", 0.15);
  }
  {
    const r = alloc("white", 4, 4);
    P(r).f(0, 0, 4, 4, "#ffffff");
    P(r).e(0, 0, 4, 4, "#ffffff");
  }
  {
    const r = alloc("tube", 4, 4);
    P(r).f(0, 0, 4, 4, "#e8f0ff");
    P(r).e(0, 0, 4, 4, "#ffffff");
  }

  /* ---------- upper windows, 20 x 26: frame, sill, glass; lit ones carry a room in E ---------- */
  const winFrame = (d) => {
    d.f(0, 0, 20, 26, "#15171b");
    d.f(1, 1, 18, 23, "#0b0d10");
    d.f(0, 24, 20, 2, "#4a4c52");
    d.f(9, 1, 2, 23, "#15171b");
  };
  {
    const r = alloc("winDark", 20, 26),
      d = P(r),
      q = rng(21);
    winFrame(d);
    for (let i = 0; i < 5; i++) d.f(2 + ((q() * 14) | 0), 2, 1, 21, "rgba(90,120,140,.12)");
    d.f(2, 2, 7, 1, "rgba(120,150,170,.2)");
  }
  const litWin = (name, warm, extra) => {
    const r = alloc(name, 20, 26),
      d = P(r);
    winFrame(d);
    for (let y = 1; y < 24; y++) {
      const t = y / 24;
      d.e(
        1,
        y,
        18,
        1,
        warm
          ? rgb(255 * (0.9 - t * 0.3), 170 * (0.9 - t * 0.4), 80 * (0.8 - t * 0.4))
          : rgb(80 * (0.9 - t * 0.3), 210 * (0.9 - t * 0.3), 200 * (0.9 - t * 0.35)),
      );
    }
    d.f(1, 1, 18, 23, warm ? "#6a4020" : "#1d4a4c");
    d.e(9, 1, 2, 23, "#000");
    d.f(9, 1, 2, 23, "#15171b");
    if (extra) extra(d);
  };
  litWin("winBlind", true, (d) => {
    for (let y = 1; y < 12; y += 2) {
      d.f(1, y, 18, 1, "#c9a070");
      d.e(1, y, 18, 1, "#7a5530");
      d.e(1, y + 1, 18, 1, "#3a2510");
    }
    d.f(1, 12, 18, 1, "#2a1a10");
    d.e(1, 12, 18, 1, "#000");
    d.f(13, 16, 4, 8, "#2a1a12");
    d.e(13, 16, 4, 8, "#2a1406");
  });
  litWin("winPlant", false, (d) => {
    const q = rng(22);
    for (let i = 0; i < 26; i++) {
      const x = 2 + ((q() * 7) | 0),
        y = 12 + ((q() * 12) | 0);
      d.f(x, y, 2, 2, "#0f2a1a");
      d.e(x, y, 2, 2, "#020806");
    }
    d.f(3, 21, 5, 3, "#3a2a1a");
    d.e(3, 21, 5, 3, "#000");
  });
  litWin("winCurtain", true, (d) => {
    for (let y = 1; y < 24; y++) {
      d.e(1, y, 4, 1, "#7a2a1a");
      d.e(15, y, 4, 1, "#7a2a1a");
      d.f(1, y, 4, 1, "#8a2a20");
      d.f(15, y, 4, 1, "#8a2a20");
    }
    d.e(6, 18, 8, 6, "#3a2010");
  });
  litWin("winTV", false, (d) => {
    d.e(1, 1, 18, 23, "#13304a");
    d.f(1, 1, 18, 23, "#102030");
    d.e(2, 17, 8, 7, "#050a10");
    d.f(2, 17, 8, 7, "#0a0c10");
  });
  litWin("winShadow", true, () => {});
  litWin("winShelf", true, (d) => {
    for (let y = 6; y < 24; y += 6) {
      d.f(1, y, 18, 1, "#2a1a10");
      d.e(1, y, 18, 1, "#1a0e04");
      for (let x = 2; x < 18; x += 2)
        if ((x * 7 + y) % 5 > 1) {
          d.e(x, y - 3, 1, 3, ["#6a2a10", "#2a4a3a", "#7a6a30"][(x + y) % 3]);
        }
    }
  });
  {
    const r = alloc("shadowMan", 8, 18),
      d = P(r);
    d.clear();
    d.f(2, 0, 4, 4, "#140a05");
    d.f(1, 4, 6, 9, "#140a05");
    d.f(0, 5, 1, 6, "#140a05");
    d.f(7, 5, 1, 6, "#140a05");
    d.f(1, 13, 6, 5, "#140a05");
  }
  {
    const r = alloc("winSmall", 10, 8),
      d = P(r);
    d.f(0, 0, 10, 8, "#15171b");
    d.f(1, 1, 8, 6, "#0b0d10");
  }

  /* ---------- rooms: three kinds (bar, gym, books) ---------- */
  {
    const r = alloc("inWall", 32, 32),
      d = P(r),
      q = rng(31);
    noise(r, 31, "#8a6a4a", 0.08);
    for (let y = 0; y < 32; y += 4) d.f(0, y, 32, 1, "rgba(0,0,0,.12)");
    d.f(0, 20, 32, 12, "#6a7a6a");
    for (let x = 0; x < 32; x += 4) d.f(x, 20, 1, 12, "rgba(0,0,0,.25)");
    for (let y = 20; y < 32; y += 4) d.f(0, y, 32, 1, "rgba(0,0,0,.25)");
    for (let i = 0; i < 6; i++) d.f((q() * 30) | 0, (q() * 18) | 0, 2, 3, "rgba(60,30,10,.25)");
  }
  {
    const r = alloc("inWallGym", 32, 32),
      d = P(r);
    noise(r, 35, "#7a8a86", 0.06);
    for (let x = 0; x < 32; x += 4) d.f(x, 0, 1, 32, "rgba(0,0,0,.18)");
    for (let y = 0; y < 32; y += 4) d.f(0, y, 32, 1, "rgba(0,0,0,.18)");
    d.f(0, 14, 32, 3, "#2a8a7a");
  }
  {
    const r = alloc("inWallBook", 32, 32),
      d = P(r);
    noise(r, 36, "#6a2a22", 0.08);
    for (let y = 0; y < 32; y += 8)
      for (let x = ((y >> 3) % 2) * 4; x < 32; x += 8) {
        d.p(x, y + 3, "#8a4a30");
        d.p(x + 1, y + 4, "#8a4a30");
        d.p(x - 1, y + 4, "#8a4a30");
        d.p(x, y + 5, "#8a4a30");
      }
    d.f(0, 22, 32, 10, "#3a2214");
    d.f(0, 22, 32, 1, "#8a6a3a");
  }
  {
    const r = alloc("inFloor", 16, 16),
      d = P(r);
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 16; x++) d.p(x, y, ((x >> 3) + (y >> 3)) & 1 ? "#5a5048" : "#2e2824");
  }
  {
    const r = alloc("inFloorW", 16, 16),
      d = P(r);
    noise(r, 37, "#4a3424", 0.12);
    for (let y = 0; y < 16; y += 4) d.f(0, y, 16, 1, "rgba(0,0,0,.35)");
  }
  {
    const r = alloc("inCeil", 16, 16);
    noise(r, 33, "#4a3a2c", 0.1);
  }
  {
    const r = alloc("shelf", 96, 28),
      d = P(r),
      q = rng(34);
    d.f(0, 0, 96, 28, "#2a1c12");
    const cols = [
      "#c84a3a",
      "#e8c060",
      "#3aa070",
      "#5a8ad0",
      "#d07a2a",
      "#e0e0d0",
      "#7a3a8a",
      "#2a6a4a",
    ];
    for (let b = 0; b < 3; b++) {
      const by = 8 + b * 9;
      d.f(0, by, 96, 1, "#6a4a2a");
      let x = 2;
      while (x < 92) {
        const box = q() < 0.3,
          w = box ? 4 + ((q() * 4) | 0) : 2,
          h = box ? 3 + ((q() * 3) | 0) : 4 + ((q() * 3) | 0),
          c = cols[(q() * cols.length) | 0];
        if (box) d.f(x, by - h, w, h, c);
        else {
          d.f(x, by - h + 1, w, h - 1, c);
          d.p(x, by - h, shade(c, 0.6));
          d.p(x, by - h + 2, "rgba(255,255,255,.5)");
        }
        x += w + 1 + ((q() * 2) | 0);
      }
    }
  }
  {
    const r = alloc("books", 96, 56),
      d = P(r),
      q = rng(38);
    d.f(0, 0, 96, 56, "#1e120a");
    const cols = [
      "#7a2a20",
      "#2a4a34",
      "#c8b890",
      "#3a2a4a",
      "#8a6a2a",
      "#5a1a14",
      "#e0d0a0",
      "#2a3a5a",
    ];
    for (let b = 0; b < 5; b++) {
      const by = 10 + b * 11;
      d.f(0, by, 96, 2, "#5a3a20");
      let x = 1;
      while (x < 94) {
        const w = 1 + ((q() * 3) | 0),
          h = 6 + ((q() * 3) | 0),
          c = cols[(q() * cols.length) | 0];
        if (q() < 0.06) {
          x += 3;
          continue;
        }
        d.f(x, by - h, w, h, c);
        if (w > 1) d.p(x, by - h + 2, "rgba(255,230,160,.45)");
        x += w;
      }
    }
    for (let x = 0; x < 96; x += 32) d.f(x, 0, 2, 56, "#3a2414");
  }
  {
    const r = alloc("gymRack", 64, 28),
      d = P(r),
      q = rng(39);
    d.clear();
    d.f(0, 4, 64, 2, "#202226");
    d.f(0, 16, 64, 2, "#202226");
    d.f(0, 0, 2, 28, "#202226");
    d.f(62, 0, 2, 28, "#202226");
    d.f(31, 0, 2, 28, "#202226");
    for (let x = 4; x < 60; x += 6) {
      const c = ["#141518", "#a02a2a", "#2a5aa0", "#c8b040"][(q() * 4) | 0];
      const s = 3 + ((q() * 3) | 0);
      d.f(x, 16 - s * 2, 4, s * 2, c);
      d.p(x + 1, 16 - s, "#6a6e74");
    }
    for (let x = 4; x < 60; x += 5) {
      d.f(x, 24, 4, 2, "#2a2c30");
      d.f(x + 1, 25, 2, 1, "#888");
    }
  }
  {
    const r = alloc("mirror", 32, 24),
      d = P(r);
    d.f(0, 0, 32, 24, "#8aa0aa");
    for (let i = 0; i < 6; i++) d.ln(4 + i * 5, 23, 10 + i * 5, 0, 1, "rgba(255,255,255,.18)");
    d.f(0, 0, 32, 1, "#2a2c30");
    d.f(0, 23, 32, 1, "#2a2c30");
  }
  {
    const r = alloc("fridge", 16, 30),
      d = P(r),
      q = rng(40);
    d.f(0, 0, 16, 30, "#d0d6dc");
    d.f(1, 1, 14, 26, "#0a1418");
    d.e(1, 1, 14, 26, "#1a4a4a");
    for (let y = 2; y < 26; y += 6) {
      d.f(1, y + 4, 14, 1, "#6a7a80");
      for (let x = 2; x < 14; x += 2) {
        const c = ["#40c0a0", "#e0e040", "#e04040", "#f0f0f0"][(q() * 4) | 0];
        d.f(x, y, 1, 4, c);
        d.e(x, y, 1, 4, shade(c, 0.7));
      }
    }
    d.e(0, 0, 16, 1, "#a0f0e0");
  }
  {
    const r = alloc("counter", 64, 18),
      d = P(r);
    for (let x = 0; x < 64; x++)
      d.f(x, 0, 1, 18, x % 8 === 0 ? "#2a1a10" : shade("#5a3a24", 0.85 + ((x * 7) % 5) / 25));
    d.f(0, 0, 64, 2, "#8a6a4a");
    d.f(0, 16, 64, 2, "#1a120c");
  }
  {
    const r = alloc("screen", 26, 15),
      d = P(r);
    d.f(0, 0, 26, 15, "#111418");
    d.e(1, 1, 24, 13, "#021014");
    for (let y = 2; y < 14; y += 2) {
      const w = 4 + ((y * 37) % 17);
      d.e(2, y, w, 1, "#20d0e0");
      d.e(3 + w, y, 3, 1, "#0a6070");
    }
  }
  {
    const r = alloc("lampShade", 8, 6),
      d = P(r);
    d.f(0, 0, 8, 6, "#2a1a10");
    d.e(0, 5, 8, 1, "#ffb050");
  }
  {
    const r = alloc("lantern", 12, 16),
      d = P(r);
    d.clear();
    d.f(3, 0, 6, 1, "#1a1010");
    d.f(1, 1, 10, 14, "#c02a1a");
    d.f(0, 3, 12, 10, "#c02a1a");
    for (let y = 2; y < 15; y += 3) d.f(0, y, 12, 1, "#6a1008");
    d.f(3, 15, 6, 1, "#1a1010");
    for (let y = 1; y < 15; y++) {
      const k = 1 - Math.abs(y - 8) / 9;
      d.e(1, y, 10, 1, rgb(255 * k, 70 * k, 20 * k));
    }
  }
  {
    const r = alloc("banker", 8, 6),
      d = P(r);
    d.clear();
    d.f(0, 0, 8, 3, "#1a5a3a");
    d.e(0, 2, 8, 1, "#ffc070");
    d.f(3, 3, 2, 3, "#b09040");
  }

  /* ---------- awnings (striped cloth) and a tiled canopy ---------- */
  const awning = (name, c1, c2, seed) => {
    const r = alloc(name, 16, 16),
      d = P(r),
      q = rng(seed);
    for (let x = 0; x < 16; x++) {
      const c = x < 8 ? c1 : c2;
      for (let y = 0; y < 16; y++) d.p(x, y, shade(c, 0.8 + q() * 0.25 - y / 60));
    }
    for (let i = 0; i < 10; i++) d.f((q() * 16) | 0, 10 + ((q() * 6) | 0), 1, 3, "rgba(0,0,0,.25)");
    const e = alloc(name + "Edge", 16, 4),
      de = P(e);
    de.clear();
    for (let x = 0; x < 16; x++)
      de.f(x, 0, 1, 2 + ((x >> 1) & 1) * 2, shade(x < 8 ? c1 : c2, 0.82));
  };
  awning("awnR", "#b0302e", "#d8cfb0", 41);
  awning("awnG", "#2a7a5a", "#d0d8c0", 42);
  awning("awnB", "#2a4a8a", "#c8d0d8", 44);
  awning("awnY", "#b0782a", "#d8cfb0", 45);
  {
    const r = alloc("curb", 32, 6),
      d = P(r);
    noise(r, 46, "#7c7e82", 0.14);
    d.f(0, 5, 32, 1, "#3a3c40");
    d.f(15, 0, 1, 6, "#3a3c40");
    d.f(31, 0, 1, 6, "#3a3c40");
    d.f(0, 0, 32, 1, "#9a9ca0");
  }
  {
    const r = alloc("tiles", 32, 16),
      d = P(r),
      q = rng(43);
    d.f(0, 0, 32, 16, "#141c18");
    for (let y = 0; y < 16; y += 4)
      for (let x = ((y >> 2) % 2) * 2; x < 32; x += 4) {
        d.f(x, y, 3, 3, shade("#3a5a48", 0.8 + q() * 0.4));
        d.p(x, y, "#5a7a62");
        d.p(x + 2, y + 2, "#0e1410");
        if (q() < 0.3) d.p(x + 1, y + 1, "#6a8a3a");
      }
  }
  {
    const r = alloc("tilesEdge", 16, 4),
      d = P(r);
    d.f(0, 0, 16, 4, "#2a2018");
    for (let x = 0; x < 16; x += 4) {
      d.f(x, 0, 3, 3, "#4a6a52");
      d.p(x + 1, 3, "#1a1410");
    }
  }

  /* ---------- signs: neon tube letters (E) on a dark board, glass tubes (A) ---------- */
  {
    const r = alloc("neonBoard", 80, 16),
      d = P(r);
    noise(r, 51, "#141518", 0.2);
    d.f(0, 0, 80, 1, "#2a2b30");
    d.f(0, 15, 80, 1, "#050506");
    for (let x = 3; x < 80; x += 18) {
      d.p(x, 2, "#5a5c62");
      d.p(x, 13, "#5a5c62");
    }
  }
  // a letter is 18 x 27: a 3 px tube on a 5 x 4 grid, its own colour at the edge and a pale core, so it reads at phone size
  const tube = (r, ox, oy, ch, col, glass) => {
    const d = P(r),
      g = GL[ch],
      on = (x, y) => g[y]?.[x] === "1",
      [cr, cg, cb] = hex(col),
      core = rgb(cr + (255 - cr) * 0.45, cg + (255 - cg) * 0.45, cb + (255 - cb) * 0.45),
      segs = [],
      cxV = (k) => ox + [1, 8, 16][k];
    for (let y = 0; y < 7; y++)
      for (let x = 0; x < 4; x++)
        if (on(x, y)) {
          const cx = ox + x * 5 + 1,
            cy = oy + y * 4 + 1;
          segs.push([cx, cy, cx, cy]);
          if (on(x + 1, y)) segs.push([cx, cy, cx + 5, cy]);
          if (on(x, y + 1)) segs.push([cx, cy, cx, cy + 4]);
          const slant = (side) => on(x + side, y + 1) && !on(x + side, y) && !on(x, y + 1);
          if (slant(-1)) segs.push([cx, cy, cx - 5, cy + 4]);
          if (slant(1)) segs.push([cx, cy, cx + 5, cy + 4]);
        }
    if (ch === "V")
      segs.splice(
        0,
        segs.length,
        [cxV(0), oy + 1, cxV(0), oy + 5],
        [cxV(0), oy + 5, cxV(1), oy + 25],
        [cxV(2), oy + 5, cxV(1), oy + 25],
        [cxV(2), oy + 1, cxV(2), oy + 5],
      );
    if (ch === "W")
      segs.splice(
        0,
        segs.length,
        [cxV(0), oy + 1, cxV(0), oy + 25],
        [cxV(2), oy + 1, cxV(2), oy + 25],
        [cxV(0), oy + 25, cxV(1), oy + 13],
        [cxV(2), oy + 25, cxV(1) + 1, oy + 13],
      );
    if (ch === "X")
      segs.splice(
        0,
        segs.length,
        [cxV(0), oy + 1, cxV(2), oy + 25],
        [cxV(2), oy + 1, cxV(0), oy + 25],
      );
    if (ch === "Y")
      segs.splice(
        0,
        segs.length,
        [cxV(0), oy + 1, cxV(1), oy + 12],
        [cxV(2), oy + 1, cxV(1), oy + 12],
        [cxV(1), oy + 12, cxV(1), oy + 25],
      );
    if (ch === "K")
      segs.splice(
        0,
        segs.length,
        [cxV(0), oy + 1, cxV(0), oy + 25],
        [cxV(2), oy + 1, cxV(0), oy + 14],
        [cxV(0) + 4, oy + 11, cxV(2), oy + 25],
      );
    if (ch === "M")
      segs.splice(
        0,
        segs.length,
        [cxV(0), oy + 1, cxV(0), oy + 25],
        [cxV(2), oy + 1, cxV(2), oy + 25],
        [cxV(0), oy + 1, cxV(1), oy + 13],
        [cxV(2), oy + 1, cxV(1) + 1, oy + 13],
      );
    for (const [w, c] of [
      [1, col],
      [0, core],
    ])
      for (const [x0, y0, x1, y1] of segs) {
        const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
        for (let i = 0; i <= n; i++) {
          const x = Math.round(x0 + ((x1 - x0) * i) / n) - w,
            y = Math.round(y0 + ((y1 - y0) * i) / n) - w,
            s = w * 2 + 1;
          d.f(x, y, s, s, glass);
          d.e(x, y, s, s, c);
        }
      }
  };
  // by shop and letter: two projects can carry the same word in two colours
  words.forEach(([word, col, glass], n) =>
    word.split("").forEach((ch, i) => {
      const r = alloc("neon" + n + "_" + i, 18, 27);
      P(r).clear();
      tube(r, 0, 0, ch, col, glass);
    }),
  );
  {
    const r = alloc("blade", 22, 100),
      d = P(r);
    noise(r, 52, "#1a1416", 0.2);
    d.f(0, 0, 22, 1, "#3a3036");
    d.f(0, 99, 22, 1, "#050505");
    d.f(0, 0, 1, 100, "#3a3036");
    ["2", "4", "H"].forEach((ch, i) => tube(r, 2, 3 + i * 31, ch, "#ff8a3a", "#6a3a20"));
    d.f(4, 96, 14, 2, "#5a3a2a");
    d.e(4, 96, 14, 2, "#7a2a10");
  }
  {
    // vertical light box with block glyphs, as the red signs of the stills
    const r = alloc("vsign", 10, 40),
      d = P(r),
      q = rng(53);
    d.f(0, 0, 10, 40, "#2a0a08");
    d.e(1, 1, 8, 38, "#5a0a06");
    for (let k = 0; k < 4; k++) {
      const y = 3 + k * 9;
      for (let i = 0; i < 9; i++)
        if (q() < 0.55) {
          d.e(2 + (i % 3) * 2, y + ((i / 3) | 0) * 2, 2, 2, "#ffd0a0");
          d.f(2 + (i % 3) * 2, y + ((i / 3) | 0) * 2, 2, 2, "#f0c0a0");
        }
    }
  }
  {
    const r = alloc("boxSign", 32, 10),
      d = P(r),
      q = rng(54);
    d.f(0, 0, 32, 10, "#d8d0b8");
    d.e(0, 0, 32, 10, "#b0a080");
    for (let x = 3; x < 29; x += 4) {
      d.f(x, 2, 3, 6, "#2a6a8a");
      d.e(x, 2, 3, 6, "#0a2030");
      if (q() < 0.5) d.f(x + 1, 4, 1, 2, "#d8d0b8");
    }
  }
  {
    const r = alloc("openSign", 20, 8),
      d = P(r);
    d.f(0, 0, 20, 8, "#0a0808");
    ["O", "P", "E", "N"].forEach((c, i) => {
      const g = GL[c];
      for (let y = 0; y < 7; y++)
        for (let x = 0; x < 4; x++)
          if (g[y][x] === "1" && (y % 2 === 0 || x % 3 === 0)) {
            d.e(1 + i * 5 + x, y, 1, 1, "#ff4040");
            d.f(1 + i * 5 + x, y, 1, 1, "#a02020");
          }
    });
  }

  /* ---------- posters, tags, boxes, street things ---------- */
  const posterCols = [
    ["#d8c070", "#a02a2a", "#1a1a1a"],
    ["#3a6aa0", "#e0e0d0", "#d04040"],
    ["#e0d8c0", "#2a2a2a", "#d07020"],
    ["#c04a8a", "#f0e0a0", "#2a1a3a"],
  ];
  posterCols.forEach((pc, i) => {
    const r = alloc("poster" + i, 10, 15),
      d = P(r),
      q = rng(60 + i);
    d.f(0, 0, 10, 15, pc[0]);
    d.f(1, 1 + ((q() * 3) | 0), 8, 5 + ((q() * 3) | 0), pc[1]);
    for (let y = 10; y < 14; y += 2) d.f(1, y, 3 + ((q() * 6) | 0), 1, pc[2]);
    for (let k = 0; k < 8; k++) d.p((q() * 10) | 0, (q() * 15) | 0, "rgba(0,0,0,.3)");
    A.clearRect(r.x + 8, r.y, 2, 2);
  });
  {
    const r = alloc("tag", 40, 14),
      d = P(r),
      q = rng(65);
    d.clear();
    let x = 1;
    for (let k = 0; k < 6; k++) {
      const h = 6 + ((q() * 6) | 0);
      for (let y = 0; y < h; y++)
        d.f(x + ((y * (k % 2 ? 1 : -1)) >> 2) + 2, 12 - y, 2, 1, "#d84aa0");
      d.f(x, 12 - h, 5, 1, "#d84aa0");
      x += 6;
    }
    for (let i = 0; i < 18; i++) d.p((q() * 40) | 0, 13, "rgba(216,74,160,.7)");
    d.f(2, 1, 34, 1, "#40e0d0");
  }
  {
    const r = alloc("elec", 10, 14),
      d = P(r);
    d.f(0, 0, 10, 14, "#5a5e60");
    d.f(1, 1, 8, 12, "#4a4e52");
    d.f(3, 3, 4, 3, "#d0c040");
    d.p(4, 4, "#1a1a1a");
    d.f(8, 6, 1, 3, "#2a2c2e");
  }
  {
    const r = alloc("vent", 12, 8),
      d = P(r);
    d.f(0, 0, 12, 8, "#3a3c40");
    for (let y = 1; y < 8; y += 2) d.f(1, y, 10, 1, "#0a0b0c");
  }
  {
    const r = alloc("acFront", 16, 10),
      d = P(r);
    d.f(0, 0, 16, 10, "#8a8e90");
    d.f(0, 9, 16, 1, "#4a4c4e");
    for (let y = 2; y < 8; y++) d.f(10, y, 1, 1, "#555");
    d.f(1, 1, 8, 8, "#1a1c1e");
  }
  {
    const r = alloc("acFan", 8, 8),
      d = P(r);
    d.clear();
    d.f(3, 0, 2, 4, "#6a6e70");
    d.f(4, 4, 4, 2, "#6a6e70");
    d.f(3, 4, 2, 4, "#6a6e70");
    d.f(0, 2, 4, 2, "#6a6e70");
    d.f(3, 3, 2, 2, "#2a2c2e");
  }
  {
    const r = alloc("rail", 16, 16),
      d = P(r);
    d.clear();
    d.f(0, 0, 16, 2, "#2a2c30");
    d.f(0, 14, 16, 2, "#2a2c30");
    for (let x = 1; x < 16; x += 3) d.f(x, 2, 1, 12, "#2a2c30");
  }
  {
    const r = alloc("shirt", 10, 12),
      d = P(r);
    d.clear();
    d.f(0, 0, 10, 3, "#d8d8e0");
    d.f(2, 3, 6, 9, "#d8d8e0");
    d.f(4, 0, 2, 1, "#2a2a2a");
    d.f(2, 10, 6, 1, "#b0b0b8");
  }
  {
    const r = alloc("towel", 8, 14),
      d = P(r);
    d.clear();
    d.f(0, 0, 8, 14, "#c04a4a");
    for (let y = 2; y < 14; y += 4) d.f(0, y, 8, 1, "#e0d0a0");
  }
  {
    const r = alloc("pants", 9, 16),
      d = P(r);
    d.clear();
    d.f(0, 0, 9, 5, "#3a4a6a");
    d.f(0, 5, 4, 11, "#3a4a6a");
    d.f(5, 5, 4, 11, "#3a4a6a");
  }
  {
    const r = alloc("tank", 24, 16);
    noise(r, 81, "#5a4a3a", 0.25);
    const d = P(r);
    for (let x = 0; x < 24; x += 3) d.f(x, 0, 1, 16, "rgba(0,0,0,.3)");
    d.f(0, 3, 24, 1, "#2a2420");
    d.f(0, 12, 24, 1, "#2a2420");
  }
  {
    const r = alloc("bill", 64, 24),
      d = P(r);
    d.f(0, 0, 64, 24, "#d8d0c0");
    for (let y = 0; y < 24; y++) d.e(0, y, 64, 1, rgb(200 - y * 2, 190 - y * 3, 170 - y * 2));
    d.f(4, 4, 24, 16, "#c03a3a");
    d.e(4, 4, 24, 16, "#a02a20");
    d.f(32, 5, 28, 3, "#202020");
    d.e(32, 5, 28, 3, "#101010");
    d.f(32, 11, 20, 2, "#404040");
    d.e(32, 11, 20, 2, "#202020");
    d.f(32, 16, 14, 4, "#3a6ad0");
    d.e(32, 16, 14, 4, "#2040a0");
    d.f(10, 8, 12, 8, "#f0e0a0");
    d.e(10, 8, 12, 8, "#e0c070");
    E.fillStyle = "rgba(0,0,0,.75)";
    E.fillRect(r.x + 44, r.y, 20, 24);
  }
  {
    const r = alloc("vend", 14, 30),
      d = P(r);
    d.f(0, 0, 14, 30, "#c8d4dc");
    d.f(1, 1, 12, 17, "#0a1418");
    d.e(1, 1, 12, 17, "#2a5a6a");
    const q = rng(91);
    for (let row = 0; row < 4; row++)
      for (let k = 0; k < 4; k++) {
        const c = ["#e04040", "#40a0e0", "#e0c040", "#40c080", "#f0f0f0"][(q() * 5) | 0];
        d.f(2 + k * 3, 2 + row * 4, 2, 3, c);
        d.e(2 + k * 3, 2 + row * 4, 2, 3, shade(c, 0.8));
      }
    d.f(1, 19, 12, 3, "#a8b4bc");
    d.f(9, 23, 3, 2, "#202428");
    d.e(9, 23, 1, 1, "#40ff80");
    d.f(2, 25, 8, 3, "#0a0c0e");
    d.e(0, 0, 14, 1, "#80c0d0");
  }
  {
    const r = alloc("bin", 10, 14),
      d = P(r);
    d.f(0, 0, 10, 14, "#2a4a3a");
    d.f(0, 0, 10, 2, "#1a2a22");
    for (let x = 1; x < 10; x += 3) d.f(x, 3, 1, 10, "#1f3a2c");
  }
  {
    const r = alloc("bike", 28, 18),
      d = P(r);
    d.clear();
    const c = "#1a1c20";
    const wheel = (cx) => {
      for (let a = 0; a < 40; a++) {
        const t = (a / 40) * Math.PI * 2;
        d.p(cx + Math.round(Math.cos(t) * 6), 11 + Math.round(Math.sin(t) * 6), c);
      }
    };
    wheel(6);
    wheel(21);
    for (let t = 0; t <= 1; t += 0.05) {
      d.p(Math.round(6 + 7 * t), Math.round(11 - 6 * t), c);
      d.p(Math.round(13 + 8 * t), 5, "#7a2a2a");
      d.p(Math.round(13 + 6 * t), Math.round(5 + 6 * t), "#7a2a2a");
      d.p(Math.round(19 + 2 * t), Math.round(5 + 6 * t), "#7a2a2a");
    }
    d.f(11, 3, 4, 1, c);
    d.f(19, 2, 3, 1, c);
    d.f(20, 2, 1, 3, c);
  }
  {
    const r = alloc("scooter", 28, 18),
      d = P(r);
    d.clear();
    const c = "#121418";
    for (const cx of [5, 22])
      for (let a = 0; a < 30; a++) {
        const t = (a / 30) * Math.PI * 2;
        d.p(cx + Math.round(Math.cos(t) * 4), 13 + Math.round(Math.sin(t) * 4), c);
      }
    d.f(6, 6, 15, 6, "#2a5a8a");
    d.f(9, 4, 9, 2, "#1a1c20");
    d.f(20, 1, 2, 9, "#3a3c40");
    d.f(18, 0, 6, 1, c);
    d.f(21, 5, 3, 2, "#e8e0c0");
    d.e(21, 5, 3, 2, "#806030");
  }
  {
    const r = alloc("parcel", 12, 8),
      d = P(r);
    d.f(0, 0, 12, 8, "#a87a4a");
    d.f(5, 0, 2, 8, "#d8c890");
    d.f(1, 1, 3, 2, "#e8e8e0");
    d.e(0, 0, 12, 8, "#3a2a14");
  }
  {
    const r = alloc("shutter", 32, 40),
      d = P(r);
    for (let y = 0; y < 40; y++) d.f(0, y, 32, 1, y % 2 ? "#3a3e44" : "#2a2c30");
    d.f(0, 0, 32, 3, "#1a1b1e");
    d.f(3, 12, 26, 8, "rgba(60,200,180,.12)");
  }
  {
    const r = alloc("shutterTag", 64, 40),
      d = P(r),
      q = rng(66);
    for (let y = 0; y < 40; y++) d.f(0, y, 64, 1, y % 2 ? "#3a3a3e" : "#28282c");
    d.f(0, 0, 64, 3, "#1a1b1e");
    const cols = ["#40c0a0", "#e0e060", "#d84aa0", "#e05a30"];
    for (let k = 0; k < 5; k++) {
      const c = cols[k % 4],
        x0 = 4 + k * 12,
        h = 10 + ((q() * 12) | 0);
      for (let y = 0; y < h; y++) d.f(x0 + Math.round(Math.sin(y * 0.5 + k) * 2), 34 - y, 3, 1, c);
      d.f(x0 - 2, 34 - h, 7, 2, c);
    }
    for (let i = 0; i < 40; i++) d.p((q() * 64) | 0, (20 + q() * 20) | 0, "rgba(0,0,0,.4)");
  }
  {
    const r = alloc("shutterHalf", 32, 40),
      d = P(r);
    for (let y = 0; y < 26; y++) d.f(0, y, 32, 1, y % 2 ? "#3a3e44" : "#2a2c30");
    d.f(0, 26, 32, 14, "#3a2a1a");
    d.e(0, 26, 32, 14, "#8a5a28");
    for (let x = 2; x < 30; x += 5) {
      d.f(x, 30, 3, 10, "#2a1a10");
      d.e(x, 30, 3, 10, "#2a1408");
    }
    d.f(0, 25, 32, 1, "#101214");
    d.e(0, 26, 32, 1, "#ffb050");
  }
  {
    const r = alloc("door", 20, 38),
      d = P(r);
    d.clear();
    d.f(0, 0, 20, 38, "#1a1c20");
    A.clearRect(r.x + 2, r.y + 2, 16, 34);
    d.f(2, 22, 16, 1, "#1a1c20");
    d.f(14, 18, 3, 1, "#b0a080");
  }
  {
    const r = alloc("doorLeaf", 18, 36),
      d = P(r);
    noise(r, 67, "#4a2e1c", 0.2);
    d.f(0, 0, 18, 1, "#2a1a10");
    d.f(2, 3, 14, 12, "#3a2414");
    d.f(2, 19, 14, 14, "#3a2414");
    d.f(14, 17, 2, 2, "#c8a050");
  }
  {
    const r = alloc("stairDoor", 20, 38),
      d = P(r);
    noise(r, 68, "#2a3a3e", 0.15);
    d.f(0, 0, 20, 2, "#15171a");
    d.f(3, 4, 14, 10, "#0a0c0e");
    d.e(4, 5, 12, 8, "#1a2a20");
    d.f(9, 4, 1, 10, "#15171a");
    d.f(15, 20, 2, 3, "#a09070");
    d.f(6, 26, 8, 3, "#c0c0b0");
    d.e(6, 26, 8, 3, "#202018");
  }

  /* ---------- plants: pots, a tree crown, vines, ivy, weeds ---------- */
  const leaves = (d, q, cx, cy, n, rx, ry, cols, up = 0) => {
    for (let i = 0; i < n; i++) {
      const a = q() * Math.PI * 2,
        l = Math.sqrt(q()),
        x = cx + Math.cos(a) * l * rx,
        y = cy + Math.sin(a) * l * ry - up * l * ry;
      const k = (y - (cy - ry)) / (2 * ry);
      d.f(
        x | 0,
        y | 0,
        2,
        1 + (q() < 0.3 ? 1 : 0),
        cols[Math.min(cols.length - 1, Math.max(0, (k * cols.length + (q() - 0.5) * 1.5) | 0))],
      );
    }
  };
  const G = ["#6a9a3a", "#4a8a34", "#2f6a2a", "#1e4a22", "#12301a"];
  {
    const r = alloc("potFern", 16, 20),
      d = P(r),
      q = rng(71);
    d.clear();
    d.f(4, 14, 8, 6, "#7a4a32");
    d.f(3, 14, 10, 1, "#9a6a42");
    for (let i = 0; i < 110; i++) {
      const a = q() * Math.PI,
        l = q() * 12,
        x = 8 + Math.cos(a) * l * 0.85,
        y = 14 - Math.sin(a) * l * 0.95;
      d.f(
        x | 0,
        y | 0,
        2,
        1,
        G[Math.min(4, (((Math.sin(a) * l) / 3) | 0) === 0 ? 3 : 4 - Math.min(4, (l / 3) | 0))],
      );
    }
    outline(r, 0.25);
  }
  {
    const r = alloc("potTall", 12, 30),
      d = P(r),
      q = rng(72);
    d.clear();
    d.f(2, 24, 8, 6, "#3a3c40");
    d.f(1, 24, 10, 1, "#5a5c60");
    for (let k = 0; k < 7; k++) {
      const x0 = 4 + ((q() * 4) | 0),
        lean = (q() - 0.5) * 6,
        h = 14 + q() * 10;
      for (let y = 0; y < h; y++)
        d.f(Math.round(x0 + (lean * y) / h), 24 - y, 1, 1, G[2 - (y > h * 0.35) - (y > h * 0.7)]);
    }
    outline(r, 0.25);
  }
  {
    const r = alloc("potPalm", 26, 32),
      d = P(r),
      q = rng(73);
    d.clear();
    d.f(9, 25, 8, 7, "#6a3a2a");
    d.f(8, 25, 10, 1, "#8a5a3a");
    d.ln(13, 25, 12, 12, 1, "#4a3a20");
    for (let k = 0; k < 7; k++) {
      const a = -Math.PI * 0.95 + (k * Math.PI * 0.95) / 3.2,
        len = 9 + q() * 4;
      for (let i = 0; i < len; i++) {
        const t = i / len,
          x = 12 + Math.cos(a) * i,
          y = 12 + Math.sin(a) * i * 0.6 + t * t * 6;
        d.p(x | 0, y | 0, G[t < 0.4 ? 1 : 2]);
        if (i % 2) d.p(x | 0, (y | 0) + 1, G[3]);
      }
    }
    outline(r, 0.25);
  }
  {
    const r = alloc("crown", 48, 40),
      d = P(r),
      q = rng(74);
    d.clear();
    for (const [cx, cy, rx, ry] of [
      [24, 22, 20, 15],
      [14, 16, 11, 10],
      [33, 14, 12, 10],
      [24, 9, 12, 8],
    ])
      leaves(d, q, cx, cy, 260, rx, ry, G);
    outline(r, 0.2, [4, 9, 6]);
  }
  {
    const r = alloc("vine", 12, 64),
      d = P(r),
      q = rng(75);
    d.clear();
    for (let s = 0; s < 3; s++) {
      let x = 3 + s * 3;
      const len = 30 + q() * 34;
      for (let y = 0; y < len; y++) {
        x += (q() - 0.5) * 0.8;
        x = Math.max(1, Math.min(10, x));
        d.p(x | 0, y, "#1e3a1a");
        if (q() < 0.55) d.f((x | 0) + (q() < 0.5 ? -1 : 1), y, 2, 1, G[1 + ((q() * 3) | 0)]);
      }
    }
    outline(r, 0.2, [4, 9, 6]);
  }
  {
    const r = alloc("ivy", 40, 40),
      d = P(r),
      q = rng(76);
    d.clear();
    leaves(d, q, 20, 24, 380, 19, 16, ["#4a7a34", "#2f6a2a", "#1e4a22", "#13301a"]);
    for (let i = 0; i < 40; i++) d.p((q() * 40) | 0, (30 + q() * 10) | 0, "rgba(0,0,0,0)");
    outline(r, 0.15, [6, 12, 8]);
  }
  {
    const r = alloc("weeds", 48, 10),
      d = P(r),
      q = rng(77);
    d.clear();
    for (let k = 0; k < 12; k++) {
      const x0 = 2 + k * 4 + ((q() * 2) | 0),
        h = 2 + ((q() * 7) | 0);
      for (let y = 0; y < h; y++)
        d.p(x0 + Math.round((q() - 0.5) * y * 0.5), 9 - y, G[y > h / 2 ? 1 : 2]);
    }
  }
  {
    const r = alloc("grate", 16, 16),
      d = P(r);
    d.f(0, 0, 16, 16, "#141518");
    for (let k = 1; k < 16; k += 3) {
      d.f(k, 0, 1, 16, "#3a3c40");
      d.f(0, k, 16, 1, "#2a2c30");
    }
    d.f(5, 5, 6, 6, "#1a120c");
  }
  {
    const r = alloc("bark", 8, 16);
    noise(r, 78, "#3a2a1e", 0.4);
  }

  /* ---------- skyline: towers, hills, antennas ---------- */
  {
    const r = alloc("nbWin", 128, 64),
      d = P(r),
      q = rng(101);
    noise(r, 101, "#26282c", 0.15);
    for (let f = 0; f < 2; f++) {
      const y0 = f * 32;
      d.f(0, y0, 128, 2, "#34363a");
      for (let k = 0; k < 8; k++) {
        const x = 3 + k * 16,
          w = 9 + ((q() * 2) | 0),
          u = q();
        d.f(x, y0 + 8, w, 14, "#0b0c0e");
        d.f(x - 1, y0 + 22, w + 2, 1, "#45474c");
        if (u < 0.22) {
          const c = ["#a86a30", "#2a7a7a", "#8a5a2a", "#c08040", "#3a6a9a"][(q() * 5) | 0];
          d.e(x + 1, y0 + 9, w - 2, 12, c);
          const b = (q() * 10) | 0;
          if (b) d.e(x + 1, y0 + 9, w - 2, b, "#1a1008");
          if (q() < 0.4) d.e(x + 3, y0 + 14, 3, 7, "#0a0604");
        } else if (u < 0.3) d.e(x + 1, y0 + 9, w - 2, 12, "#141a24");
        if (q() < 0.18) {
          d.f(x + 1, y0 + 23, 8, 5, "#6a6e74");
          d.f(x + 2, y0 + 24, 6, 3, "#3a3e44");
        }
      }
    }
  }
  {
    const r = alloc("tower", 128, 128),
      d = P(r),
      q = rng(111);
    d.f(0, 0, 128, 128, "#141a20");
    for (let y = 2; y < 128; y += 8) {
      d.f(0, y + 5, 128, 1, "#1c232b");
      for (let x = 1; x < 128; x += 4) {
        d.f(x, y, 3, 4, "#0a0d10");
        const u = q();
        if (u < 0.34) {
          let c = u < 0.29 ? "#3ab0b0" : "#c8d0e0";
          if (u < 0.2) c = ["#d8963c", "#c07a34", "#f0b060"][(q() * 3) | 0];
          d.e(x, y, 3, 4, c);
          if (q() < 0.3) d.e(x, y, 3, 2, "#3a2410");
        }
      }
    }
  }
  {
    const r = alloc("hills", 256, 48),
      d = P(r),
      q = rng(112);
    d.clear();
    let h = 20;
    for (let x = 0; x < 256; x++) {
      h += (q() - 0.5) * 2.2 + Math.sin(x / 40) * 0.25;
      h = Math.max(6, Math.min(44, h));
      d.f(x, 48 - h, 1, h, "#0a1018");
      if (q() < 0.05) {
        const y = 48 - ((q() * h * 0.6) | 0);
        d.e(x, y, 1, 1, ["#c08040", "#80a0c0", "#e0b060"][(q() * 3) | 0]);
      }
    }
  }
  {
    const r = alloc("antenna", 32, 40),
      d = P(r);
    d.clear();
    const c = "#07090c";
    d.f(15, 0, 2, 40, c);
    for (let k = 0; k < 6; k++) {
      const y = 3 + k * 4,
        w = 14 - k * 2;
      d.f(16 - w, y, w * 2, 1, c);
      for (let x = 16 - w; x < 16 + w; x += 3) d.p(x, y + 1, c);
    }
    d.ln(16, 22, 4, 40, 1, c);
    d.ln(16, 22, 28, 40, 1, c);
  }
  {
    const r = alloc("antenna2", 24, 32),
      d = P(r);
    d.clear();
    const c = "#07090c";
    d.f(11, 0, 1, 32, c);
    for (let k = 0; k < 4; k++) {
      const y = 2 + k * 3;
      d.ln(2, y + 3, 11, y, 1, c);
      d.ln(11, y, 21, y + 3, 1, c);
    }
    d.f(6, 16, 11, 1, c);
  }
  {
    const r = alloc("dish", 12, 12),
      d = P(r);
    d.clear();
    for (let a = 0; a < 20; a++) {
      const t = (a / 20) * Math.PI * 2;
      d.p(6 + Math.round(Math.cos(t) * 4), 5 + Math.round(Math.sin(t) * 4), "#8a8e94");
    }
    d.f(3, 3, 6, 5, "#6a6e74");
    d.ln(6, 5, 9, 1, 1, "#2a2c30");
    d.f(5, 9, 2, 3, "#2a2c30");
  }

  /* ---------- people. Side walkers: 6 frames of 18 x 34, facing right; standing figures: frames of 16 x 32 ---------- */
  const SK = ["#c89070", "#a06a4a", "#e0b090", "#7a4a30"];
  const walker = (name, o) => {
    const N = 6,
      FW = 18,
      FH = 40,
      r = alloc(name, FW * N, FH),
      d = P(r);
    d.clear();
    for (let k = 0; k < N; k++) {
      const ox = k * FW,
        ph = (k / N) * Math.PI * 2,
        s = Math.sin(ph),
        bob = Math.abs(Math.cos(ph)) > 0.6 ? 1 : 0,
        top = 12 - bob,
        cx = ox + 8,
        hip = top + 15,
        ft = FH - 1;
      const leg = (sg, col) => {
        const fx = Math.round(cx + sg * s * 3.2),
          kx = Math.round(cx + sg * s * 2 + 1),
          ky = hip + 5;
        d.ln(cx, hip, kx, ky, 2, col);
        d.ln(kx, ky, fx, ft - 1, 2, col);
        d.f(fx - 1 + (o.dir || 0), ft, 4, 1, o.shoe || "#0c0c0e");
      };
      const arm = (sg, col, front) => {
        if (o.umb && front) {
          d.ln(cx + 1, top + 7, cx + 2, top + 10, 2, col);
          d.p(cx + 2, top + 11, o.skin);
          return;
        }
        if (o.pocket) {
          d.ln(cx, top + 7, cx + 1, top + 12, 2, col);
          return;
        }
        const hx = Math.round(cx - sg * s * 3);
        d.ln(cx, top + 7, hx, top + 13, 2, col);
        d.p(hx, top + 14, o.skin);
      };
      leg(-1, shade(o.pants, 0.7));
      arm(-1, shade(o.top, 0.7), false);
      d.f(cx - 2, top + 6, 5, 10, o.top);
      if (o.coat) d.f(cx - 2, top + 15, 5, 3, o.top);
      d.f(cx - 2, top + 6, 5, 1, shade(o.top, 1.25));
      if (o.bag) {
        d.f(cx - 4, top + 9, 3, 5, o.bag);
        d.ln(cx - 3, top + 9, cx + 1, top + 6, 1, shade(o.bag, 0.6));
      }
      leg(1, o.pants);
      arm(1, o.top, true);
      d.f(cx - 2, top, 5, 6, o.skin);
      d.p(cx + 3, top + 2, o.skin);
      d.f(cx - 2, top - 1, 5, 2, o.hair);
      d.f(cx - 2, top, 2, 4, o.hair);
      if (o.long) d.f(cx - 3, top + 1, 2, 7, o.hair);
      if (o.hood) {
        d.f(cx - 3, top - 1, 6, 3, o.top);
        d.f(cx - 3, top, 2, 6, o.top);
      }
      d.p(cx + 2, top + 2, "#1a1010");
      if (o.umb) {
        const uc = o.umb,
          ux = cx + 2;
        d.ln(ux, top + 10, ux, top - 5, 1, "#2a2a2e");
        for (let y = 0; y < 5; y++) {
          const w = 4 + y * 3;
          d.f(
            ux - (w >> 1),
            top - 9 + y,
            w,
            1,
            y === 4 ? shade(uc, 0.6) : shade(uc, 0.9 + y * 0.06),
          );
        }
        d.p(ux, top - 10, "#2a2a2e");
      }
    }
    outline(r, 0.4, [6, 7, 10], true);
    return r;
  };
  walker("walkA", {
    skin: SK[0],
    hair: "#1a1210",
    top: "#4a5a80",
    pants: "#34364a",
    umb: "#3a98b0",
    coat: true,
  });
  walker("walkB", {
    skin: SK[2],
    hair: "#5a3018",
    top: "#c03a36",
    pants: "#3c3e50",
    umb: "#e8e4e8",
    long: true,
  });
  walker("walkC", { skin: SK[1], hair: "#0a0a0a", top: "#3f7f86", pants: "#23232e", pocket: true });
  walker("walkD", {
    skin: SK[2],
    hair: "#7a4020",
    top: "#e8d8b0",
    pants: "#4a4c66",
    bag: "#9a5230",
    long: true,
  });
  walker("walkE", {
    skin: SK[0],
    hair: "#1a1210",
    top: "#e0e0d8",
    pants: "#3a2a22",
    bag: "#a8784a",
  }); // a subagent carrying a box
  // standing / sitting figures: 4 frames, 16 x 32. back: seen from behind; mark: a manager's gold cap and badge
  const stand = (name, o, frames) => {
    const FW = 16,
      FH = 32,
      r = alloc(name, FW * frames.length, FH),
      d = P(r);
    d.clear();
    frames.forEach((f, k) => {
      const ox = k * FW,
        top = 3 + (f.br ? 1 : 0) + (o.sit ? 6 : 0),
        cx = ox + 8;
      if (!o.sit) {
        d.f(cx - 3, top + 16, 3, 12 - (f.br ? 1 : 0), shade(o.pants, 0.85));
        d.f(cx + 1, top + 16, 3, 12 - (f.br ? 1 : 0), o.pants);
        d.f(cx - 4, 31, 4, 1, "#0c0c0e");
        d.f(cx + 1, 31, 4, 1, "#0c0c0e");
      } else {
        d.f(cx - 3, top + 16, 8, 3, o.pants);
        d.f(cx - 3, top + 19, 3, 31 - top - 19, shade(o.pants, 0.8));
        d.f(cx + 2, top + 19, 3, 31 - top - 19, o.pants);
      }
      d.f(cx - 4, top + 6, 8, 10, o.top);
      d.f(cx - 4, top + 6, 8, 1, shade(o.top, 1.2));
      if (o.apron) d.f(cx - 3, top + 9, 6, 8, o.apron);
      const la = f.la || "down",
        ra = f.ra || "down";
      const armAt = (x, pose, sg) => {
        if (pose === "up") {
          d.f(x, top - 4, 2, 11, o.top);
          d.f(x, top - 6, 2, 2, o.skin);
        } else if (pose === "out") {
          d.f(x, top + 7, 2, 4, o.top);
          d.f(x + sg * 2, top + 10, 3, 2, o.top);
          d.f(x + sg * 4, top + 10, 2, 2, o.skin);
        } else if (pose === "face") {
          d.f(x, top + 7, 2, 4, o.top);
          d.ln(x, top + 10, cx + sg, top + 5, 2, o.top);
          d.p(cx + sg, top + 4, o.skin);
        } else {
          d.f(x, top + 7, 2, 8, o.top);
          d.f(x, top + 15, 2, 2, o.skin);
        }
      };
      armAt(cx - 6, la, 1);
      armAt(cx + 4, ra, -1);
      const hx = cx - 2 + (f.turn || 0);
      d.f(hx, top, 5, 6, o.skin);
      d.f(hx, top - 1, 5, 2, o.hair);
      if (o.back) d.f(hx, top, 5, 5, o.hair);
      else {
        d.f(hx, top, 1, 3, o.hair);
        d.f(hx + 4, top, 1, 3, o.hair);
        d.p(hx + 1 + pick(f.turn, 2, 0, 1), top + 3, "#1a1010");
        d.p(hx + 3 + pick(f.turn, 1, -1, 0), top + 3, "#1a1010");
      }
      if (o.long) d.f(hx - 1, top + 1, 7, 6, o.hair);
      if (o.mark) {
        d.f(hx - 1, top - 2, 7, 2, "#e8b830");
        d.f(hx + 4, top - 1, 3, 1, "#c89820");
        d.e(hx - 1, top - 2, 7, 1, "#806010");
        d.f(cx - 3, top + 8, 2, 2, "#f8d050");
        d.e(cx - 3, top + 8, 2, 2, "#ffd060");
      }
      if (o.phone && f.ph) {
        d.f(cx - 1, top + 6, 2, 3, "#a0e0ff");
        d.e(cx - 1, top + 6, 2, 3, "#60c8ff");
        d.e(hx, top + 3, 5, 3, "#0a2a3a");
      }
      if (o.smoke && f.ph) {
        d.e(cx + 1, top + 4, 1, 1, "#ff7020");
        d.f(cx + 1, top + 4, 1, 1, "#ffa040");
      }
    });
    outline(r, 0.4, [6, 7, 10], true);
  };
  // the chats: two frames at work (a phone lights the face), two with an arm up (asks), two at rest (done, failed)
  const CHAT = [
    { ra: "face", ph: 1 },
    { ra: "face", la: "face", ph: 1, br: 1 },
    { ra: "up" },
    { ra: "up", br: 1 },
    {},
    { br: 1, turn: 1 },
  ];
  stand(
    "chatA",
    { skin: SK[0], hair: "#6a3a1a", top: "#4a7a56", pants: "#2a2a30", phone: true },
    CHAT,
  );
  stand(
    "chatB",
    { skin: SK[2], hair: "#1a1210", top: "#a04a6a", pants: "#2a2a3a", long: true, phone: true },
    CHAT,
  );
  stand(
    "chatC",
    { skin: SK[3], hair: "#0a0a0a", top: "#c8a050", pants: "#22222a", phone: true },
    CHAT,
  );
  stand(
    "chatD",
    {
      skin: SK[1],
      hair: "#2a1a10",
      top: "#4a6aa8",
      pants: "#30344a",
      apron: "#d8d8d0",
      phone: true,
    },
    CHAT,
  );
  stand(
    "boss",
    { skin: SK[1], hair: "#0a0a0a", top: "#3a3a4a", pants: "#1a1a22", mark: true, phone: true },
    CHAT,
  );
  // what floats over a head: a question, a cross
  {
    const r = alloc("says", 26, 13),
      d = P(r);
    d.clear();
    const say = (x, dark, light, dots) => {
      d.f(x + 1, 0, 11, 10, dark);
      d.f(x, 1, 13, 8, dark);
      d.f(x + 5, 10, 3, 2, dark);
      d.e(x + 1, 0, 11, 10, dark);
      d.e(x, 1, 13, 8, dark);
      d.e(x + 5, 10, 3, 2, dark);
      for (const [a, b] of dots) {
        d.p(x + a, b, light);
        d.e(x + a, b, 1, 1, light);
      }
    };
    say(0, "#6a48e8", "#ffffff", [
      [5, 2],
      [6, 2],
      [7, 2],
      [8, 3],
      [8, 4],
      [7, 5],
      [6, 5],
      [6, 6],
      [6, 8],
      [4, 3],
    ]);
    say(13, "#d02a2a", "#ffffff", [
      [4, 2],
      [5, 3],
      [6, 4],
      [7, 5],
      [8, 6],
      [8, 2],
      [7, 3],
      [5, 5],
      [4, 6],
    ]);
  }
  stand(
    "phoneGuy",
    { skin: SK[0], hair: "#2a1a10", top: "#5a74a8", pants: "#30344a", phone: true },
    [
      { ra: "face", ph: 1 },
      { ra: "face", ph: 1, br: 1 },
      { ra: "face", ph: 1, turn: 1 },
      { ra: "face", ph: 1 },
    ],
  );
  stand("smoker", { skin: SK[1], hair: "#0a0a0a", top: "#8a6a48", pants: "#3a3c46", smoke: true }, [
    { ra: "face", ph: 1 },
    { ph: 1, br: 1 },
    { br: 1 },
    { turn: -1 },
  ]);
  stand(
    "sitter",
    { skin: SK[2], hair: "#3a2a1a", top: "#2a4a6a", pants: "#2a2a30", sit: true, phone: true },
    [
      { ra: "face", la: "face", ph: 1 },
      { ra: "face", la: "face", ph: 1, br: 1 },
      { ra: "face", la: "face", ph: 1 },
      { ra: "face", la: "face", ph: 1, turn: 1 },
    ],
  );
  {
    const r = alloc("drone", 20, 8),
      d = P(r);
    d.clear();
    d.f(6, 3, 8, 3, "#2a2c30");
    d.f(4, 2, 12, 1, "#3a3c40");
    d.f(0, 1, 6, 1, "rgba(160,170,180,.6)");
    d.f(14, 1, 6, 1, "rgba(160,170,180,.6)");
    d.f(9, 6, 2, 2, "#1a1a1c");
    d.e(6, 4, 1, 1, "#ff3030");
    d.e(13, 4, 1, 1, "#30ff60");
  }

  /* ---------- near-pavement planter bush, shapes only ---------- */
  {
    const rp = alloc("fgPlant", 48, 48),
      dp = P(rp),
      q = rng(121);
    dp.clear();
    for (let i = 0; i < 420; i++) {
      const a = -Math.PI * 0.05 + q() * Math.PI * 1.1,
        l = q() * 26,
        x = 24 + Math.cos(a) * l * 0.9,
        y = 47 - Math.sin(a) * l * 1.6;
      dp.f(x | 0, y | 0, 2 + ((q() * 2) | 0), 1, q() < 0.5 ? "#0b1a12" : "#081410");
    }
  }
  return { cA, cE, R, used: sy + sh };
}
