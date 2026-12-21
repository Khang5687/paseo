// Pixel art for the hero shop, painted by code at start-up into one atlas: albedo (A) and light (E).
// Scale: 16 texels to the metre, so a 1.75 m person is 28 texels tall, as in The Last Night's sprites.
export const TPM = 16;
export const AW = 1024,
  AH = 256;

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

// oxlint-disable-next-line complexity -- one painter per atlas rect, in order; split up, the shelf packer's order is lost.
export function buildArt() {
  const cA = document.createElement("canvas");
  cA.width = AW;
  cA.height = AH;
  const cE = document.createElement("canvas");
  cE.width = AW;
  cE.height = AH;
  const A = cA.getContext("2d"),
    E = cE.getContext("2d");
  E.fillStyle = "#000";
  E.fillRect(0, 0, AW, AH);
  const R = {};
  // shelf packer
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
  // paint helpers, in a rect's own coordinates
  const P = (r) => ({
    f: (x, y, w, h, c, g = A) => {
      g.fillStyle = c;
      g.fillRect(r.x + x, r.y + y, w, h);
    },
    p: (x, y, c, g = A) => {
      g.fillStyle = c;
      g.fillRect(r.x + x, r.y + y, 1, 1);
    },
    e: (x, y, w, h, c) => {
      E.fillStyle = c;
      E.fillRect(r.x + x, r.y + y, w, h);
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

  /* ---------- concrete: dark, stained by rain from every ledge, slab line each floor (4 m tile) ---------- */
  const concrete = (name, seed, base) => {
    const r = alloc(name, 64, 64),
      d = P(r),
      q = rng(seed);
    noise(r, seed, base, 0.16);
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
    d.f(0, 3, 64, 1, "rgba(0,0,0,.45)"); // slab ledge
    for (let x = 0; x < 64; x += 32) d.f(x, 4, 1, 60, "rgba(0,0,0,.28)"); // panel seams
    for (let x = 0; x < 64; x++)
      if (q() < 0.35) d.f(x, 60 + ((q() * 4) | 0), 1, 4, "rgba(20,40,25,.35)"); // damp at the foot
  };
  concrete("conc", 11, "#3a3c40");
  concrete("concSide", 12, "#34363a");
  concrete("nbWall", 13, "#2c2e33");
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
    const [c1, c2] = warm ? ["#ffb45a", "#c0642a"] : ["#5fe0d0", "#1f7d86"];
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
    if (extra) extra(d, c1, c2);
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

  /* ---------- the shop inside ---------- */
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
    const r = alloc("inFloor", 16, 16),
      d = P(r);
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 16; x++) d.p(x, y, ((x >> 3) + (y >> 3)) & 1 ? "#5a5048" : "#2e2824");
  }
  {
    const r = alloc("inCeil", 16, 16);
    noise(r, 33, "#4a3a2c", 0.1);
  }
  {
    // back shelf: 3 boards, about 40 bottles and boxes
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
    let n = 0;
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
        n++;
        x += w + 1 + ((q() * 2) | 0);
      }
    }
    R.shelf.count = n;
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

  /* ---------- awning: striped cloth, grime gathered at the sag ---------- */
  {
    const r = alloc("awning", 16, 16),
      d = P(r),
      q = rng(41);
    for (let x = 0; x < 16; x++) {
      const c = x < 8 ? "#b0302e" : "#d8cfb0";
      for (let y = 0; y < 16; y++) d.p(x, y, shade(c, 0.8 + q() * 0.25 - y / 60));
    }
    for (let i = 0; i < 10; i++) d.f((q() * 16) | 0, 10 + ((q() * 6) | 0), 1, 3, "rgba(0,0,0,.25)");
  }
  {
    const r = alloc("awningEdge", 16, 4),
      d = P(r);
    d.clear();
    for (let x = 0; x < 16; x++) {
      const c = x < 8 ? "#902624" : "#b8b090";
      d.f(x, 0, 1, 2 + ((x >> 1) & 1) * 2, c);
    }
  }

  /* ---------- neon PASEO: tube letters (E), dim glass tubes (A), on a dark board ---------- */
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
  const GL = {
    P: ["1110", "1001", "1001", "1110", "1000", "1000", "1000"],
    A: ["0110", "1001", "1001", "1111", "1001", "1001", "1001"],
    S: ["0111", "1000", "1000", "0110", "0001", "0001", "1110"],
    E: ["1111", "1000", "1000", "1110", "1000", "1000", "1111"],
    O: ["0110", "1001", "1001", "1001", "1001", "1001", "0110"],
    2: ["0110", "1001", "0001", "0010", "0100", "1000", "1111"],
    4: ["1001", "1001", "1001", "1111", "0001", "0001", "0001"],
    H: ["1001", "1001", "1001", "1111", "1001", "1001", "1001"],
  };
  const tube = (r, ox, oy, ch, s, col, glass) => {
    const d = P(r),
      g = GL[ch];
    for (let y = 0; y < 7; y++)
      for (let x = 0; x < 4; x++)
        if (g[y][x] === "1") {
          // tubes 1 texel thin inside an s x s cell, joined to neighbours
          const cx = ox + x * s + (s >> 1),
            cy = oy + y * s + (s >> 1);
          d.f(cx, cy, 1, 1, glass);
          d.e(cx, cy, 1, 1, col);
          if (x < 3 && g[y][x + 1] === "1") {
            d.f(cx, cy, s + 1, 1, glass);
            d.e(cx, cy, s + 1, 1, col);
          }
          if (y < 6 && g[y + 1][x] === "1") {
            d.f(cx, cy, 1, s + 1, glass);
            d.e(cx, cy, 1, s + 1, col);
          }
        }
  };
  for (const ch of "PASEO") {
    const r = alloc("neon" + ch, 12, 16),
      d = P(r);
    d.clear();
    tube(r, 0, 1, ch, 2, "#ff4fb0", "#7a3a5a");
  }
  {
    const r = alloc("blade", 13, 64),
      d = P(r);
    noise(r, 52, "#1a1416", 0.2);
    d.f(0, 0, 13, 1, "#3a3036");
    d.f(0, 63, 13, 1, "#050505");
    d.f(0, 0, 1, 64, "#3a3036");
    ["2", "4", "H"].forEach((ch, i) => tube(r, 2, 4 + i * 17, ch, 2, "#ff8a3a", "#6a3a20"));
    for (let y = 56; y < 62; y += 2) {
      d.f(3, y, 7, 1, "#5a3a2a");
      d.e(3, y, 7, 1, "#7a2a10");
    }
  }

  /* ---------- posters, tag, boxes ---------- */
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
    d.f(0, 13 + ((q() * 2) | 0), 3, 2, "rgba(0,0,0,0)");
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
    const r = alloc("plant", 16, 20),
      d = P(r),
      q = rng(71);
    d.clear();
    d.f(4, 14, 8, 6, "#6a3a2a");
    d.f(4, 14, 8, 1, "#8a5a3a");
    for (let i = 0; i < 90; i++) {
      const a = q() * Math.PI,
        l = q() * 12,
        x = 8 + Math.cos(a) * l * 0.8,
        y = 14 - Math.sin(a) * l;
      d.f(x | 0, y | 0, 2, 1, q() < 0.5 ? "#2a6a2a" : "#1a4a22");
    }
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
    const r = alloc("tank", 24, 16),
      d = P(r);
    noise(r, 81, "#5a4a3a", 0.25);
    for (let x = 0; x < 24; x += 3) d.f(x, 0, 1, 16, "rgba(0,0,0,.3)");
    d.f(0, 3, 24, 1, "#2a2420");
    d.f(0, 12, 24, 1, "#2a2420");
  }
  {
    // billboard: an ad lit from behind (E), half its lamps out (drawn as glows in the scene)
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
    for (let x = 40; x < 64; x++)
      for (let y = 0; y < 24; y++)
        if ((x * 3 + y * 5) % 7 < 3) {
          d.e(x, y, 1, 1, "rgba(0,0,0,.6)");
        } // the dead half: the right side mostly dark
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
    // neighbour wall tile with windows: a few lit
    // 8 x 4 m: two floors of 8 windows, so the repeat is hard to see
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
    // far tower tile: dense window grid, sparse lit, 4 x 4 m
    // 8 x 8 m of a far tower: rows of small windows, about a third lit, warm, teal and white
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
          let c = "#c8d0e0";
          if (u < 0.2) c = ["#d8963c", "#c07a34", "#f0b060"][(q() * 3) | 0];
          else if (u < 0.29) c = "#3ab0b0";
          d.e(x, y, 3, 4, c);
          if (q() < 0.3) d.e(x, y, 3, 2, "#3a2410");
        }
      }
    }
  }
  {
    // people: 16 x 28 frames. Worker wipes (4 frames), customer sits (2), umbrella walker (2: rest, hand up)
    const skin = "#c89070",
      hair = "#1a1210";
    const body = (d, ox, shirt, pants, armY, wipe) => {
      d.f(ox + 6, 2, 5, 5, skin);
      d.f(ox + 5, 1, 6, 2, hair);
      d.f(ox + 5, 3, 1, 3, hair);
      d.f(ox + 5, 7, 7, 10, shirt);
      d.f(ox + 6, 17, 2, 11, pants);
      d.f(ox + 9, 17, 2, 11, pants);
      d.f(ox + 5, 26, 3, 2, "#111");
      d.f(ox + 9, 26, 3, 2, "#111");
      d.f(ox + 4, 8, 1, armY, shirt);
      d.f(ox + 12 + wipe, 8 + (armY > 6 ? 0 : 2), 2, 6, shirt);
      d.p(ox + 12 + wipe, 14, skin);
    };
    const rw = alloc("worker", 64, 28),
      dw = P(rw);
    dw.clear();
    [0, 1, 2, 1].forEach((w, i) => {
      body(dw, i * 16, "#d8d8d0", "#2a2a3a", 7, w);
      dw.f(i * 16 + 6, 9, 5, 6, "#3a6a8a");
    });
    const rc = alloc("customer", 32, 28),
      dc = P(rc);
    dc.clear();
    [0, 1].forEach((i) => {
      const ox = i * 16;
      dc.f(ox + 6, 3 + i, 5, 5, skin);
      dc.f(ox + 5, 2 + i, 6, 3, "#6a3a1a");
      dc.f(ox + 5, 8 + i, 7, 10, "#3a5a3a");
      dc.f(ox + 5, 18, 9, 3, "#2a2a30");
      dc.f(ox + 12, 21, 2, 7, "#2a2a30");
      dc.f(ox + 11, 10 + i, 4, 2, "#3a5a3a");
    });
    const ru = alloc("umbrella", 48, 36),
      du = P(ru);
    du.clear();
    [0, 1].forEach((i) => {
      const ox = i * 24;
      for (let y = 0; y < 6; y++)
        du.f(ox + 6 - y, 2 + y, 12 + y * 2, 1, y === 5 ? "#101418" : "#1a2230");
      du.f(ox + 11, 8, 1, 8, "#555");
      du.f(ox + 9, 10, 5, 5, skin);
      du.f(ox + 8, 15, 7, 10, "#2a2a34");
      du.f(ox + 9, 25, 2, 10, "#1a1a20");
      du.f(ox + 12, 25, 2, 10, "#1a1a20");
      du.f(ox + 12, 16, 2, 4, "#2a2a34");
      if (i) {
        du.f(ox + 15, 6, 2, 10, "#2a2a34");
        du.f(ox + 15, 4, 2, 2, skin);
      } else du.f(ox + 7, 16, 2, 7, "#2a2a34");
    });
  }
  {
    // close foreground: railing and a plant, shapes only (lit by nothing, blurred by depth)
    const r = alloc("fgRail", 48, 20),
      d = P(r);
    d.clear();
    d.f(0, 0, 48, 2, "#0c0d10");
    d.f(0, 9, 48, 1, "#0c0d10");
    for (let x = 1; x < 48; x += 4) d.f(x, 2, 1, 18, "#0c0d10");
    for (let x = 0; x < 48; x += 12) {
      d.f(x + 3, 3, 4, 4, "rgba(0,0,0,0)");
      d.p(x + 4, 4, "#0c0d10");
      d.p(x + 6, 6, "#0c0d10");
    }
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
  {
    const r = alloc("door", 20, 38),
      d = P(r);
    d.clear();
    d.f(0, 0, 20, 38, "#1a1c20");
    A.clearRect(r.x + 2, r.y + 2, 16, 34);
    d.f(2, 22, 16, 1, "#1a1c20");
    d.f(14, 18, 3, 1, "#b0a080");
  }
  return { cA, cE, R };
}
